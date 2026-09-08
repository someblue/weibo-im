import { randomUUID } from "node:crypto";
import {
  deleteAgentSession,
  getAgentSession,
  insertAgentSession,
  listAgentSessions,
  updateAgentSession,
} from "@/server/store";
import { InvalidParamsError } from "@/server/weibo/errors";
import type {
  AcpConfigOption,
  AgentSessionEvent,
  AgentSessionRecord,
  AgentSessionResponse,
  CreateAgentSessionRequest,
  PromptRequest,
  SetSessionConfigRequest,
} from "@/types/agent";
import type { ConversationKey } from "@/types/api";
import { getAdapterSpec, resolveAdapter, type ResolvedAdapter } from "./adapters";
import { currentSelectValue, findConfigOption, selectOffersValue, type ConfigOptionKind } from "./config";
import { composePrompt } from "./context";
import { ensureAgentWorkspace } from "./env";
import {
  AgentUnavailableError,
  LoadFailedError,
  NeverPromptedError,
  SessionBusyError,
  SessionNotFoundError,
} from "./errors";
import {
  beginTurn,
  cancelTurn,
  closeAgentSession,
  createAgentSession,
  emitEvent,
  endTurn,
  getLiveProcess,
  initializeAgent,
  loadAgentSession,
  markReady,
  retireProcess,
  sendPrompt,
  setConfigOption,
  setMode,
  spawnAgentProcess,
  toAcpError,
  waitForExit,
  type ManagedProcess,
  type ProcessHooks,
} from "./process";
import type { EventSink } from "./sse";

/**
 * Session orchestration: ties the process manager to the `agent_sessions` index and exposes
 * the operations the `/api/agent/*` routes need. Only sessions this app started are indexed;
 * transcripts stay with the agent and are replayed through `session/load` (ADR-0003 D7).
 */

const TITLE_LENGTH = 80;

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function deriveTitle(text: string): string {
  const firstLine = text.split("\n").find((line) => line.trim().length > 0)?.trim() ?? "";
  return firstLine.length > TITLE_LENGTH ? `${firstLine.slice(0, TITLE_LENGTH - 1)}…` : firstLine;
}

const indexHooks: ProcessHooks = {
  onTitle(managed, title) {
    if (getAgentSession(managed.sessionId)) {
      updateAgentSession(managed.sessionId, { title, updatedAt: nowSeconds() });
    }
  },
  onExited(managed) {
    // A session that never received a prompt has nothing to load later; drop it with the
    // process, whatever ended the process.
    const record = getAgentSession(managed.sessionId);
    if (record && record.promptCount === 0) {
      deleteAgentSession(record.id);
    }
  },
};

function requireSession(id: string): AgentSessionRecord {
  const record = getAgentSession(id);
  if (!record) {
    throw new SessionNotFoundError();
  }
  return record;
}

function requireAdapter(agentId: string): ResolvedAdapter {
  const spec = getAdapterSpec(agentId);
  if (!spec) {
    throw new InvalidParamsError("agentId must be one of: claude, codex");
  }
  return resolveAdapter(spec);
}

/** Switches the session to full access, refusing to run degraded when the mode is missing. */
async function applyFullAccess(managed: ManagedProcess, adapter: ResolvedAdapter): Promise<void> {
  const modeOption = findConfigOption(managed.configOptions, "mode");
  if (modeOption && selectOffersValue(modeOption, adapter.fullAccessModeId)) {
    await setConfigOption(managed, modeOption.id, adapter.fullAccessModeId);
    return;
  }
  if (managed.modes?.availableModes.some((mode) => mode.id === adapter.fullAccessModeId)) {
    await setMode(managed, adapter.fullAccessModeId);
    return;
  }
  throw new AgentUnavailableError(
    `${adapter.name} does not offer the ${adapter.fullAccessModeId} mode`
  );
}

async function selectOption(
  managed: ManagedProcess,
  kind: ConfigOptionKind,
  value: string
): Promise<void> {
  const option = findConfigOption(managed.configOptions, kind);
  if (!option) {
    throw new InvalidParamsError(`${kind} is not configurable for this agent`);
  }
  await setConfigOption(managed, option.id, value);
}

async function awaitReady(managed: ManagedProcess): Promise<void> {
  try {
    await managed.ready;
  } catch (error: unknown) {
    throw toAcpError(managed, error, "session setup");
  }
}

/**
 * Returns the live process for a record, spawning and `session/load`ing it when needed. The
 * process object is registered synchronously so subscribers can attach before the load
 * replay starts; `ready` settles when the replay is complete and full access is restored.
 */
export function acquireProcess(record: AgentSessionRecord): ManagedProcess {
  const existing = getLiveProcess(record.id);
  if (existing) {
    return existing;
  }
  if (record.promptCount === 0) {
    deleteAgentSession(record.id);
    throw new NeverPromptedError();
  }
  const adapter = requireAdapter(record.agentId);
  // Rewrites AGENTS.md when this server process has not done so yet; the session keeps its cwd.
  ensureAgentWorkspace();
  const managed = spawnAgentProcess({
    key: record.id,
    sessionId: record.id,
    adapter,
    cwd: record.cwd,
    hooks: indexHooks,
  });
  managed.ready = (async () => {
    try {
      await initializeAgent(managed);
      await loadAgentSession(managed, record.acpSessionId, record.cwd);
      await applyFullAccess(managed, adapter);
      markReady(managed);
    } catch (error: unknown) {
      const failure = toAcpError(managed, error, "session.load");
      retireProcess(managed, "failed");
      throw failure instanceof NeverPromptedError ? failure : new LoadFailedError(failure.message);
    }
  })();
  // Callers observe the failure through `awaitReady`; an unobserved rejection must not crash.
  managed.ready.catch(() => {});
  return managed;
}

export async function createSession(input: CreateAgentSessionRequest): Promise<AgentSessionResponse> {
  const adapter = requireAdapter(input.agentId);
  const workspace = ensureAgentWorkspace();
  const id = randomUUID();
  const managed = spawnAgentProcess({
    key: id,
    sessionId: id,
    adapter,
    cwd: workspace,
    hooks: indexHooks,
  });
  managed.ready = (async () => {
    await initializeAgent(managed);
    await createAgentSession(managed, workspace);
    await applyFullAccess(managed, adapter);
    if (input.model !== undefined) {
      await selectOption(managed, "model", input.model);
    }
    if (input.effort !== undefined) {
      await selectOption(managed, "effort", input.effort);
    }
  })();
  try {
    await managed.ready;
  } catch (error: unknown) {
    const failure = toAcpError(managed, error, "session.new");
    retireProcess(managed, "failed");
    await waitForExit(managed);
    throw failure;
  }

  const now = nowSeconds();
  const record: AgentSessionRecord = {
    id,
    agentId: input.agentId,
    acpSessionId: managed.acpSessionId ?? "",
    title: null,
    cwd: workspace,
    model: currentSelectValue(managed.configOptions, "model"),
    effort: currentSelectValue(managed.configOptions, "effort"),
    conversationKey: input.conversationKey ?? null,
    promptCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  insertAgentSession(record);
  markReady(managed);
  return { ok: true, session: record, configOptions: managed.configOptions, busy: false };
}

export function listSessions(): AgentSessionRecord[] {
  return listAgentSessions();
}

export function getSessionDetail(id: string): AgentSessionResponse {
  const record = requireSession(id);
  const managed = getLiveProcess(id);
  return {
    ok: true,
    session: record,
    configOptions: managed && managed.state === "ready" ? managed.configOptions : null,
    busy: managed?.turn !== null && managed?.turn !== undefined,
  };
}

/**
 * Starts a turn and returns as soon as the agent accepted it; progress flows over SSE.
 * Context is injected on the first turn and whenever the caller binds a different
 * conversation than the one recorded on the session.
 */
export async function promptSession(id: string, input: PromptRequest): Promise<{ turnId: string }> {
  const managed = acquireProcess(requireSession(id));
  await awaitReady(managed);
  if (managed.turn) {
    throw new SessionBusyError();
  }
  // Re-read after the wait: a `session/load` can take minutes, and a `session_info_update` that
  // landed meanwhile has already written a title the derived one must not clobber.
  const record = requireSession(id);

  const effectiveKey: ConversationKey | null = input.conversationKey ?? record.conversationKey;
  const inject = effectiveKey !== null && (record.promptCount === 0 || effectiveKey !== record.conversationKey);
  const text = composePrompt(input.text, inject ? effectiveKey : null);
  const turnId = randomUUID();

  beginTurn(managed, turnId);
  updateAgentSession(id, {
    promptCount: record.promptCount + 1,
    conversationKey: effectiveKey,
    title: record.title ?? deriveTitle(input.text),
    updatedAt: nowSeconds(),
  });
  void runTurn(managed, turnId, text);
  return { turnId };
}

async function runTurn(managed: ManagedProcess, turnId: string, text: string): Promise<void> {
  try {
    const response = await sendPrompt(managed, text);
    endTurn(managed, turnId, response.stopReason, response.usage ?? null);
  } catch (error: unknown) {
    // A dead process reports itself through the exit path; anything else is a failed turn.
    if (managed.state === "exited" || managed.connectionClosed) {
      return;
    }
    const failure = toAcpError(managed, error, "session.prompt");
    emitEvent(managed, {
      type: "session_error",
      sessionId: managed.sessionId,
      code: "PROMPT_FAILED",
      message: failure.message,
    });
    endTurn(managed, turnId, "error", null);
  }
}

export async function cancelSession(id: string): Promise<void> {
  requireSession(id);
  const managed = getLiveProcess(id);
  if (!managed || !managed.turn) {
    return;
  }
  await cancelTurn(managed);
}

export async function setSessionConfig(
  id: string,
  input: SetSessionConfigRequest
): Promise<AcpConfigOption[]> {
  const record = requireSession(id);
  const managed = acquireProcess(record);
  await awaitReady(managed);
  const options = await setConfigOption(managed, input.configId, input.value);
  updateAgentSession(id, {
    model: currentSelectValue(options, "model"),
    effort: currentSelectValue(options, "effort"),
    updatedAt: nowSeconds(),
  });
  return options;
}

export async function closeSession(id: string): Promise<void> {
  requireSession(id);
  const managed = getLiveProcess(id);
  if (managed) {
    // Other tabs watching this session would otherwise see a bare end of stream and could not
    // tell a deliberate delete from a dropped connection they should reconnect to.
    emitEvent(managed, {
      type: "session_error",
      sessionId: id,
      code: "SESSION_CLOSED",
      message: "The session was closed",
    });
    await closeAgentSession(managed);
    retireProcess(managed, "closed");
    await waitForExit(managed);
  }
  deleteAgentSession(id);
}

/**
 * Subscription protocol: `replay_start`, every logged event (or the `session/load` replay as
 * it arrives), `replay_end`, then live events until the process or the subscriber goes away.
 */
export async function runSubscription(id: string, sink: EventSink): Promise<void> {
  const record = getAgentSession(id);
  if (!record) {
    sink.send({ type: "session_error", sessionId: id, code: "SESSION_NOT_FOUND", message: "Agent session not found" });
    sink.close();
    return;
  }
  if (!getLiveProcess(id) && record.promptCount === 0) {
    deleteAgentSession(id);
    sink.send({
      type: "session_error",
      sessionId: id,
      code: "NEVER_PROMPTED",
      message: "The session ended before its first prompt and cannot be resumed",
    });
    sink.close();
    return;
  }

  let managed: ManagedProcess;
  try {
    managed = acquireProcess(record);
  } catch (error: unknown) {
    const failure = error instanceof Error ? error : new Error(String(error));
    const code = error instanceof NeverPromptedError ? "NEVER_PROMPTED" : "LOAD_FAILED";
    sink.send({ type: "session_error", sessionId: id, code, message: failure.message });
    sink.close();
    return;
  }

  // Index into the process's logical event stream, dropped entries included: `eventLog` is a
  // bounded circular window over it, so a plain array index would stall once the log rolls.
  let cursor = 0;
  const reportTruncation = (end: number) => {
    if (cursor >= end || sink.closed) {
      return;
    }
    const missed = end - cursor;
    cursor = end;
    sink.send({
      type: "session_error",
      sessionId: id,
      code: "LOG_TRUNCATED",
      message: `The event log outgrew its buffer; ${missed} earlier events are missing from this transcript`,
    });
  };
  const flush = () => {
    reportTruncation(managed.droppedEvents);
    while (cursor - managed.droppedEvents < managed.eventLog.length && !sink.closed) {
      const event = managed.eventLog.at(cursor - managed.droppedEvents);
      if (!event) {
        break;
      }
      sink.send(event);
      cursor += 1;
    }
  };
  const listener = {
    onEvent: (event: AgentSessionEvent, sequence: number, retained: boolean) => {
      // A subscriber that disconnected is dropped on the next event; the sink is already closed.
      if (sink.closed) {
        managed.listeners.delete(listener);
        return;
      }
      if (retained) {
        flush();
      } else {
        // An event larger than the whole replay byte budget cannot be retained. A live subscriber
        // still receives it exactly once; only a later reconnect sees LOG_TRUNCATED for this gap.
        reportTruncation(sequence);
        if (!sink.closed && cursor === sequence) {
          sink.send(event);
          cursor += 1;
        }
      }
      if (sink.closed) {
        managed.listeners.delete(listener);
      }
    },
    onClose: () => sink.close(),
  };
  managed.listeners.add(listener);

  sink.send({ type: "replay_start", sessionId: id });
  flush();
  try {
    await managed.ready;
  } catch (error: unknown) {
    flush();
    const failure = toAcpError(managed, error, "session.load");
    sink.send({ type: "session_error", sessionId: id, code: failure.errorCode, message: failure.message });
    managed.listeners.delete(listener);
    sink.close();
    return;
  }
  flush();
  sink.send({ type: "replay_end", sessionId: id });
  if (sink.closed || managed.state !== "ready") {
    managed.listeners.delete(listener);
    if (managed.state !== "ready") {
      sink.close();
    }
  }
}

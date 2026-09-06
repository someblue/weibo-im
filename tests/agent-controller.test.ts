import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentController } from "@/client/agent/controller";
import * as transport from "@/client/agent/transport";
import type {
  AgentDescriptor,
  AgentSessionEvent,
  AgentSessionRecord,
  AgentSessionResponse,
} from "@/types/agent";

/**
 * The controller is exercised through the transport seam, the same way the IM controller is
 * (`tests/controller.test.ts`): no DOM, no real `EventSource`, and every stream is a handle
 * the test drives by hand.
 */

interface FakeStream {
  sessionId: string;
  handlers: transport.AgentStreamHandlers;
  handle: transport.AgentStream;
  closed: boolean;
}

let streams: FakeStream[] = [];
let controller: AgentController;

const AGENTS: AgentDescriptor[] = [
  { id: "claude", name: "Claude Code", adapterVersion: "0.0.0-fake", agentVersion: "0.1.0", available: true, reason: null, probedAt: 1 },
  { id: "codex", name: "Codex", adapterVersion: "0.0.0-fake", agentVersion: "0.1.0", available: false, reason: "未登录", probedAt: 1 },
];

function record(id: string, overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  return {
    id,
    agentId: "claude",
    acpSessionId: `acp-${id}`,
    title: `会话 ${id}`,
    cwd: "/tmp/agent",
    model: "fast-1",
    effort: "medium",
    conversationKey: null,
    promptCount: 1,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function deferred<Result>() {
  let resolve!: (result: Result) => void;
  const promise = new Promise<Result>((settleWith) => {
    resolve = settleWith;
  });
  return { promise, resolve };
}

function streamFor(sessionId: string): FakeStream {
  const found = [...streams].reverse().find((stream) => stream.sessionId === sessionId && !stream.closed);
  if (!found) {
    throw new Error(`no open stream for ${sessionId}; have ${streams.map((s) => `${s.sessionId}:${String(s.closed)}`).join(",")}`);
  }
  return found;
}

function emit(sessionId: string, ...events: AgentSessionEvent[]): void {
  const stream = streamFor(sessionId);
  for (const event of events) {
    stream.handlers.onEvent(event);
  }
}

function chunk(sessionId: string, text: string, turnId = "turn-1"): AgentSessionEvent {
  return {
    type: "update",
    sessionId,
    turnId,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
  };
}

function replay(sessionId: string, ...events: AgentSessionEvent[]): void {
  emit(sessionId, { type: "replay_start", sessionId }, ...events, { type: "replay_end", sessionId });
}

/** Lets the controller's own promise chains settle without waiting on wall-clock time. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(async () => {
  vi.useFakeTimers();
  streams = [];
  vi.spyOn(transport, "fetchAgents").mockResolvedValue(AGENTS);
  vi.spyOn(transport, "fetchSessions").mockResolvedValue([record("s1"), record("s2")]);
  vi.spyOn(transport, "fetchSessionDetail").mockImplementation(async (sessionId) => ({
    ok: true,
    session: record(sessionId),
    configOptions: [
      { id: "model", name: "Model", category: "model", type: "select", currentValue: "fast-1", options: [{ value: "fast-1", name: "Fast 1" }, { value: "smart-1", name: "Smart 1" }] },
    ],
    busy: false,
  }));
  vi.spyOn(transport, "sendPrompt").mockResolvedValue({ ok: true, turnId: "turn-1" });
  vi.spyOn(transport, "cancelTurn").mockResolvedValue(undefined);
  vi.spyOn(transport, "deleteSession").mockResolvedValue(undefined);
  vi.spyOn(transport, "openSessionStream").mockImplementation((sessionId, handlers) => {
    const entry: FakeStream = {
      sessionId,
      handlers,
      closed: false,
      handle: {
        close() {
          entry.closed = true;
        },
        get closed() {
          return entry.closed;
        },
      },
    };
    streams.push(entry);
    return entry.handle;
  });

  controller = new AgentController({ conversationKey: "group:101" });
  controller.start();
  await settle();
});

afterEach(() => {
  controller.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("agent sidebar controller", () => {
  it("loads agents and the session index on start", () => {
    const snapshot = controller.getSnapshot();
    expect(snapshot.agents.map((agent) => agent.id)).toEqual(["claude", "codex"]);
    expect(snapshot.sessions.map((session) => session.id)).toEqual(["s1", "s2"]);
    // The unavailable agent must not become the default choice.
    expect(snapshot.draftSession.agentId).toBe("claude");
  });

  it("renders the transcript only between replay_start and replay_end", async () => {
    controller.selectSession("s1");
    await settle();
    expect(controller.getSnapshot().view?.phase).toBe("connecting");

    emit("s1", { type: "replay_start", sessionId: "s1" });
    expect(controller.getSnapshot().view).toMatchObject({ phase: "replaying", replaying: true, entries: [] });

    emit("s1", chunk("s1", "历史回答"));
    // Still buffered: the panel keeps showing what it had until the replay is complete.
    expect(controller.getSnapshot().view?.entries).toEqual([]);

    emit("s1", { type: "replay_end", sessionId: "s1" });
    await settle();
    expect(controller.getSnapshot().view).toMatchObject({ phase: "live", replaying: false });
    expect(controller.getSnapshot().view?.entries.map((entry) => entry.text)).toEqual(["历史回答"]);
  });

  it("rebuilds instead of appending when a reconnect replays the log again", async () => {
    controller.selectSession("s1");
    await settle();
    replay("s1", chunk("s1", "第一次"));
    await settle();

    // The browser reconnected: the server replays the whole event log from the start.
    replay("s1", chunk("s1", "第一次"), chunk("s1", "，续写"));
    await settle();
    expect(controller.getSnapshot().view?.entries.map((entry) => entry.text)).toEqual(["第一次，续写"]);
  });

  it("closes the stream on PROCESS_IDLE so the browser cannot respawn the adapter", async () => {
    controller.selectSession("s1");
    await settle();
    replay("s1");
    await settle();
    const stream = streamFor("s1");

    stream.handlers.onEvent({
      type: "session_error",
      sessionId: "s1",
      code: "PROCESS_IDLE",
      message: "The agent process was recycled after ten minutes without a prompt",
    });
    expect(stream.closed).toBe(true);
    expect(controller.getSnapshot().view).toMatchObject({ phase: "recycled", busy: false });
  });

  it("resubscribes before prompting a session whose process was recycled", async () => {
    controller.selectSession("s1");
    await settle();
    replay("s1");
    await settle();
    emit("s1", { type: "session_error", sessionId: "s1", code: "PROCESS_IDLE", message: "recycled" });
    const openedBefore = streams.length;

    controller.updateDraft("再看一次");
    await controller.send();
    await settle();
    expect(streams.length).toBe(openedBefore + 1);
    expect(transport.sendPrompt).toHaveBeenCalledWith(
      "s1",
      { text: "再看一次", conversationKey: "group:101" },
      expect.anything()
    );
  });

  it("marks a session unavailable and keeps the new-session entry after LOAD_FAILED", async () => {
    controller.selectSession("s1");
    await settle();
    const stream = streamFor("s1");
    stream.handlers.onEvent({ type: "replay_start", sessionId: "s1" });
    stream.handlers.onEvent({
      type: "session_error",
      sessionId: "s1",
      code: "LOAD_FAILED",
      message: "session.load failed: Unknown session",
    });
    await settle();
    expect(stream.closed).toBe(true);
    expect(controller.getSnapshot().view).toMatchObject({
      phase: "unavailable",
      errorCode: "LOAD_FAILED",
    });
    // The partial replay is committed so the failure is visible in the log too.
    expect(controller.getSnapshot().view?.entries.map((entry) => entry.code)).toEqual(["LOAD_FAILED"]);
  });

  it("drops events that arrive from a session the user already left", async () => {
    controller.selectSession("s1");
    await settle();
    const stale = streamFor("s1");
    replay("s1", chunk("s1", "旧会话内容"));
    await settle();

    controller.selectSession("s2");
    await settle();
    expect(stale.closed).toBe(true);
    expect(controller.getSnapshot().view?.entries).toEqual([]);

    // A frame that was already in flight when the stream closed must not reach the new view.
    stale.handlers.onEvent(chunk("s1", "迟到的内容"));
    replay("s2", chunk("s2", "新会话内容"));
    await settle();
    expect(controller.getSnapshot().view?.entries.map((entry) => entry.text)).toEqual(["新会话内容"]);
  });

  it("ignores a late session detail answer for a session that is no longer selected", async () => {
    const late = deferred<AgentSessionResponse>();
    vi.mocked(transport.fetchSessionDetail).mockImplementationOnce(() => late.promise);
    controller.selectSession("s1");
    await settle();
    controller.selectSession("s2");
    await settle();
    late.resolve({ ok: true, session: record("s1", { title: "过期标题" }), configOptions: null, busy: false });
    await settle();
    expect(controller.getSnapshot().view?.record?.title).not.toBe("过期标题");
  });

  it("tracks the running turn and stops it through the cancel route", async () => {
    controller.selectSession("s1");
    await settle();
    replay("s1");
    await settle();

    controller.updateDraft("[hang]");
    await controller.send();
    await settle();
    expect(controller.getSnapshot().view?.draft).toBe("");

    emit("s1", { type: "turn_start", sessionId: "s1", turnId: "turn-1" }, chunk("s1", "echo: [hang]"));
    expect(controller.getSnapshot().view?.busy).toBe(true);

    await controller.cancel();
    await settle();
    expect(transport.cancelTurn).toHaveBeenCalledWith("s1", expect.anything());

    emit("s1", { type: "turn_end", sessionId: "s1", turnId: "turn-1", stopReason: "cancelled", usage: null });
    expect(controller.getSnapshot().view?.busy).toBe(false);
    expect(controller.getSnapshot().view?.entries.map((entry) => [entry.kind, entry.text])).toEqual([
      ["user", "[hang]"],
      ["agent", "echo: [hang]"],
      ["notice", "已停止本回合"],
    ]);
  });

  it("keeps the prompt text when the session is busy", async () => {
    controller.selectSession("s1");
    await settle();
    replay("s1");
    await settle();
    vi.mocked(transport.sendPrompt).mockRejectedValueOnce(
      new transport.AgentTransportError("A prompt turn is already running for this session", 409, "SESSION_BUSY")
    );
    controller.updateDraft("second prompt");
    await controller.send();
    await settle();
    expect(controller.getSnapshot().view).toMatchObject({
      draft: "second prompt",
      sendError: "A prompt turn is already running for this session",
    });
  });

  it("reconnects with a backoff and gives up after the bounded attempts", async () => {
    controller.selectSession("s1");
    await settle();
    replay("s1");
    await settle();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      streamFor("s1").handlers.onError(false);
      expect(controller.getSnapshot().view?.phase).toBe("reconnecting");
      await vi.advanceTimersByTimeAsync(10000);
    }
    const openedStreams = streams.length;
    streamFor("s1").handlers.onError(false);
    await vi.advanceTimersByTimeAsync(10000);
    expect(controller.getSnapshot().view).toMatchObject({ phase: "disconnected", errorCode: "STREAM_CLOSED" });
    expect(streams.length).toBe(openedStreams);
  });

  it("does not schedule a reconnect while the browser is retrying on its own", async () => {
    controller.selectSession("s1");
    await settle();
    replay("s1");
    await settle();
    const opened = streams.length;
    streamFor("s1").handlers.onError(true);
    await vi.advanceTimersByTimeAsync(10000);
    expect(controller.getSnapshot().view?.phase).toBe("reconnecting");
    expect(streams.length).toBe(opened);
  });

  it("creates a session with the panel's conversation binding and selects it", async () => {
    vi.spyOn(transport, "createSession").mockResolvedValue({
      ok: true,
      session: record("s3", { title: null, promptCount: 0 }),
      configOptions: [
        { id: "model", name: "Model", category: "model", type: "select", currentValue: "fast-2", options: [{ value: "fast-2", name: "Fast 2" }] },
      ],
      busy: false,
    });
    controller.openComposer();
    controller.updateDraftSession({ agentId: "claude", model: "fast-2", effort: "high" });
    await controller.createSession();
    await settle();

    expect(transport.createSession).toHaveBeenCalledWith(
      { agentId: "claude", model: "fast-2", effort: "high", conversationKey: "group:101" },
      expect.anything()
    );
    expect(controller.getSnapshot().selectedId).toBe("s3");
    expect(controller.getSnapshot().composing).toBe(false);
    // The options seen once are what the next new-session form offers.
    expect(controller.optionsForAgent("claude")?.map((option) => option.id)).toEqual(["model"]);
  });

  it("switching the agent in the draft clears the model and effort of the previous one", () => {
    controller.updateDraftSession({ agentId: "claude", model: "fast-2", effort: "high" });
    controller.updateDraftSession({ agentId: "codex" });
    expect(controller.getSnapshot().draftSession).toEqual({ agentId: "codex", model: null, effort: null });
  });

  it("drops the selection when the server no longer lists the session", async () => {
    controller.selectSession("s1");
    await settle();
    vi.mocked(transport.fetchSessions).mockResolvedValueOnce([record("s2")]);
    await controller.refreshSessions();
    await settle();
    expect(controller.getSnapshot().selectedId).toBeNull();
    expect(controller.getSnapshot().view).toBeNull();
  });
});

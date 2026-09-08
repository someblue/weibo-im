import { spawn, type ChildProcess } from "node:child_process";
import { Readable } from "node:stream";
import { ClientSideConnection, ndJsonStream, RequestError } from "@agentclientprotocol/sdk";
import type * as acp from "@agentclientprotocol/sdk";
import { sanitizeErrorMessage } from "@/server/weibo/errors";
import type { AcpConfigOption, AgentSessionEvent } from "@/types/agent";
import type { ResolvedAdapter } from "./adapters";
import { flattenConfigOptions, withCurrentMode } from "./config";
import { buildChildEnvironment } from "./env";
import {
  AcpError,
  AcpTimeoutError,
  AdapterError,
  AgentUnavailableError,
  ProcessExitedError,
} from "./errors";
import { acpGlobals } from "./globals";

/**
 * One adapter process per session (ADR-0003 D7).
 *
 * This module owns the child process, its JSON-RPC connection, the in-memory event log that
 * SSE subscribers replay, the automatic permission policy and the idle timer. It knows nothing
 * about the session index; `sessions.ts` layers that on top through `ProcessHooks`.
 */

export const DEFAULT_IDLE_MS = 10 * 60 * 1000;
export const INITIALIZE_TIMEOUT_MS = 60 * 1000;
export const NEW_SESSION_TIMEOUT_MS = 60 * 1000;
export const LOAD_SESSION_TIMEOUT_MS = 120 * 1000;
export const CONFIG_TIMEOUT_MS = 30 * 1000;
export const CLOSE_TIMEOUT_MS = 5 * 1000;
const KILL_GRACE_MS = 3 * 1000;
/** Upper bound of the replay log; a runaway agent must not grow the server heap without limit. */
export const DEFAULT_MAX_LOGGED_EVENTS = 20_000;
/** Count alone is insufficient when an adapter emits large tool payloads. */
export const DEFAULT_MAX_LOGGED_BYTES = 16 * 1024 * 1024;
const STDERR_TAIL_LINES = 40;
const STDERR_LINE_LIMIT = 400;

export type ProcessState = "starting" | "ready" | "retiring" | "exited";
export type RetireReason = "idle" | "closed" | "failed" | "crashed";

export interface ProcessListener {
  onEvent(event: AgentSessionEvent, sequence: number, retained: boolean): void;
  onClose(): void;
}

export interface ProcessHooks {
  onTitle?(managed: ManagedProcess, title: string): void;
  onExited?(managed: ManagedProcess, reason: RetireReason): void;
}

interface PendingPermission {
  resolve(response: acp.RequestPermissionResponse): void;
}

export interface ManagedProcess {
  key: string;
  /** App-side session id carried by every event. */
  sessionId: string;
  adapter: ResolvedAdapter;
  child: ChildProcess;
  connection: ClientSideConnection;
  state: ProcessState;
  /** Settles once initialize, session setup and full-access mode have all completed. */
  ready: Promise<void>;
  initializeResponse: acp.InitializeResponse | null;
  acpSessionId: string | null;
  modes: acp.SessionModeState | null;
  configOptions: AcpConfigOption[];
  /** Bounded replay log backed by a circular buffer, limited by both event count and bytes. */
  eventLog: BoundedEventLog;
  /** Snapshot compatibility for diagnostics; hot-path subscription reads use `eventLog` directly. */
  readonly events: AgentSessionEvent[];
  /**
   * How many events were discarded from the front of the log. Subscribers hold a cursor into the
   * logical stream (dropped entries included), so the cursor keeps advancing after it rolls.
   */
  droppedEvents: number;
  listeners: Set<ProcessListener>;
  turn: { turnId: string; cancelRequested: boolean } | null;
  pendingPermissions: Set<PendingPermission>;
  stderrTail: string[];
  connectionClosed: boolean;
  exitCode: number | null;
  exitSignal: NodeJS.Signals | null;
  idleTimer: NodeJS.Timeout | null;
  retireReason: RetireReason | null;
  hooks: ProcessHooks;
}

export interface SpawnOptions {
  key: string;
  sessionId: string;
  adapter: ResolvedAdapter;
  cwd: string;
  hooks?: ProcessHooks;
}

export function idleTimeoutMs(): number {
  const configured = Number(process.env.WEIBO_IM_ACP_IDLE_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_IDLE_MS;
}

/** Injectable so the truncation path can be exercised without emitting twenty thousand events. */
export function maxLoggedEvents(): number {
  const configured = Number(process.env.WEIBO_IM_ACP_MAX_EVENTS);
  return Number.isFinite(configured) && configured > 0
    ? Math.floor(configured)
    : DEFAULT_MAX_LOGGED_EVENTS;
}

export function maxLoggedBytes(): number {
  const configured = Number(process.env.WEIBO_IM_ACP_MAX_LOG_BYTES);
  return Number.isFinite(configured) && configured > 0
    ? Math.floor(configured)
    : DEFAULT_MAX_LOGGED_BYTES;
}

interface StoredEvent {
  event: AgentSessionEvent;
  bytes: number;
}

export interface EventLogAppendResult {
  dropped: number;
  retained: boolean;
}

/** A fixed-capacity deque: eviction advances a head index instead of moving the whole array. */
export class BoundedEventLog {
  private readonly slots: Array<StoredEvent | undefined> = [];
  private head = 0;
  private size = 0;
  private storedBytes = 0;

  constructor(
    readonly maxEvents: number,
    readonly maxBytes: number
  ) {}

  get length(): number {
    return this.size;
  }

  get byteLength(): number {
    return this.storedBytes;
  }

  at(index: number): AgentSessionEvent | undefined {
    if (!Number.isInteger(index) || index < 0 || index >= this.size) {
      return undefined;
    }
    return this.slots[(this.head + index) % this.maxEvents]?.event;
  }

  toArray(): AgentSessionEvent[] {
    const events: AgentSessionEvent[] = [];
    for (let index = 0; index < this.size; index += 1) {
      const event = this.at(index);
      if (event) {
        events.push(event);
      }
    }
    return events;
  }

  append(event: AgentSessionEvent): EventLogAppendResult {
    const bytes = Buffer.byteLength(JSON.stringify(event), "utf8");
    let dropped = 0;

    // An individual event can exceed the entire replay budget. Live listeners still receive it,
    // but it is deliberately absent from future replay and all older entries are evicted so the
    // retained logical stream remains a contiguous suffix.
    if (bytes > this.maxBytes) {
      dropped = this.size + 1;
      this.clear();
      return { dropped, retained: false };
    }

    while (this.size >= this.maxEvents || this.storedBytes + bytes > this.maxBytes) {
      this.evictOldest();
      dropped += 1;
    }

    const slot = (this.head + this.size) % this.maxEvents;
    this.slots[slot] = { event, bytes };
    this.size += 1;
    this.storedBytes += bytes;
    return { dropped, retained: true };
  }

  private evictOldest(): void {
    const oldest = this.slots[this.head];
    if (!oldest) {
      return;
    }
    this.storedBytes -= oldest.bytes;
    this.slots[this.head] = undefined;
    this.head = (this.head + 1) % this.maxEvents;
    this.size -= 1;
    if (this.size === 0) {
      this.head = 0;
    }
  }

  private clear(): void {
    this.slots.length = 0;
    this.head = 0;
    this.size = 0;
    this.storedBytes = 0;
  }
}

function clientInfo(): acp.Implementation {
  return { name: "weibo-im", version: process.env.WEIBO_BUILD_ID ?? "development" };
}

/** Wraps the child's stdin so JSON-RPC writes surface EPIPE as a rejected write, not a crash. */
function stdinAsWebStream(child: ChildProcess): WritableStream<Uint8Array> {
  const stdin = child.stdin;
  if (!stdin) {
    throw new ProcessExitedError("adapter process has no stdin");
  }
  stdin.on("error", () => {
    // Reported through the pending request, which the connection rejects on close.
  });
  return new WritableStream<Uint8Array>({
    write(chunk) {
      return new Promise<void>((resolve, reject) => {
        if (stdin.destroyed || !stdin.writable) {
          reject(new ProcessExitedError("adapter process closed its stdin"));
          return;
        }
        stdin.write(chunk, (error) => (error ? reject(error) : resolve()));
      });
    },
  });
}

export function spawnAgentProcess(options: SpawnOptions): ManagedProcess {
  const environment = buildChildEnvironment(options.adapter.extraEnv);
  const child = spawn(process.execPath, [options.adapter.entryPath], {
    cwd: options.cwd,
    env: environment,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  if (!child.stdout || !child.stderr) {
    throw new ProcessExitedError("adapter process has no stdio");
  }

  const stream = ndJsonStream(
    stdinAsWebStream(child),
    Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>
  );

  const eventLog = new BoundedEventLog(maxLoggedEvents(), maxLoggedBytes());
  const managed: ManagedProcess = {
    key: options.key,
    sessionId: options.sessionId,
    adapter: options.adapter,
    child,
    connection: null as unknown as ClientSideConnection,
    state: "starting",
    ready: Promise.resolve(),
    initializeResponse: null,
    acpSessionId: null,
    modes: null,
    configOptions: [],
    eventLog,
    get events() {
      return eventLog.toArray();
    },
    droppedEvents: 0,
    listeners: new Set(),
    turn: null,
    pendingPermissions: new Set(),
    stderrTail: [],
    connectionClosed: false,
    exitCode: null,
    exitSignal: null,
    idleTimer: null,
    retireReason: null,
    hooks: options.hooks ?? {},
  };
  managed.connection = new ClientSideConnection(() => createClient(managed), stream);

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => appendStderr(managed, chunk));
  child.on("error", (error) => handleExit(managed, null, null, error));
  child.on("exit", (code, signal) => handleExit(managed, code, signal));
  void managed.connection.closed.then(() => {
    managed.connectionClosed = true;
    // A closed stream with a live process is a wedged adapter; nothing can reach it any more.
    if (managed.state !== "exited") {
      killChild(managed);
    }
  });

  acpGlobals().processes.set(managed.key, managed);
  installExitHook();
  return managed;
}

export function getLiveProcess(key: string): ManagedProcess | null {
  const managed = acpGlobals().processes.get(key);
  if (!managed || managed.state === "exited" || managed.state === "retiring") {
    return null;
  }
  return managed;
}

/**
 * Adapter stderr goes to the server log line by line while the process lives (ADR-0003 "ACP
 * runtime"), and a bounded tail is kept so an unexpected exit can name a cause. Every line is
 * redacted on the way in, because the tail also reaches the browser inside `session_error`:
 * an adapter is free to echo a `Cookie:` header or a home directory into its diagnostics.
 */
function appendStderr(managed: ManagedProcess, chunk: string): void {
  for (const rawLine of chunk.split(/\r?\n/)) {
    if (rawLine.length === 0) {
      continue;
    }
    const clipped = rawLine.length > STDERR_LINE_LIMIT ? rawLine.slice(0, STDERR_LINE_LIMIT) : rawLine;
    const line = sanitizeErrorMessage(clipped);
    console.warn(`[acp:${managed.adapter.id}] ${line}`);
    managed.stderrTail.push(line);
    if (managed.stderrTail.length > STDERR_TAIL_LINES) {
      managed.stderrTail.splice(0, managed.stderrTail.length - STDERR_TAIL_LINES);
    }
  }
}

/** Safe to publish: the adapter name and exit status are ours, the tail is already redacted. */
function describeExit(managed: ManagedProcess): string {
  const how =
    managed.exitSignal !== null
      ? `signal ${managed.exitSignal}`
      : `code ${managed.exitCode === null ? "unknown" : String(managed.exitCode)}`;
  const tail = managed.stderrTail.slice(-5).join(" | ");
  return `${managed.adapter.name} adapter exited with ${how}${tail.length > 0 ? `: ${tail}` : ""}`;
}

// --- Event log ---------------------------------------------------------------------------

export function emitEvent(managed: ManagedProcess, event: AgentSessionEvent): void {
  const sequence = managed.droppedEvents + managed.eventLog.length;
  const appended = managed.eventLog.append(event);
  managed.droppedEvents += appended.dropped;
  for (const listener of managed.listeners) {
    try {
      listener.onEvent(event, sequence, appended.retained);
    } catch {
      managed.listeners.delete(listener);
    }
  }
}

function closeListeners(managed: ManagedProcess): void {
  const listeners = [...managed.listeners];
  managed.listeners.clear();
  for (const listener of listeners) {
    try {
      listener.onClose();
    } catch {
      // A subscriber that already went away has nothing left to close.
    }
  }
}

// --- Client side of the protocol -----------------------------------------------------------

function createClient(managed: ManagedProcess): acp.Client {
  return {
    requestPermission: (params) => handlePermissionRequest(managed, params),
    sessionUpdate: (params) => {
      recordSessionUpdate(managed, params);
    },
  };
}

/**
 * Full access means every permission request is granted without a dialog: `allow_always`
 * when offered, else `allow_once`. The decision is deferred by one macrotask so a
 * `session/cancel` that is already queued wins and the request is answered `cancelled`,
 * as the protocol requires for requests pending at cancellation time.
 *
 * A permission request belongs to a turn, so one that arrives without a live turn — the
 * straggler an agent raises after a cancelled turn already ended — is answered `cancelled`
 * too, rather than granting access to work nobody is waiting on.
 */
function handlePermissionRequest(
  managed: ManagedProcess,
  params: acp.RequestPermissionRequest
): Promise<acp.RequestPermissionResponse> {
  return new Promise<acp.RequestPermissionResponse>((resolve) => {
    const pending: PendingPermission = { resolve };
    managed.pendingPermissions.add(pending);
    setImmediate(() => {
      if (!managed.pendingPermissions.delete(pending)) {
        return;
      }
      if (!managed.turn || managed.turn.cancelRequested || managed.state === "exited") {
        resolve({ outcome: { outcome: "cancelled" } });
        return;
      }
      const choice =
        params.options.find((option) => option.kind === "allow_always") ??
        params.options.find((option) => option.kind === "allow_once") ??
        null;
      if (!choice) {
        emitEvent(managed, {
          type: "session_error",
          sessionId: managed.sessionId,
          code: "PERMISSION_UNAVAILABLE",
          message: "The agent offered no allow option for a permission request",
        });
        resolve({ outcome: { outcome: "cancelled" } });
        return;
      }
      emitEvent(managed, {
        type: "permission",
        sessionId: managed.sessionId,
        turnId: managed.turn?.turnId ?? null,
        title: params.toolCall.title ?? params.toolCall.name ?? "tool call",
        optionId: choice.optionId,
      });
      resolve({ outcome: { outcome: "selected", optionId: choice.optionId } });
    });
  });
}

function resolvePendingPermissions(managed: ManagedProcess): void {
  const pending = [...managed.pendingPermissions];
  managed.pendingPermissions.clear();
  for (const entry of pending) {
    entry.resolve({ outcome: { outcome: "cancelled" } });
  }
}

function recordSessionUpdate(managed: ManagedProcess, notification: acp.SessionNotification): void {
  const update = notification.update;
  switch (update.sessionUpdate) {
    case "session_info_update":
      if (typeof update.title === "string" && update.title.length > 0) {
        managed.hooks.onTitle?.(managed, update.title);
      }
      break;
    case "config_option_update":
      managed.configOptions = flattenConfigOptions(update.configOptions);
      break;
    case "current_mode_update":
      if (managed.modes) {
        managed.modes = { ...managed.modes, currentModeId: update.currentModeId };
      }
      managed.configOptions = withCurrentMode(managed.configOptions, update.currentModeId);
      break;
    default:
      break;
  }
  emitEvent(managed, {
    type: "update",
    sessionId: managed.sessionId,
    turnId: managed.turn?.turnId ?? null,
    update,
  });
}

// --- Requests to the agent ------------------------------------------------------------------

async function withTimeout<Result>(
  managed: ManagedProcess,
  work: Promise<Result>,
  timeoutMs: number,
  label: string
): Promise<Result> {
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new AcpTimeoutError(`${label} did not complete within ${timeoutMs}ms`)),
      timeoutMs
    );
    timer.unref();
  });
  try {
    return await Promise.race([work, timeout]);
  } catch (error: unknown) {
    throw toAcpError(managed, error, label);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/** Normalizes anything the connection can throw into the ACP error taxonomy. */
export function toAcpError(managed: ManagedProcess, error: unknown, label: string): AcpError {
  if (error instanceof AcpError) {
    return error;
  }
  if (managed.state === "exited" || managed.connectionClosed) {
    return new ProcessExitedError(describeExit(managed));
  }
  if (error instanceof RequestError) {
    if (error.code === -32000) {
      return new AgentUnavailableError(
        `${managed.adapter.name} requires authentication: ${error.message}`
      );
    }
    if (error.code === -32602) {
      return new AdapterError(`${label} rejected: ${error.message}`, "INVALID_PARAMS", 400);
    }
    return new AdapterError(`${label} failed: ${error.message}`);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new AdapterError(`${label} failed: ${message}`);
}

export async function initializeAgent(managed: ManagedProcess): Promise<acp.InitializeResponse> {
  const response = await withTimeout(
    managed,
    managed.connection.initialize({
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        session: { configOptions: { boolean: {} } },
      },
      clientInfo: clientInfo(),
    }),
    INITIALIZE_TIMEOUT_MS,
    "initialize"
  );
  managed.initializeResponse = response;
  return response;
}

export async function createAgentSession(
  managed: ManagedProcess,
  cwd: string
): Promise<acp.NewSessionResponse> {
  const response = await withTimeout(
    managed,
    managed.connection.newSession({ cwd, mcpServers: [] }),
    NEW_SESSION_TIMEOUT_MS,
    "session.new"
  );
  managed.acpSessionId = response.sessionId;
  managed.modes = response.modes ?? null;
  managed.configOptions = flattenConfigOptions(response.configOptions);
  return response;
}

export async function loadAgentSession(
  managed: ManagedProcess,
  acpSessionId: string,
  cwd: string
): Promise<acp.LoadSessionResponse> {
  managed.acpSessionId = acpSessionId;
  const response = await withTimeout(
    managed,
    managed.connection.loadSession({ sessionId: acpSessionId, cwd, mcpServers: [] }),
    LOAD_SESSION_TIMEOUT_MS,
    "session.load"
  );
  managed.modes = response.modes ?? null;
  managed.configOptions = flattenConfigOptions(response.configOptions);
  return response;
}

function requireAcpSessionId(managed: ManagedProcess): string {
  if (!managed.acpSessionId) {
    throw new AdapterError("The adapter session has not been created yet");
  }
  return managed.acpSessionId;
}

export async function setConfigOption(
  managed: ManagedProcess,
  configId: string,
  value: string | boolean
): Promise<AcpConfigOption[]> {
  const sessionId = requireAcpSessionId(managed);
  const request: acp.SetSessionConfigOptionRequest =
    typeof value === "boolean"
      ? { sessionId, configId, type: "boolean", value }
      : { sessionId, configId, value };
  const response = await withTimeout(
    managed,
    managed.connection.setSessionConfigOption(request),
    CONFIG_TIMEOUT_MS,
    "session.set_config_option"
  );
  managed.configOptions = flattenConfigOptions(response.configOptions);
  return managed.configOptions;
}

export async function setMode(managed: ManagedProcess, modeId: string): Promise<void> {
  const sessionId = requireAcpSessionId(managed);
  await withTimeout(
    managed,
    managed.connection.setSessionMode({ sessionId, modeId }),
    CONFIG_TIMEOUT_MS,
    "session.set_mode"
  );
  if (managed.modes) {
    managed.modes = { ...managed.modes, currentModeId: modeId };
  }
  managed.configOptions = withCurrentMode(managed.configOptions, modeId);
}

/** Sends the prompt; the returned promise settles when the agent ends the turn. */
export function sendPrompt(managed: ManagedProcess, text: string): Promise<acp.PromptResponse> {
  const sessionId = requireAcpSessionId(managed);
  return managed.connection.prompt({ sessionId, prompt: [{ type: "text", text }] });
}

export async function cancelTurn(managed: ManagedProcess): Promise<void> {
  if (!managed.turn) {
    return;
  }
  managed.turn.cancelRequested = true;
  resolvePendingPermissions(managed);
  const sessionId = requireAcpSessionId(managed);
  try {
    await managed.connection.cancel({ sessionId });
  } catch (error: unknown) {
    throw toAcpError(managed, error, "session.cancel");
  }
}

function sessionCapabilities(managed: ManagedProcess): acp.SessionCapabilities {
  return managed.initializeResponse?.agentCapabilities?.sessionCapabilities ?? {};
}

/** The app-side session id if the agent can still be talked to, else null. */
function liveAcpSessionId(managed: ManagedProcess): string | null {
  if (!managed.acpSessionId || managed.state === "exited" || managed.connectionClosed) {
    return null;
  }
  return managed.acpSessionId;
}

/**
 * Releases the agent-side session behind a deliberate close (ADR-0003: `DELETE` is
 * `session/close` plus the index row). Attempted whenever the connection is still usable —
 * `session/close` is an optional method, and an agent that does not implement it answers
 * "method not found", which costs one round trip and is swallowed below.
 */
export async function closeAgentSession(managed: ManagedProcess): Promise<void> {
  const sessionId = liveAcpSessionId(managed);
  if (!sessionId) {
    return;
  }
  try {
    await withTimeout(
      managed,
      managed.connection.closeSession({ sessionId }),
      CLOSE_TIMEOUT_MS,
      "session.close"
    );
  } catch {
    // The process is retired right after; an agent that cannot close still gets killed.
  }
}

/**
 * Throws away a session the app will never use again — the probe's, which exists only to learn
 * whether the full-access mode is offered. `session/delete` is the one that also removes it from
 * `session/list`, so the user does not find an empty session in `claude --resume`;
 * `session/close` is the fallback for agents that do not advertise `sessionCapabilities.delete`.
 */
export async function discardAgentSession(managed: ManagedProcess): Promise<void> {
  const sessionId = liveAcpSessionId(managed);
  if (!sessionId) {
    return;
  }
  if (!sessionCapabilities(managed).delete) {
    await closeAgentSession(managed);
    return;
  }
  try {
    await withTimeout(
      managed,
      managed.connection.deleteSession({ sessionId }),
      CLOSE_TIMEOUT_MS,
      "session.delete"
    );
  } catch {
    // Best effort: the process is killed right after either way.
  }
}

// --- Turns ------------------------------------------------------------------------------------

export function beginTurn(managed: ManagedProcess, turnId: string): void {
  clearIdleTimer(managed);
  managed.turn = { turnId, cancelRequested: false };
  emitEvent(managed, { type: "turn_start", sessionId: managed.sessionId, turnId });
}

export function endTurn(
  managed: ManagedProcess,
  turnId: string,
  stopReason: string,
  usage: unknown | null
): void {
  if (managed.turn?.turnId !== turnId) {
    return;
  }
  managed.turn = null;
  resolvePendingPermissions(managed);
  emitEvent(managed, { type: "turn_end", sessionId: managed.sessionId, turnId, stopReason, usage });
  if (managed.state === "ready") {
    startIdleTimer(managed);
  }
}

// --- Lifecycle --------------------------------------------------------------------------------

export function markReady(managed: ManagedProcess): void {
  managed.state = "ready";
  startIdleTimer(managed);
}

export function startIdleTimer(managed: ManagedProcess): void {
  clearIdleTimer(managed);
  const timer = setTimeout(() => retireProcess(managed, "idle"), idleTimeoutMs());
  timer.unref();
  managed.idleTimer = timer;
}

function clearIdleTimer(managed: ManagedProcess): void {
  if (managed.idleTimer) {
    clearTimeout(managed.idleTimer);
    managed.idleTimer = null;
  }
}

function killChild(managed: ManagedProcess): void {
  const child = managed.child;
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  const escalation = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }, KILL_GRACE_MS);
  escalation.unref();
}

/**
 * Stops the process deliberately. Subscribers learn why through a final event: an idle
 * recycle is reported as `PROCESS_IDLE` so the sidebar can reconnect lazily instead of
 * immediately respawning the process it just released.
 */
export function retireProcess(managed: ManagedProcess, reason: RetireReason): void {
  if (managed.state === "exited" || managed.state === "retiring") {
    return;
  }
  clearIdleTimer(managed);
  managed.state = "retiring";
  managed.retireReason = reason;
  if (managed.turn) {
    const turnId = managed.turn.turnId;
    managed.turn = null;
    resolvePendingPermissions(managed);
    emitEvent(managed, {
      type: "turn_end",
      sessionId: managed.sessionId,
      turnId,
      stopReason: "cancelled",
      usage: null,
    });
  }
  if (reason === "idle") {
    emitEvent(managed, {
      type: "session_error",
      sessionId: managed.sessionId,
      code: "PROCESS_IDLE",
      message: "The agent process was recycled after ten minutes without a prompt",
    });
  }
  killChild(managed);
}

function handleExit(
  managed: ManagedProcess,
  code: number | null,
  signal: NodeJS.Signals | null,
  error?: Error
): void {
  if (managed.state === "exited") {
    return;
  }
  const wasRetiring = managed.state === "retiring";
  managed.exitCode = code;
  managed.exitSignal = signal;
  managed.state = "exited";
  clearIdleTimer(managed);
  resolvePendingPermissions(managed);
  if (error) {
    appendStderr(managed, error.message);
  }
  if (!wasRetiring) {
    const message = describeExit(managed);
    console.warn(`[acp] ${message}`);
    emitEvent(managed, {
      type: "session_error",
      sessionId: managed.sessionId,
      code: "PROCESS_EXITED",
      message,
    });
    if (managed.turn) {
      const turnId = managed.turn.turnId;
      managed.turn = null;
      emitEvent(managed, {
        type: "turn_end",
        sessionId: managed.sessionId,
        turnId,
        stopReason: "error",
        usage: null,
      });
    }
  }
  closeListeners(managed);
  const globals = acpGlobals();
  if (globals.processes.get(managed.key) === managed) {
    globals.processes.delete(managed.key);
  }
  managed.hooks.onExited?.(managed, wasRetiring ? (managed.retireReason ?? "closed") : "crashed");
}

function installExitHook(): void {
  const globals = acpGlobals();
  if (globals.exitHookInstalled) {
    return;
  }
  globals.exitHookInstalled = true;
  process.once("exit", () => {
    for (const managed of globals.processes.values()) {
      try {
        managed.child.kill("SIGTERM");
      } catch {
        // Already gone.
      }
    }
  });
}

/** Waits for the child to exit after a retire, bounded so a stuck adapter cannot stall callers. */
export function waitForExit(managed: ManagedProcess, timeoutMs: number = KILL_GRACE_MS + 1000): Promise<void> {
  if (managed.state === "exited") {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    timer.unref();
    managed.child.once("exit", () => {
      clearTimeout(timer);
      // Let the exit handler run before callers observe the state.
      setImmediate(resolve);
    });
  });
}

/** Retires every live process; used by the desktop shutdown path and the test harness. */
export async function shutdownAllProcesses(): Promise<void> {
  const managedProcesses = [...acpGlobals().processes.values()];
  for (const managed of managedProcesses) {
    retireProcess(managed, "closed");
  }
  await Promise.all(managedProcesses.map((managed) => waitForExit(managed)));
}

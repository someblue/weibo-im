import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AgentUnavailableError,
  NeverPromptedError,
  acpGlobals,
  cancelSession,
  closeSession,
  createSession,
  getLiveProcess,
  getSessionDetail,
  listAgents,
  promptSession,
  runSubscription,
  setSessionConfig,
} from "@/server/acp";
import { retireProcess, waitForExit } from "@/server/acp/process";
import { resolveAccountId } from "@/server/im/account";
import { getAgentSession, insertAgentSession, replaceContactsSnapshot } from "@/server/store";
import type { AcpConfigOption } from "@/types/agent";
import {
  createMemorySink,
  isAgentChunk,
  setupAcpHarness,
  sleep,
  turnEventTypes,
  updateText,
  waitUntil,
  type AcpHarness,
} from "./helpers";

interface InitializeMeta {
  receivedClientCapabilities: {
    fs?: { readTextFile?: boolean; writeTextFile?: boolean };
    terminal?: boolean;
    session?: { configOptions?: { boolean?: unknown } };
  } | null;
  cwd: string;
  env: Record<string, string | null>;
}

function initializeMeta(sessionId: string): InitializeMeta {
  const managed = getLiveProcess(sessionId);
  expect(managed).not.toBeNull();
  return managed!.initializeResponse?._meta as unknown as InitializeMeta;
}

function option(options: AcpConfigOption[] | null, id: string): AcpConfigOption {
  const found = options?.find((entry) => entry.id === id);
  expect(found, `config option ${id}`).toBeDefined();
  return found!;
}

describe("ACP runtime against the fake agent", () => {
  let harness: AcpHarness | null = null;

  afterEach(async () => {
    await harness?.cleanup();
    harness = null;
  });

  it("initializes without fs or terminal capabilities and wires the child environment", async () => {
    harness = setupAcpHarness();
    const created = await createSession({ agentId: "claude" });
    const meta = initializeMeta(created.session.id);

    expect(meta.receivedClientCapabilities?.fs).toEqual({ readTextFile: false, writeTextFile: false });
    expect(meta.receivedClientCapabilities?.terminal).toBe(false);
    expect(meta.receivedClientCapabilities?.session?.configOptions?.boolean).toBeDefined();
    expect(meta.cwd).toBe(harness.workspace);
    expect(meta.env.PATH?.split(path.delimiter)[0]).toBe(harness.cliDir);
    expect(meta.env.WEIBO_IM_SERVER).toBe("http://127.0.0.1:43999");
    expect(meta.env.WEIBO_IM_DATA_DIR).toBe(harness.dataDir);
    expect(meta.env.WEIBO_COOKIE).toBeNull();
    expect(meta.env.INITIAL_AGENT_MODE).toBeNull();

    const template = fs.readFileSync(
      path.join(process.cwd(), "resources", "agent-workspace", "AGENTS.md"),
      "utf8"
    );
    expect(fs.readFileSync(path.join(harness.workspace, "AGENTS.md"), "utf8")).toBe(template);
    expect(fs.readlinkSync(path.join(harness.workspace, "CLAUDE.md"))).toBe("AGENTS.md");

    expect(getLiveProcess(created.session.id)?.initializeResponse?.protocolVersion).toBe(1);
    expect(created.session.cwd).toBe(harness.workspace);
    expect(created.session.promptCount).toBe(0);
  });

  it("creates sessions in full access, applies model and effort, and flattens grouped options", async () => {
    harness = setupAcpHarness();
    const claude = await createSession({ agentId: "claude", model: "smart-1", effort: "high" });
    expect(option(claude.configOptions, "mode").currentValue).toBe("bypassPermissions");
    expect(option(claude.configOptions, "model").currentValue).toBe("smart-1");
    expect(option(claude.configOptions, "thought_level").currentValue).toBe("high");
    expect(option(claude.configOptions, "model").options).toEqual([
      { value: "fast-1", name: "Fast 1", description: null, group: "Fast" },
      { value: "fast-2", name: "Fast 2", description: "cheaper", group: "Fast" },
      { value: "smart-1", name: "Smart 1", description: null, group: "Smart" },
    ]);
    expect(option(claude.configOptions, "verbose")).toMatchObject({ type: "boolean", currentValue: false });
    expect(claude.session.model).toBe("smart-1");
    expect(claude.session.effort).toBe("high");
    expect(getAgentSession(claude.session.id)?.acpSessionId).toMatch(/^fake-session-/);

    const codex = await createSession({ agentId: "codex" });
    expect(option(codex.configOptions, "mode").currentValue).toBe("agent-full-access");
    expect(initializeMeta(codex.session.id).env.INITIAL_AGENT_MODE).toBe("agent-full-access");

    await expect(createSession({ agentId: "claude", model: "nonexistent" })).rejects.toMatchObject({
      errorCode: "INVALID_PARAMS",
      statusCode: 400,
    });
  });

  it("refuses an agent that does not offer the full-access mode", async () => {
    harness = setupAcpHarness({ fakeEnv: { FAKE_ACP_MODES: "default,plan" } });
    await expect(createSession({ agentId: "claude" })).rejects.toBeInstanceOf(AgentUnavailableError);
    await waitUntil(() => acpGlobals().processes.size === 0, 5000, "process cleanup");

    const agents = await listAgents(false);
    const claude = agents.find((agent) => agent.id === "claude");
    expect(claude?.available).toBe(false);
    expect(claude?.reason).toContain("bypassPermissions");
    expect(claude?.agentVersion).toBe("0.1.0");
  });

  it("probes adapters, caches by adapter version, and reports auth failures", async () => {
    harness = setupAcpHarness();
    const first = await listAgents(false);
    expect(first.map((agent) => agent.id)).toEqual(["claude", "codex"]);
    expect(first.every((agent) => agent.available)).toBe(true);
    expect(first[0].adapterVersion).toBe("0.0.0-fake");
    expect(first[0].agentVersion).toBe("0.1.0");
    expect(acpGlobals().processes.size).toBe(0);

    const cached = await listAgents(false);
    expect(cached[0]).toBe(first[0]);
    const refreshed = await listAgents(true);
    expect(refreshed[0]).not.toBe(first[0]);
    expect(refreshed[0].available).toBe(true);

    await harness.cleanup();
    harness = setupAcpHarness({ fakeEnv: { FAKE_ACP_AUTH_REQUIRED: "1" } });
    const unauthenticated = await listAgents(true);
    expect(unauthenticated[0].available).toBe(false);
    expect(unauthenticated[0].reason).toMatch(/authentication/i);
  });

  it("streams a turn into the event log and replays it to a late subscriber", async () => {
    harness = setupAcpHarness();
    const { session } = await createSession({ agentId: "claude" });
    const live = createMemorySink();
    void runSubscription(session.id, live.sink);
    await live.waitFor((event) => event.type === "replay_end");
    expect(turnEventTypes(live.events)).toEqual(["replay_start", "replay_end"]);

    const { turnId } = await promptSession(session.id, { text: "hello [title:Greeting]" });
    const end = await live.waitFor((event) => event.type === "turn_end");
    expect(end).toMatchObject({ turnId, stopReason: "end_turn", usage: { totalTokens: 12 } });
    const chunk = live.events.find(isAgentChunk);
    expect(chunk).toMatchObject({ type: "update", turnId });
    expect(updateText(chunk!)).toBe("echo: hello [title:Greeting]");
    expect(turnEventTypes(live.events)).toEqual([
      "replay_start",
      "replay_end",
      "turn_start",
      "update",
      "update",
      "turn_end",
    ]);

    await waitUntil(() => getAgentSession(session.id)?.title === "Greeting", 3000, "title update");
    expect(getAgentSession(session.id)).toMatchObject({ promptCount: 1, title: "Greeting" });
    expect(getSessionDetail(session.id).busy).toBe(false);

    const late = createMemorySink();
    void runSubscription(session.id, late.sink);
    await late.waitFor((event) => event.type === "replay_end");
    expect(turnEventTypes(late.events)).toEqual([
      "replay_start",
      "turn_start",
      "update",
      "update",
      "turn_end",
      "replay_end",
    ]);
  });

  it("injects the conversation context on the first turn and when the binding changes", async () => {
    harness = setupAcpHarness();
    process.env.WEIBO_COOKIE = "fake-test-only";
    const accountId = resolveAccountId("fake-test-only");
    replaceContactsSnapshot(
      accountId,
      [
        {
          conversationKey: "group:123",
          rawJson: JSON.stringify({ user: { id: 123, name: "Team \"Chat\" <A&B>" }, unread_count: 0 }),
          unreadCount: 0,
          lastMessageId: null,
          lastMessageOrd: null,
          position: 0,
        },
      ],
      1_757_000_000
    );

    const { session } = await createSession({ agentId: "claude", conversationKey: "group:123" });
    expect(session.conversationKey).toBe("group:123");
    const sink = createMemorySink();
    void runSubscription(session.id, sink.sink);

    await promptSession(session.id, { text: "first" });
    const first = await sink.waitFor(isAgentChunk);
    expect(updateText(first)).toBe(
      [
        "echo: <weibo-im-context conversation=\"group:123\" name=\"Team &quot;Chat&quot; &lt;A&amp;B&gt;\" kind=\"group\" />",
        "Fetch messages with `weibo-im messages group:123`; see `weibo-im --help`.",
        "first",
      ].join("\n")
    );
    await sink.waitFor((event) => event.type === "turn_end");

    await promptSession(session.id, { text: "second" });
    const second = await sink.waitFor((event) => isAgentChunk(event) && updateText(event) === "echo: second");
    expect(updateText(second)).toBe("echo: second");
    await sink.waitFor((event) => event.type === "turn_end" && event !== sink.events.find((entry) => entry.type === "turn_end"));

    await promptSession(session.id, { text: "third", conversationKey: "dm:456" });
    const third = await sink.waitFor((event) => isAgentChunk(event) && (updateText(event) ?? "").endsWith("third"));
    expect(updateText(third)).toBe(
      [
        "echo: <weibo-im-context conversation=\"dm:456\" kind=\"dm\" />",
        "Fetch messages with `weibo-im messages dm:456`; see `weibo-im --help`.",
        "third",
      ].join("\n")
    );
    expect(getAgentSession(session.id)).toMatchObject({ conversationKey: "dm:456", promptCount: 3 });
  });

  it("auto-allows permission requests, preferring allow_always", async () => {
    harness = setupAcpHarness();
    const { session } = await createSession({ agentId: "claude" });
    const sink = createMemorySink();
    void runSubscription(session.id, sink.sink);

    const { turnId } = await promptSession(session.id, { text: "[permission]" });
    const permission = await sink.waitFor((event) => event.type === "permission");
    expect(permission).toMatchObject({ turnId, title: "Run weibo-im contacts", optionId: "always" });
    await sink.waitFor((event) => isAgentChunk(event) && updateText(event) === "permission:selected:always");
    await sink.waitFor((event) => event.type === "turn_end" && event.turnId === turnId);

    const second = await promptSession(session.id, { text: "[permission-once]" });
    const once = await sink.waitFor((event) => event.type === "permission" && event.turnId === second.turnId);
    expect(once).toMatchObject({ optionId: "once" });
    await sink.waitFor((event) => isAgentChunk(event) && updateText(event) === "permission:selected:once");
  });

  it("answers permission requests raised after a cancel with cancelled", async () => {
    harness = setupAcpHarness();
    const { session } = await createSession({ agentId: "claude" });
    const sink = createMemorySink();
    void runSubscription(session.id, sink.sink);

    const { turnId } = await promptSession(session.id, { text: "[hang]" });
    await sink.waitFor(isAgentChunk);
    expect(getSessionDetail(session.id).busy).toBe(true);
    await cancelSession(session.id);

    const end = await sink.waitFor((event) => event.type === "turn_end");
    expect(end).toMatchObject({ turnId, stopReason: "cancelled", usage: null });
    const late = sink.events.find((event) => isAgentChunk(event) && (updateText(event) ?? "").startsWith("late-permission:"));
    expect(updateText(late!)).toBe("late-permission:cancelled");
    expect(sink.events.some((event) => event.type === "permission")).toBe(false);
    expect(getSessionDetail(session.id).busy).toBe(false);
  });

  it("cascades config options and mirrors model and effort on the index", async () => {
    harness = setupAcpHarness();
    const { session } = await createSession({ agentId: "claude", effort: "low" });
    const sink = createMemorySink();
    void runSubscription(session.id, sink.sink);
    await sink.waitFor((event) => event.type === "replay_end");

    const afterModel = await setSessionConfig(session.id, { configId: "model", value: "smart-1" });
    expect(option(afterModel, "thought_level").options?.map((choice) => choice.value)).toEqual(["medium", "high", "max"]);
    expect(option(afterModel, "thought_level").currentValue).toBe("medium");
    expect(getAgentSession(session.id)).toMatchObject({ model: "smart-1", effort: "medium" });
    await sink.waitFor((event) => event.type === "update" && event.update.sessionUpdate === "config_option_update");

    const afterBoolean = await setSessionConfig(session.id, { configId: "verbose", value: true });
    expect(option(afterBoolean, "verbose")).toMatchObject({ type: "boolean", currentValue: true });
    expect(getSessionDetail(session.id).configOptions).toEqual(afterBoolean);

    await expect(setSessionConfig(session.id, { configId: "thought_level", value: "low" })).rejects.toMatchObject({
      errorCode: "INVALID_PARAMS",
    });
  });

  it("recycles idle processes and drops sessions that were never prompted", async () => {
    harness = setupAcpHarness({ idleMs: 250 });
    const untouched = await createSession({ agentId: "claude" });
    const prompted = await createSession({ agentId: "claude" });
    const sink = createMemorySink();
    void runSubscription(prompted.session.id, sink.sink);
    await promptSession(prompted.session.id, { text: "keep me" });
    await sink.waitFor((event) => event.type === "turn_end");

    await waitUntil(() => getLiveProcess(untouched.session.id) === null, 4000, "idle recycle");
    await waitUntil(() => getLiveProcess(prompted.session.id) === null, 4000, "idle recycle");
    await sleep(50);
    expect(getAgentSession(untouched.session.id)).toBeNull();
    expect(getAgentSession(prompted.session.id)).toMatchObject({ promptCount: 1 });

    const idle = await sink.waitFor((event) => event.type === "session_error");
    expect(idle).toMatchObject({ code: "PROCESS_IDLE" });
    await sink.waitForClose();
    expect(getSessionDetail(prompted.session.id).configOptions).toBeNull();
  });

  it("replays history through session/load when the process is gone", async () => {
    harness = setupAcpHarness();
    const { session } = await createSession({ agentId: "claude" });
    await promptSession(session.id, { text: "remember me" });
    const first = getLiveProcess(session.id)!;
    await waitUntil(() => first.turn === null, 5000, "turn end");
    retireProcess(first, "closed");
    await waitForExit(first);
    expect(getLiveProcess(session.id)).toBeNull();
    expect(getAgentSession(session.id)).toMatchObject({ promptCount: 1 });

    const sink = createMemorySink();
    void runSubscription(session.id, sink.sink);
    await sink.waitFor((event) => event.type === "replay_end");
    expect(turnEventTypes(sink.events)).toEqual(["replay_start", "update", "update", "replay_end"]);
    const history = sink.events.filter(
      (event) => event.type === "update" && ["user_message_chunk", "agent_message_chunk"].includes(event.update.sessionUpdate)
    );
    expect(history[0]).toMatchObject({ type: "update", turnId: null, update: { sessionUpdate: "user_message_chunk" } });
    expect(updateText(history[1])).toBe("echo: remember me");

    const reloaded = getSessionDetail(session.id);
    expect(option(reloaded.configOptions, "mode").currentValue).toBe("bypassPermissions");
    expect(getLiveProcess(session.id)?.acpSessionId).toBe(session.acpSessionId);

    const { turnId } = await promptSession(session.id, { text: "again" });
    const end = await sink.waitFor((event) => event.type === "turn_end");
    expect(end).toMatchObject({ turnId, stopReason: "end_turn" });
  });

  it("reports NEVER_PROMPTED for a never-prompted session whose process is gone", async () => {
    harness = setupAcpHarness();
    insertAgentSession({
      id: "restarted-session",
      agentId: "claude",
      acpSessionId: "fake-session-999",
      title: null,
      cwd: harness.workspace,
      model: null,
      effort: null,
      conversationKey: null,
      promptCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });

    const sink = createMemorySink();
    await runSubscription("restarted-session", sink.sink);
    expect(sink.events).toEqual([
      expect.objectContaining({ type: "session_error", code: "NEVER_PROMPTED", sessionId: "restarted-session" }),
    ]);
    expect(sink.sink.closed).toBe(true);
    expect(getAgentSession("restarted-session")).toBeNull();

    insertAgentSession({
      id: "restarted-again",
      agentId: "claude",
      acpSessionId: "fake-session-998",
      title: null,
      cwd: harness.workspace,
      model: null,
      effort: null,
      conversationKey: null,
      promptCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await expect(promptSession("restarted-again", { text: "hi" })).rejects.toBeInstanceOf(NeverPromptedError);
    expect(getAgentSession("restarted-again")).toBeNull();
  });

  it("reports LOAD_FAILED when the agent cannot restore the session", async () => {
    harness = setupAcpHarness();
    insertAgentSession({
      id: "unknown-to-agent",
      agentId: "claude",
      acpSessionId: "fake-session-does-not-exist",
      title: null,
      cwd: harness.workspace,
      model: null,
      effort: null,
      conversationKey: null,
      promptCount: 3,
      createdAt: 1,
      updatedAt: 1,
    });
    const sink = createMemorySink();
    await runSubscription("unknown-to-agent", sink.sink);
    expect(sink.events.map((event) => event.type)).toEqual(["replay_start", "session_error"]);
    expect(sink.events[1]).toMatchObject({ code: "LOAD_FAILED" });
    expect(sink.sink.closed).toBe(true);
    await waitUntil(() => acpGlobals().processes.size === 0, 5000, "process cleanup");
    expect(getAgentSession("unknown-to-agent")).toMatchObject({ promptCount: 3 });
  });

  it("surfaces an adapter crash mid-turn and keeps the prompted session", async () => {
    harness = setupAcpHarness();
    const { session } = await createSession({ agentId: "claude" });
    const sink = createMemorySink();
    void runSubscription(session.id, sink.sink);

    const { turnId } = await promptSession(session.id, { text: "[crash]" });
    const failure = await sink.waitFor((event) => event.type === "session_error");
    expect(failure).toMatchObject({ code: "PROCESS_EXITED" });
    const end = await sink.waitFor((event) => event.type === "turn_end");
    expect(end).toMatchObject({ turnId, stopReason: "error" });
    await sink.waitForClose();
    await waitUntil(() => getLiveProcess(session.id) === null, 5000, "process exit");
    expect(getAgentSession(session.id)).toMatchObject({ promptCount: 1 });
    expect(getSessionDetail(session.id).busy).toBe(false);
  });

  it("closes the session and deletes the index entry", async () => {
    harness = setupAcpHarness();
    const { session } = await createSession({ agentId: "claude" });
    await promptSession(session.id, { text: "hello" });
    await waitUntil(() => getLiveProcess(session.id)?.turn === null, 5000, "turn end");
    await closeSession(session.id);
    expect(getLiveProcess(session.id)).toBeNull();
    expect(getAgentSession(session.id)).toBeNull();
    expect(acpGlobals().processes.size).toBe(0);
  });

  it("fails cleanly when the adapter exits before answering", async () => {
    harness = setupAcpHarness({ fakeEnv: { FAKE_ACP_EXIT_ON_START: "1" } });
    await expect(createSession({ agentId: "codex" })).rejects.toMatchObject({ errorCode: "PROCESS_EXITED" });
    await waitUntil(() => acpGlobals().processes.size === 0, 5000, "process cleanup");
    const agents = await listAgents(true);
    expect(agents.every((agent) => !agent.available)).toBe(true);
    expect(agents[1].reason).toContain("exited");
  });
});

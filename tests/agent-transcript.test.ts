import { describe, expect, it } from "vitest";
import {
  contentText,
  emptyTranscript,
  reduceTranscript,
  stripInjectedContext,
  type TranscriptState,
} from "@/client/agent/transcript";
import type { AgentSessionEvent } from "@/types/agent";

const SESSION = "session-1";

function chunk(sessionUpdate: string, text: string, turnId: string | null = "turn-1"): AgentSessionEvent {
  return {
    type: "update",
    sessionId: SESSION,
    turnId,
    update: { sessionUpdate, content: { type: "text", text } },
  };
}

function apply(events: AgentSessionEvent[]): TranscriptState {
  return events.reduce(reduceTranscript, emptyTranscript());
}

describe("agent transcript reduction", () => {
  it("merges consecutive chunks of the same kind inside one turn", () => {
    const state = apply([
      { type: "turn_start", sessionId: SESSION, turnId: "turn-1" },
      chunk("agent_message_chunk", "hel"),
      chunk("agent_message_chunk", "lo"),
      chunk("agent_thought_chunk", "thinking"),
      chunk("agent_message_chunk", " world"),
    ]);
    expect(state.entries.map((entry) => [entry.kind, entry.text])).toEqual([
      ["agent", "hello"],
      ["thinking", "thinking"],
      ["agent", " world"],
    ]);
    expect(state.busy).toBe(true);
  });

  it("keeps chunks of different turns apart", () => {
    const state = apply([
      { type: "turn_start", sessionId: SESSION, turnId: "turn-1" },
      chunk("agent_message_chunk", "first", "turn-1"),
      { type: "turn_end", sessionId: SESSION, turnId: "turn-1", stopReason: "end_turn", usage: null },
      { type: "turn_start", sessionId: SESSION, turnId: "turn-2" },
      chunk("agent_message_chunk", "second", "turn-2"),
    ]);
    expect(state.entries.map((entry) => entry.text)).toEqual(["first", "second"]);
    expect(state.busy).toBe(true);
  });

  it("rebuilds the same transcript from the same log, as a replay must", () => {
    const events: AgentSessionEvent[] = [
      chunk("user_message_chunk", "hi"),
      { type: "turn_start", sessionId: SESSION, turnId: "turn-1" },
      chunk("agent_message_chunk", "echo: hi"),
      { type: "turn_end", sessionId: SESSION, turnId: "turn-1", stopReason: "end_turn", usage: null },
    ];
    const first = apply(events);
    const second = apply(events);
    expect(second.entries.map((entry) => [entry.kind, entry.text])).toEqual(
      first.entries.map((entry) => [entry.kind, entry.text])
    );
    expect(second.busy).toBe(false);
  });

  it("tracks tool call status through updates and creates one entry per call", () => {
    const state = apply([
      {
        type: "update",
        sessionId: SESSION,
        turnId: "turn-1",
        update: { sessionUpdate: "tool_call", toolCallId: "call-1", title: "Run weibo-im contacts", kind: "execute", status: "pending" },
      },
      {
        type: "update",
        sessionId: SESSION,
        turnId: "turn-1",
        update: { sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "in_progress" },
      },
      {
        type: "update",
        sessionId: SESSION,
        turnId: "turn-1",
        update: { sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed" },
      },
    ]);
    expect(state.entries).toHaveLength(1);
    expect(state.entries[0].tool).toEqual({
      callId: "call-1",
      title: "Run weibo-im contacts",
      status: "completed",
      kind: "execute",
    });
  });

  it("records permissions as one line and never as a prompt", () => {
    const state = apply([
      { type: "permission", sessionId: SESSION, turnId: "turn-1", title: "Run weibo-im contacts", optionId: "always" },
    ]);
    expect(state.entries).toEqual([
      {
        id: "e1",
        kind: "permission",
        turnId: "turn-1",
        text: "已自动允许：Run weibo-im contacts",
        tool: null,
        code: "always",
      },
    ]);
  });

  it("notes only the stop reasons that are not a normal end of turn", () => {
    const cancelled = apply([
      { type: "turn_start", sessionId: SESSION, turnId: "turn-1" },
      { type: "turn_end", sessionId: SESSION, turnId: "turn-1", stopReason: "cancelled", usage: null },
    ]);
    expect(cancelled.entries.map((entry) => entry.text)).toEqual(["已停止本回合"]);
    expect(cancelled.busy).toBe(false);

    const finished = apply([
      { type: "turn_start", sessionId: SESSION, turnId: "turn-1" },
      { type: "turn_end", sessionId: SESSION, turnId: "turn-1", stopReason: "end_turn", usage: null },
    ]);
    expect(finished.entries).toEqual([]);
  });

  it("keeps session errors in the transcript with their code", () => {
    const state = apply([
      { type: "session_error", sessionId: SESSION, code: "PROMPT_FAILED", message: "prompt failed on purpose" },
    ]);
    expect(state.entries[0]).toMatchObject({ kind: "error", code: "PROMPT_FAILED", text: "prompt failed on purpose" });
  });

  it("ignores control frames and the agent's own bookkeeping updates", () => {
    const state = apply([
      { type: "replay_start", sessionId: SESSION },
      { type: "ping", sessionId: SESSION, at: 1 },
      { type: "update", sessionId: SESSION, turnId: null, update: { sessionUpdate: "current_mode_update", currentModeId: "bypassPermissions" } },
      { type: "update", sessionId: SESSION, turnId: null, update: { sessionUpdate: "config_option_update", configOptions: [] } },
      { type: "replay_end", sessionId: SESSION },
    ]);
    expect(state.entries).toEqual([]);
  });

  it("labels non-text content blocks instead of dropping them", () => {
    expect(contentText({ type: "text", text: "plain" })).toBe("plain");
    expect(contentText({ type: "image", mimeType: "image/png" })).toBe("[图片]");
    expect(contentText({ type: "resource_link", name: "AGENTS.md" })).toBe("[资源链接] AGENTS.md");
    expect(contentText(null)).toBe("");
  });

  it("hides the injected conversation context from the user bubble", () => {
    const injected =
      '<weibo-im-context conversation="group:101" name="群聊" kind="group" />\n' +
      "Fetch messages with `weibo-im messages group:101`; see `weibo-im --help`.\n" +
      "总结一下这个群";
    expect(stripInjectedContext(injected)).toBe("总结一下这个群");
    expect(stripInjectedContext("普通提示")).toBe("普通提示");
  });
});

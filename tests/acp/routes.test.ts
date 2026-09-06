import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET as getAgents } from "@/app/api/agent/agents/route";
import { GET as getSessions, POST as postSession } from "@/app/api/agent/sessions/route";
import { DELETE as deleteSession, GET as getSession } from "@/app/api/agent/sessions/[id]/route";
import { GET as getEvents } from "@/app/api/agent/sessions/[id]/events/route";
import { POST as postPrompt } from "@/app/api/agent/sessions/[id]/prompt/route";
import { POST as postCancel } from "@/app/api/agent/sessions/[id]/cancel/route";
import { POST as postConfig } from "@/app/api/agent/sessions/[id]/config/route";
import type { AgentSessionResponse, AgentsResponse, AgentSessionsResponse } from "@/types/agent";
import { isAgentChunk, readSse, setupAcpHarness, updateText, type AcpHarness } from "./helpers";

const BASE = "http://127.0.0.1:43999";

function context(id: string) {
  return { params: Promise.resolve({ id }) };
}

function jsonRequest(pathname: string, method: string, body?: unknown): NextRequest {
  return new NextRequest(`${BASE}${pathname}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function createSessionViaRoute(body: unknown = { agentId: "claude" }): Promise<AgentSessionResponse> {
  const response = await postSession(jsonRequest("/api/agent/sessions", "POST", body));
  expect(response.status).toBe(200);
  return (await response.json()) as AgentSessionResponse;
}

describe("/api/agent route contracts", () => {
  let harness: AcpHarness | null = null;

  afterEach(async () => {
    await harness?.cleanup();
    harness = null;
  });

  it("lists agents with the probe result and no-store caching", async () => {
    harness = setupAcpHarness();
    const response = await getAgents(new NextRequest(`${BASE}/api/agent/agents?refresh=1`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = (await response.json()) as AgentsResponse;
    expect(body.ok).toBe(true);
    expect(body.agents.map((agent) => [agent.id, agent.available])).toEqual([
      ["claude", true],
      ["codex", true],
    ]);
    expect(body.agents[0]).toMatchObject({ name: "Claude Code", adapterVersion: "0.0.0-fake", agentVersion: "0.1.0", reason: null });
    expect(typeof body.agents[0].probedAt).toBe("number");
  });

  it("validates session creation input", async () => {
    harness = setupAcpHarness();
    const badAgent = await postSession(jsonRequest("/api/agent/sessions", "POST", { agentId: "gemini" }));
    expect(badAgent.status).toBe(400);
    expect(await badAgent.json()).toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });

    const badJson = await postSession(jsonRequest("/api/agent/sessions", "POST", "{not json"));
    expect(badJson.status).toBe(400);

    const badKey = await postSession(
      jsonRequest("/api/agent/sessions", "POST", { agentId: "claude", conversationKey: "room:1" })
    );
    expect(badKey.status).toBe(400);
  });

  it("creates, lists, reads and deletes a session", async () => {
    harness = setupAcpHarness();
    const created = await createSessionViaRoute({ agentId: "codex", model: "fast-2" });
    expect(created).toMatchObject({
      ok: true,
      busy: false,
      session: { agentId: "codex", model: "fast-2", promptCount: 0, conversationKey: null },
    });
    expect(created.configOptions?.find((option) => option.id === "mode")?.currentValue).toBe("agent-full-access");

    const list = await getSessions();
    const listBody = (await list.json()) as AgentSessionsResponse;
    expect(listBody.sessions.map((session) => session.id)).toEqual([created.session.id]);

    const detail = await getSession(new NextRequest(`${BASE}/api/agent/sessions/${created.session.id}`), context(created.session.id));
    expect(detail.status).toBe(200);
    expect((await detail.json()) as AgentSessionResponse).toMatchObject({ ok: true, busy: false, session: { id: created.session.id } });

    const missing = await getSession(new NextRequest(`${BASE}/api/agent/sessions/nope`), context("nope"));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ ok: false, error: { code: "SESSION_NOT_FOUND" } });

    const malformed = await getSession(new NextRequest(`${BASE}/api/agent/sessions/x`), context("not a valid id!"));
    expect(malformed.status).toBe(400);

    const removed = await deleteSession(new NextRequest(`${BASE}/api/agent/sessions/${created.session.id}`, { method: "DELETE" }), context(created.session.id));
    expect(removed.status).toBe(200);
    const gone = await getSession(new NextRequest(`${BASE}/api/agent/sessions/${created.session.id}`), context(created.session.id));
    expect(gone.status).toBe(404);
    const removedAgain = await deleteSession(new NextRequest(`${BASE}/api/agent/sessions/${created.session.id}`, { method: "DELETE" }), context(created.session.id));
    expect(removedAgain.status).toBe(404);
  });

  it("streams prompt turns over SSE with the first event inside one second", async () => {
    harness = setupAcpHarness();
    const { session } = await createSessionViaRoute();
    const abort = new AbortController();
    const startedAt = Date.now();
    const response = await getEvents(
      new NextRequest(`${BASE}/api/agent/sessions/${session.id}/events`, { signal: abort.signal }),
      context(session.id)
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(response.headers.get("connection")).toBe("keep-alive");

    const stream = readSse(response);
    const first = await stream.next(1000);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(first).toEqual({ type: "replay_start", sessionId: session.id });
    // Setting full access, model and effort each publish an update, and how many have
    // landed by the time this subscriber attaches is a matter of timing. What the replay
    // window guarantees is its shape: the two markers, with nothing but updates between.
    const replayEnd = await stream.until((event) => event.type === "replay_end");
    expect(replayEnd).toEqual({ type: "replay_end", sessionId: session.id });
    const replayed = stream.events.map((event) => event.type);
    expect(replayed[0]).toBe("replay_start");
    expect(replayed[replayed.length - 1]).toBe("replay_end");
    expect(new Set(replayed.slice(1, -1))).toEqual(new Set(["update"]));

    const prompted = await postPrompt(
      jsonRequest(`/api/agent/sessions/${session.id}/prompt`, "POST", { text: "hello over http" }),
      context(session.id)
    );
    expect(prompted.status).toBe(200);
    const { turnId } = (await prompted.json()) as { ok: true; turnId: string };
    expect(await stream.next()).toEqual({ type: "turn_start", sessionId: session.id, turnId });
    const chunk = await stream.until(isAgentChunk);
    expect(updateText(chunk)).toBe("echo: hello over http");
    const end = await stream.until((event) => event.type === "turn_end");
    expect(end).toMatchObject({ turnId, stopReason: "end_turn" });

    abort.abort();
    await stream.close();
  });

  it("rejects malformed prompts and concurrent turns", async () => {
    harness = setupAcpHarness();
    const { session } = await createSessionViaRoute();
    const empty = await postPrompt(jsonRequest(`/api/agent/sessions/${session.id}/prompt`, "POST", { text: "   " }), context(session.id));
    expect(empty.status).toBe(400);

    const slow = await postPrompt(jsonRequest(`/api/agent/sessions/${session.id}/prompt`, "POST", { text: "[slow]" }), context(session.id));
    expect(slow.status).toBe(200);
    const busy = await postPrompt(jsonRequest(`/api/agent/sessions/${session.id}/prompt`, "POST", { text: "again" }), context(session.id));
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ ok: false, error: { code: "SESSION_BUSY" } });

    const detail = await getSession(new NextRequest(`${BASE}/api/agent/sessions/${session.id}`), context(session.id));
    expect(((await detail.json()) as AgentSessionResponse).busy).toBe(true);

    const unknown = await postPrompt(jsonRequest(`/api/agent/sessions/missing/prompt`, "POST", { text: "hi" }), context("missing"));
    expect(unknown.status).toBe(404);
  });

  it("updates config options and cancels turns", async () => {
    harness = setupAcpHarness();
    const { session } = await createSessionViaRoute();
    const changed = await postConfig(
      jsonRequest(`/api/agent/sessions/${session.id}/config`, "POST", { configId: "model", value: "smart-1" }),
      context(session.id)
    );
    expect(changed.status).toBe(200);
    const body = (await changed.json()) as { ok: true; configOptions: { id: string; currentValue: unknown; options?: { value: string }[] }[] };
    expect(body.configOptions.find((option) => option.id === "model")?.currentValue).toBe("smart-1");
    expect(body.configOptions.find((option) => option.id === "thought_level")?.options?.map((choice) => choice.value)).toEqual(["medium", "high", "max"]);

    const toggled = await postConfig(
      jsonRequest(`/api/agent/sessions/${session.id}/config`, "POST", { configId: "verbose", value: true }),
      context(session.id)
    );
    expect(((await toggled.json()) as typeof body).configOptions.find((option) => option.id === "verbose")?.currentValue).toBe(true);

    const invalid = await postConfig(
      jsonRequest(`/api/agent/sessions/${session.id}/config`, "POST", { configId: "model", value: "unknown" }),
      context(session.id)
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });

    const missingValue = await postConfig(
      jsonRequest(`/api/agent/sessions/${session.id}/config`, "POST", { configId: "model" }),
      context(session.id)
    );
    expect(missingValue.status).toBe(400);

    const response = await getEvents(new NextRequest(`${BASE}/api/agent/sessions/${session.id}/events`), context(session.id));
    const stream = readSse(response);
    await stream.until((event) => event.type === "replay_end");
    const hung = await postPrompt(jsonRequest(`/api/agent/sessions/${session.id}/prompt`, "POST", { text: "[hang]" }), context(session.id));
    expect(hung.status).toBe(200);
    await stream.until(isAgentChunk);
    const cancelled = await postCancel(new NextRequest(`${BASE}/api/agent/sessions/${session.id}/cancel`, { method: "POST" }), context(session.id));
    expect(cancelled.status).toBe(200);
    const end = await stream.until((event) => event.type === "turn_end");
    expect(end).toMatchObject({ stopReason: "cancelled" });
    await stream.close();

    const idle = await postCancel(new NextRequest(`${BASE}/api/agent/sessions/${session.id}/cancel`, { method: "POST" }), context(session.id));
    expect(idle.status).toBe(200);
  });

  it("answers unknown sessions on the events route as JSON", async () => {
    harness = setupAcpHarness();
    const response = await getEvents(new NextRequest(`${BASE}/api/agent/sessions/missing/events`), context("missing"));
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "SESSION_NOT_FOUND" } });
  });

  it("sends pings on the configured interval", async () => {
    harness = setupAcpHarness({ pingMs: 100 });
    const { session } = await createSessionViaRoute();
    const response = await getEvents(new NextRequest(`${BASE}/api/agent/sessions/${session.id}/events`), context(session.id));
    const stream = readSse(response);
    await stream.until((event) => event.type === "replay_end");
    const ping = await stream.until((event) => event.type === "ping", 2000);
    expect(ping).toMatchObject({ type: "ping", sessionId: session.id });
    expect(typeof (ping as { at: number }).at).toBe("number");
    await stream.close();
  });
});

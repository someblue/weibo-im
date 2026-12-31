import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/weibo/like/route";
import { readGroupReactions } from "@/server/im/read-through";
import { reactionCases, excludedCases } from "./fixtures/reaction-matrix";
import { storedMessage, type StoredMessageRow } from "@/server/store/messages";

const account = vi.hoisted(() => ({ uid: "42" }));
vi.mock("@/server/weibo/session", () => ({
  getServerSession: () => ({ cookie: "synthetic", accountId: "uid:" + account.uid, ownUserId: account.uid }),
}));
vi.mock("@/server/store/messages", () => ({
  storedMessage: vi.fn(() => row({ content: "hello" })),
}));
vi.mock("@/server/im/read-through", () => ({
  invalidateAfterSend: vi.fn(), readGroupReactions: vi.fn(),
}));

function row(raw: object): StoredMessageRow {
  return { messageId: "5", ord: BigInt(5), time: 1, rawJson: JSON.stringify({ id: "5", ...raw }),
    originalJson: null, isRecalled: false, summaryOnly: false, quoteSourceId: null,
    preservedText: null, preservedImage: null };
}

function request(extra: Record<string, unknown>) {
  return POST(new NextRequest("http://localhost/api/weibo/like", {
    method: "POST", headers: { host: "localhost", origin: "http://localhost" },
    body: JSON.stringify({ accountId: "uid:42", conversationKey: "group:101", messageId: "5", ...extra }),
  }));
}

afterEach(() => {
  account.uid = "42";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("only writes configured group reactions and sends exact upstream form names and types", async () => {
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes("query_primary_info.json")) return Response.json({ attitude_config: { attitudes: ["打call", "good", "未知"] } });
    expect(url).toBe("https://api.weibo.com/webim/groupchat/attitude.json");
    expect(init.method).toBe("POST");
    return Response.json({ result: true });
  });
  vi.stubGlobal("fetch", fetcher);
  expect(await (await request({ action: "choices" })).json()).toMatchObject({ names: ["打call", "good"] });
  for (const extra of [{ conversationKey: "dm:101" }, { selected: 1 }, { name: "未知" }, { name: "心" }]) {
    expect((await request({ name: "打call", selected: true, ...extra })).status).toBe(400);
  }
  vi.mocked(storedMessage).mockReturnValueOnce(undefined).mockReturnValueOnce({ ...row({ content: "hello" }), summaryOnly: true });
  for (let i = 0; i < 2; i++) expect((await request({ name: "打call", selected: true })).status).toBe(400);
  expect(fetcher).toHaveBeenCalledTimes(1);
  for (const selected of [true, false]) {
    vi.mocked(readGroupReactions).mockResolvedValueOnce(selected ? [{ name: "打call", count: 1, selected }] : []);
    expect((await request({ name: "打call", selected })).status).toBe(200);
    expect(Object.fromEntries(fetcher.mock.calls.at(-1)![1].body as URLSearchParams)).toEqual({
      source: "209678993", gid: "101", mid: "5", attitude: "打call", type: selected ? "1" : "2",
    });
  }
});

it("reads back after timeout and manual refresh never repeats the write", async () => {
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes("query_primary_info.json")) return Response.json({ attitude_config: { attitudes: ["打call", "good", "未知"] } });
    throw new DOMException("timeout", "TimeoutError");
  });
  vi.stubGlobal("fetch", fetcher);
  vi.mocked(readGroupReactions).mockResolvedValue([]);
  expect((await request({ name: "good", selected: true })).status).toBe(502);
  expect((await request({ action: "refresh" })).status).toBe(200);
  expect(readGroupReactions).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls.filter(([url]) => url.includes("attitude.json"))).toHaveLength(1);
});

it.each(reactionCases)("adds and cancels both quick likes and picker reactions for %s", async (_, raw) => {
  vi.mocked(storedMessage).mockReturnValue(row(raw));
  const fetcher = vi.fn(async (url: string) => Response.json(url.includes("query_primary_info")
    ? { attitude_config: { attitudes: ["打call", "good"] } } : { result: true }));
  vi.stubGlobal("fetch", fetcher);
  for (const name of ["good", "打call"]) {
    for (const selected of [true, false]) {
      vi.mocked(readGroupReactions).mockResolvedValueOnce(selected ? [{ name, count: 1, selected }] : []);
      expect((await request({ name, selected })).status).toBe(200);
    }
  }
  expect(fetcher.mock.calls.filter(([url]) => url.includes("attitude.json"))).toHaveLength(4);
});

it("rejects even quick likes on excluded and incomplete targets before any request", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const full = row({ content: "hello" });
  for (const target of [...excludedCases.map(([, raw]) => row(raw)), { ...full, summaryOnly: true },
    { ...full, isRecalled: true, originalJson: full.rawJson }, { ...full, isRecalled: true }]) {
    vi.mocked(storedMessage).mockReturnValue(target);
    for (const name of ["good", "打call"]) {
      expect((await request({ name, selected: true })).status).toBe(400);
    }
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it("does not write if the original is withdrawn while resolving the list", async () => {
  account.uid = "43";
  const full = row({ content: "hello" });
  vi.mocked(storedMessage).mockReturnValueOnce(full).mockReturnValueOnce({ ...full, isRecalled: true });
  const fetcher = vi.fn(async () => Response.json({ attitude_config: { attitudes: ["good"] } }));
  vi.stubGlobal("fetch", fetcher);
  expect((await request({ selected: true, accountId: "uid:43" })).status).toBe(400);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(readGroupReactions).not.toHaveBeenCalled();
});

it("evicts broken configuration and shares the next successful request for this account", async () => {
  account.uid = "44";
  vi.useFakeTimers();
  const fetcher = vi.fn().mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ attitude_config: { attitudes: [] } }))
    .mockResolvedValueOnce(Response.json({ attitude_config: { attitudes: ["good", "鼓掌"] } }));
  vi.stubGlobal("fetch", fetcher);
  const load = () => request({ action: "choices", accountId: "uid:" + account.uid });
  for (let i = 0; i < 3; i++) expect((await load()).status).toBe(502);
  for (const result of await Promise.all([load(), load()])) {
    expect(await result.json()).toMatchObject({ names: ["鼓掌", "good"] });
  }
  expect((await load()).status).toBe(200);
  expect(fetcher).toHaveBeenCalledTimes(4);
  account.uid = "45";
  fetcher.mockResolvedValueOnce(Response.json({ attitude_config: { attitudes: ["心"] } }));
  expect(await (await load()).json()).toMatchObject({ names: ["心"] });
  vi.advanceTimersByTime(301_000);
  fetcher.mockResolvedValueOnce(Response.json({ attitude_config: { attitudes: ["good"] } }));
  expect(await (await load()).json()).toMatchObject({ names: ["good"] });
  expect(fetcher).toHaveBeenCalledTimes(6);
});

it("keeps a late configuration failure separate from the renewed session", async () => {
  const { binding } = await import("@/server/accounts/registry");
  const { SessionExpiredError } = await import("@/server/weibo/errors");
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn().mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({ attitude_config: { attitudes: ["good"] } }));
  vi.stubGlobal("fetch", fetcher);
  const read = (credentialGeneration: number) => binding.run(
    { uid: "42", revision: "test", desktop: true, credentialGeneration },
    () => request({ action: "choices" }),
  );
  const stale = read(1);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  const fresh = read(2);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  pending.reject(new SessionExpiredError());
  expect((await stale).ok).toBe(false);
  expect(await (await fresh).json()).toMatchObject({ names: ["good"] });
  expect((await read(2)).ok).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("finishes read-back before the next write to the same message", async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof readGroupReactions>>>();
  const order: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.includes("query_primary_info")) return Response.json({ attitude_config: { attitudes: ["good"] } });
    order.push((init.body as URLSearchParams).get("type")!);
    return Response.json({ result: true });
  });
  vi.mocked(readGroupReactions).mockImplementationOnce(() => pending.promise).mockResolvedValueOnce([]);
  const first = request({ selected: true });
  await vi.waitFor(() => expect(readGroupReactions).toHaveBeenCalledTimes(1));
  const second = request({ selected: false });
  await new Promise(resolve => setImmediate(resolve));
  expect(order).toEqual(["1"]);
  pending.resolve([{ name: "good", count: 1, selected: true }]);
  expect((await first).status).toBe(200);
  expect((await second).status).toBe(200);
  expect(order).toEqual(["1", "2"]);
});

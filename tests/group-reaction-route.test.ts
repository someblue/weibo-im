import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/weibo/like/route";
import { readGroupReactions } from "@/server/im/read-through";
import { activeMessageRaw } from "@/server/store/messages";

vi.mock("@/server/weibo/session", () => ({
  getServerSession: () => ({ cookie: "synthetic", accountId: "uid:42", ownUserId: "42" }),
}));
vi.mock("@/server/store/messages", () => ({
  activeMessageRaw: vi.fn(() => JSON.stringify({ id: "5", content: "hello" })),
}));
vi.mock("@/server/im/read-through", () => ({
  invalidateAfterSend: vi.fn(), readGroupReactions: vi.fn(),
}));

function request(extra: Record<string, unknown>) {
  return POST(new NextRequest("http://localhost/api/weibo/like", {
    method: "POST", headers: { host: "localhost", origin: "http://localhost" },
    body: JSON.stringify({ accountId: "uid:42", conversationKey: "group:101", messageId: "5", ...extra }),
  }));
}

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("only writes configured group text reactions and sends exact upstream form names and types", async () => {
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
  vi.mocked(activeMessageRaw).mockReturnValueOnce(undefined).mockReturnValueOnce(JSON.stringify({ id: "5", content: "photo", media_type: 1 }));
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

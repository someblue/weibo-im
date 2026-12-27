import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/weibo/search/route";
import { GET as messages } from "@/app/api/weibo/messages/route";
import { GET as timeline } from "@/app/api/weibo/timeline/route";
import { fetchConversationSearch, fetchMessages, fetchTimeline } from "@/client/im/transport";
import { saveBannerFilter } from "@/server/im/banner-filter";
import { toUpsert } from "@/server/im/history";
import { countMessages, getDatabase, mergeRange, resetStoreForTests, upsertMessages } from "@/server/store";
import * as worker from "@/server/store/search-worker";
import type { ConversationKey } from "@/types/api";

const account = "uid:201";
const group = "group:901";
const origin = "http://localhost";
const row = (id: number, content = "sample") => ({ id: String(id), time: 1700000000 + id, content });
const request = (body: unknown, source = origin) => new NextRequest(origin + "/api/weibo/search", {
  method: "POST", headers: { host: "localhost", origin: source }, body: JSON.stringify(body),
});
const search = (key: ConversationKey, query = "", offset = 0) =>
  fetchConversationSearch(account, key, query, offset, new AbortController().signal);
const upstream = vi.fn<(url: string) => Promise<Response>>();
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "conversation-search-"));
  vi.stubEnv("WEIBO_IM_DB", path.join(dir, "history.sqlite"));
  vi.stubEnv("WEIBO_COOKIE", "synthetic");
  vi.stubEnv("WEIBO_ACCOUNT_ID", "201");
  resetStoreForTests();
  upstream.mockReset().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (url === "/api/weibo/search") return POST(request(JSON.parse(String(init.body))));
    if (url.startsWith("/api/weibo/messages?")) return messages(new NextRequest(origin + url, { headers: init.headers }));
    if (url.startsWith("/api/weibo/timeline?")) return timeline(new NextRequest(origin + url));
    return upstream(url);
  });
});

afterEach(async () => {
  await worker.closeSearchWorker();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetStoreForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

for (const isGroup of [false, true]) {
  const key = isGroup ? group : "dm:901";
  it(`${key} extends at the saved edge, commits before display and reads offline after reopening`, async () => {
    const rows = Array.from({ length: 115 }, (_, i) => row(i + 1, i === 40 ? "sample 41" : "sample"));
    upsertMessages(account, key, rows.map(toUpsert), 1);
    mergeRange(account, key, { minOrd: BigInt(1), maxOrd: BigInt(115), reachedStart: false });
    expect(await search(key)).toMatchObject({ total: 115, earliest: rows[0].time, hits: [] });
    expect(await search(key, "Sample 41")).toMatchObject({ matchCount: 1, hits: [{ messageId: "41" }] });
    expect(await search(key, "missing")).toMatchObject({ matchCount: 0 });
    expect(upstream).not.toHaveBeenCalled();

    const otherKey = isGroup ? "group:902" : "dm:902";
    const recent = Array.from({ length: 40 }, (_, i) => row(i + 41));
    upsertMessages(account, otherKey, recent.map(toUpsert), 1);
    mergeRange(account, otherKey, { minOrd: BigInt(41), maxOrd: BigInt(80), reachedStart: false });
    expect(await search(otherKey, "missing")).toMatchObject({ olderCursor: "41", total: 40, matchCount: 0 });
    expect(countMessages(account, otherKey)).toBe(40);
    await expect(fetchMessages({ id: "902", isGroup, maxMid: "61", expectedAccountId: account,
      searchExtension: true })).rejects.toMatchObject({ code: "CURSOR_CHANGED" });
    expect(upstream).not.toHaveBeenCalled();
    const older = [row(41), row(40), row(39, "missing"), row(39, "missing")];
    upstream.mockResolvedValueOnce(Response.json(isGroup ? { messages: older } : { direct_messages: older }));
    const result = await fetchMessages({ id: "902", isGroup, maxMid: "41", expectedAccountId: account,
      searchExtension: true, count: 100 });
    expect(result).toMatchObject({ searchCursor: null, upstream: { status: "ok" } });
    expect(new URL(upstream.mock.calls[0][0]).searchParams.get(isGroup ? "max_mid" : "max_id")).toBe("41");
    expect(countMessages(account, otherKey)).toBe(42);
    expect(await search(otherKey, "missing")).toMatchObject({ total: 42, matchCount: 1, hits: [{ messageId: "39" }] });
    await expect(fetchMessages({ id: "902", isGroup, maxMid: "41", expectedAccountId: account,
      searchExtension: true })).rejects.toMatchObject({ code: "CURSOR_CHANGED" });
    await worker.closeSearchWorker();
    resetStoreForTests();
    expect(await search(otherKey, "missing")).toMatchObject({ total: 42, matchCount: 1, olderCursor: null });
    const around = await fetchTimeline(account, otherKey, "39", "around", new AbortController().signal, true);
    expect(around?.messages[0].id).toBe("39");
    expect(upstream).toHaveBeenCalledTimes(1);
  });
}

it("uses display text, not preserved text, and rechecks local visibility after changes", async () => {
  const seed = [
    { ...row(1, ""), type: 344 },
    ...Array.from({ length: 20 }, (_, i) => row(i + 2)),
  ];
  upsertMessages(account, group, seed.map(toUpsert), 1);
  expect(await search(group, "撤回")).toMatchObject({ total: 21, matchCount: 1, hits: [{ messageId: "1" }] });
  upsertMessages(account, group, [
    row(22, "old"), row(22, "corrected"), { ...row(23, "hidden"), type: 3 },
    { ...row(24, "hidden"), sub_type: 102 }, row(25, "archive"),
    { ...row(25, "成员 撤回了一条消息"), type: 344 },
    { ...row(26, "成员加入"), type: 322, sub_type: 101 },
  ].map(toUpsert), 2);
  upsertMessages(account, group, [toUpsert(row(27, "hidden"))], 3, true);
  upsertMessages("uid:202", group, [toUpsert(row(1, "hidden"))], 3);
  upsertMessages(account, "dm:901", [toUpsert(row(1, "hidden"))], 3);
  expect((await search(group, "hidden")).hits.map(hit => hit.messageId)).toEqual(["27"]);
  saveBannerFilter(account, "901", { enabled: true, keys: ["known:join"] }, { enabled: false, keys: [] });
  expect(await search(group, "hidden")).toMatchObject({ matchCount: 0, total: 24 });
  expect((await search(group, "成员加入")).matchCount).toBe(1); // Full banners can be temporarily revealed.
  expect((await search(group, "archive")).matchCount).toBe(1);
  expect((await search(group, "old")).matchCount).toBe(0);
  expect((await search(group, "corrected")).matchCount).toBe(1);
  getDatabase().prepare("delete from messages where account_id=? and conversation_key=? and message_id='22'").run(account, group);
  expect(await search(group, "corrected")).toMatchObject({ total: 23, matchCount: 0 });
  expect(upstream).not.toHaveBeenCalled();
});

it("pages across worker batches and disconnected history without rounding equal-time IDs", async () => {
  const ids = Array.from({ length: 513 }, (_, i) => String(BigInt("9007199254740993") + BigInt(i)));
  upsertMessages(account, group, ids.map(id => toUpsert({ ...row(1, "100%_Ö"), id })), 1);
  const read: string[] = [];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const page = await search(group, " %_ö ", offset);
    expect(page.matchCount).toBe(ids.length);
    expect(page.hits.length).toBeLessThanOrEqual(100);
    read.push(...page.hits.map(hit => hit.messageId));
  }
  expect(read).toEqual(ids.reverse());
});

it("requires the local origin, account and typed conversation and does not echo the query", async () => {
  const body = { accountId: account, conversationKey: group, query: "private sample", offset: 0 };
  expect((await POST(request(body, "https://example.org"))).status).toBe(403);
  expect((await POST(request({ ...body, accountId: "uid:202" }))).status).toBe(409);
  expect((await POST(request({ ...body, conversationKey: null }))).status).toBe(400);
  const response = await POST(request(body));
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.text()).not.toContain(body.query);
  expect(upstream).not.toHaveBeenCalled();
});

it("discards a stale matching body replaced while the worker was reading", async () => {
  upsertMessages(account, group, [toUpsert(row(9, "old"))], 1);
  const read = worker.searchFileDatabase;
  const scans = vi.spyOn(worker, "searchFileDatabase").mockImplementationOnce(async query => {
    const snapshot = await read(query)!;
    upsertMessages(account, group, [toUpsert(row(9, "replacement"))], 2);
    return snapshot;
  });
  expect(await search(group, "old")).toMatchObject({ total: 1, hits: [], matchCount: 0 });
  expect(scans).toHaveBeenCalledTimes(2);
  expect(await search(group, "replacement")).toMatchObject({ total: 1, matchCount: 1 });
});

it("never returns a worker reply after an account switch", async () => {
  upsertMessages(account, group, [toUpsert(row(9, "old"))], 1);
  const read = worker.searchFileDatabase;
  vi.spyOn(worker, "searchFileDatabase").mockImplementationOnce(async query => {
    const snapshot = await read(query)!;
    vi.stubEnv("WEIBO_ACCOUNT_ID", "202");
    return snapshot;
  });
  const response = await POST(request({ accountId: account, conversationKey: group, query: "old", offset: 0 }));
  expect(response.status).toBe(409);
  expect(await response.text()).not.toContain("old");
});

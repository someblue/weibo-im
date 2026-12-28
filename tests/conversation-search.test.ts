import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/weibo/search/route";
import { GET as messages } from "@/app/api/weibo/messages/route";
import { GET as poll } from "@/app/api/weibo/poll/route";
import { GET as quoteRecord } from "@/app/api/weibo/quote-record/route";
import { GET as timeline, POST as windowRoute } from "@/app/api/weibo/timeline/route";
import { fetchConversationSearch, fetchMessages, fetchSearchRevision, fetchTimeline, fetchTimelineWindow } from "@/client/im/transport";
import { saveBannerFilter } from "@/server/im/banner-filter";
import { toUpsert } from "@/server/im/history";
import { settleBackfillsForTests } from "@/server/im/read-through";
import { countMessages, getDatabase, mergeRange, resetStoreForTests, upsertMessages } from "@/server/store";
import * as worker from "@/server/store/search-worker";
import type { ConversationKey, ConversationSearchCursor } from "@/types/api";

const account = "uid:201";
const group = "group:901";
const origin = "http://localhost";
const row = (id: number, content = "sample") => ({ id: String(id), time: 1700000000 + id, content });
const request = (body: unknown, source = origin) => new NextRequest(origin + "/api/weibo/search", {
  method: "POST", headers: { host: "localhost", origin: source }, body: JSON.stringify(body),
});
const search = (key: ConversationKey, query = "", cursor: ConversationSearchCursor | null = null) =>
  fetchConversationSearch(account, key, query, cursor, new AbortController().signal);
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
    if (url === "/api/weibo/timeline") return windowRoute(request(JSON.parse(String(init.body))));
    if (url.startsWith("/api/weibo/timeline?")) return timeline(new NextRequest(origin + url));
    return upstream(url);
  });
});

afterEach(async () => {
  await settleBackfillsForTests();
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
  const locate = (id: string) => fetchTimeline(account, group, id, "around", new AbortController().signal, true);
  expect((await locate("27"))?.messages).toEqual([]);
  expect((await locate("26"))?.messages[0].id).toBe("26");
  expect((await search(group, "成员加入")).matchCount).toBe(1); // Full banners can be temporarily revealed.
  expect((await search(group, "archive")).matchCount).toBe(1);
  expect((await search(group, "old")).matchCount).toBe(0);
  expect((await search(group, "corrected")).matchCount).toBe(1);
  getDatabase().prepare("delete from messages where account_id=? and conversation_key=? and message_id='22'").run(account, group);
  expect(await search(group, "corrected")).toMatchObject({ total: 23, matchCount: 0 });
  expect(await locate("22")).toBeNull();
  expect(upstream).not.toHaveBeenCalled();
});

it("pages across worker batches and disconnected history without rounding equal-time IDs", async () => {
  const ids = Array.from({ length: 513 }, (_, i) => String(BigInt("9007199254740993") + BigInt(i)));
  upsertMessages(account, group, ids.map(id => toUpsert({ ...row(1, "100%_Ö"), id })), 1);
  const read: string[] = [];
  let cursor: ConversationSearchCursor | null = null;
  do {
    const page = await search(group, " %_ö ", cursor);
    cursor = page.next;
    expect(page.matchCount).toBe(ids.length);
    expect(page.hits.length).toBeLessThanOrEqual(100);
    read.push(...page.hits.map(hit => hit.messageId));
  } while (cursor);
  expect(read).toEqual(ids.reverse());
});

it("requires the local origin, account and typed conversation and does not echo the query", async () => {
  const body = { accountId: account, conversationKey: group, query: "private sample", cursor: null };
  expect((await POST(request(body, "https://example.org"))).status).toBe(403);
  expect((await POST(request({ ...body, accountId: "uid:202" }))).status).toBe(409);
  expect((await POST(request({ ...body, conversationKey: null }))).status).toBe(400);
  expect((await POST(request({ ...body, cursor: { time: 1, messageId: "bad", direction: "older" } }))).status).toBe(400);
  expect((await POST(request({ ...body, revisionOnly: true, accountId: "uid:202" }))).status).toBe(409);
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
  const response = await POST(request({ accountId: account, conversationKey: group, query: "old", cursor: null }));
  expect(response.status).toBe(409);
  expect(await response.text()).not.toContain("old");
});

for (const change of ["edit", "delete", "insert", "same-count", "recall", "boundary"] as const) {
  it(`continues by equal-time ID after a concurrent ${change}, including on return`, async () => {
    const sample = (id: number, text = "sample") => ({ ...row(id, text), time: 1700000000 });
    const put = (...rows: ReturnType<typeof sample>[]) => upsertMessages(account, group, rows.map(toUpsert), 1);
    put(...Array.from({ length: 115 }, (_, i) => sample(i + 1, change === "same-count" && i === 2 ? "other" : "sample")));
    const first = await search(group, "sample");
    expect(first.hits.at(-1)?.messageId).toBe("16");
    if (change === "insert") put(sample(116));
    if (change === "edit") put(sample(115, "updated"));
    if (change === "same-count") put(sample(115, "updated"), sample(3));
    if (change === "recall") upsertMessages(account, group, [toUpsert({ ...sample(115, ""), type: 344 })], 2);
    if (change === "delete" || change === "boundary")
      getDatabase().prepare("delete from messages where message_id=?").run(change === "delete" ? "115" : "16");

    const second = await search(group, "sample", first.next);
    expect(second.hits.map(hit => hit.messageId)).toEqual(Array.from({ length: 15 }, (_, i) => String(15 - i)));
    expect(second.next).toBeNull();
    expect(second.offset).toBe(second.matchCount - 15);
    const back = await search(group, "sample", second.previous);
    expect(back.hits.at(-1)?.messageId).toBe(change === "boundary" ? "17" : "16");
    if (change === "insert") {
      expect(back.hits[0].messageId).toBe("115");
      expect((await search(group, "sample", back.previous)).hits.map(hit => hit.messageId)).toEqual(["116"]);
    }
    expect((await search(group, "sample", back.next)).hits).toEqual(second.hits);
  });
}

const revision = () => fetchSearchRevision(account, group, new AbortController().signal);

it("searches a polled arrival and an exact quote recovered inside the same page as soon as each route replies", async () => {
  const tail = Array.from({ length: 21 }, (_, i) => 46 - i).filter(id => id !== 40)
    .map(id => row(id, id === 28 ? "arrival" : "other"));
  upstream.mockResolvedValueOnce(Response.json({ messages: tail }));
  const result = await poll(new NextRequest(origin + "/api/weibo/poll?activeId=901&isGroup=true&sinceTime=0"));
  expect((await result.json()).newMessages).toHaveLength(20);
  expect(await search(group, "arrival")).toMatchObject({ total: 20, matchCount: 1, hits: [{ messageId: "28" }] });
  expect(await search(group, "source")).toMatchObject({ matchCount: 0 });

  upstream.mockResolvedValueOnce(Response.json({ messages: [row(40, "source")] }));
  const params = new URLSearchParams({ accountId: account, conversationKey: group, messageId: "40", upstream: "true" });
  const quote = await quoteRecord(new NextRequest(origin + "/api/weibo/quote-record?" + params));
  expect((await quote.json()).messages).toContainEqual(expect.objectContaining({ id: "40" }));
  expect(await search(group, "source")).toMatchObject({ total: 21, matchCount: 1, hits: [{ messageId: "40" }] });
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("detects committed background pages despite a stationary tail and ignores duplicate polls without scanning", async () => {
  const rows = (lo: number, hi: number) =>
    Array.from({ length: hi - lo + 1 }, (_, i) => row(i + lo, "sample " + (i + lo)));
  upsertMessages(account, group, rows(1, 40).map(toUpsert), 1);
  mergeRange(account, group, { minOrd: BigInt(1), maxOrd: BigInt(40), reachedStart: false });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  upstream.mockImplementation(async url => {
    const before = Number(new URL(url).searchParams.get("max_mid"));
    if (before) await gate;
    return Response.json({ messages: (before ? rows(Math.max(40, before - 20), before - 1) : rows(96, 115)).reverse() });
  });
  const tail = () => fetchMessages({ id: "901", isGroup: true, count: 20, expectedAccountId: account });
  try {
    expect((await tail()).messages[0].id).toBe("96");
    const before = await search(group, "sample 41");
    expect(before).toMatchObject({ total: 60, matchCount: 0 });
    release();
    await settleBackfillsForTests();
    expect(upstream.mock.calls.map(([url]) => new URL(url).searchParams.get("max_mid"))).toEqual(["0", "96", "76", "56"]);
    expect(await revision()).not.toBe(before.revision);
    const after = await search(group, "sample 41");
    expect(after).toMatchObject({ total: 115, matchCount: 1 });
    const scans = vi.spyOn(worker, "searchFileDatabase");
    for (const time of [2, 3]) {
      upsertMessages(account, group, rows(96, 115).map(toUpsert), time);
      expect(await revision()).toBe(after.revision);
    }
    expect(scans).not.toHaveBeenCalled();
  } finally {
    release();
  }
});

it("isolates revisions by account and conversation across SQLite connections and rollbacks", async () => {
  upsertMessages(account, group, [toUpsert(row(1, "alpha"))], 1);
  const before = await revision();
  upsertMessages("uid:202", group, [toUpsert(row(1))], 2);
  upsertMessages(account, "dm:901", [toUpsert(row(1))], 2);
  const writer = new DatabaseSync(path.join(dir, "history.sqlite"));
  try {
    writer.exec("update messages set last_seen_at=4; begin; delete from messages; rollback");
    expect(await revision()).toBe(before);
    const update = writer.prepare("update messages set raw_json=? where account_id=? and conversation_key=?");
    update.run(JSON.stringify(row(1, "beta")), account, group);
    const changed = await revision();
    expect(changed).not.toBe(before);
    expect(await search(group, "beta")).toMatchObject({ total: 1, matchCount: 1, revision: changed });
    writer.exec("delete from messages");
    expect(await revision()).not.toBe(changed);
    expect(await search(group, "beta")).toMatchObject({ total: 0, matchCount: 0 });
  } finally { writer.close(); }
});

it("adds change detection to a v17 history without rewriting rows or requiring a reindex", async () => {
  upsertMessages(account, group, [toUpsert(row(1, "legacy"))], 1);
  const db = getDatabase();
  const original = db.prepare("select * from messages").all();
  db.exec(`drop trigger search_revision_insert; drop trigger search_revision_update;
    drop trigger search_revision_delete; drop table search_revisions; update schema_version set version=17`);
  resetStoreForTests();
  expect(getDatabase().prepare("select * from messages").all()).toEqual(original);
  const initial = await search(group, "legacy");
  expect(initial.matchCount).toBe(1);
  expect(getDatabase().prepare("select * from search_revisions").all()).toEqual([]);
  upsertMessages(account, group, [toUpsert(row(1, "fixed"))], 2);
  const edited = await revision();
  expect(edited).not.toBe(initial.revision);
  expect((await search(group, "fixed")).matchCount).toBe(1);
  getDatabase().exec("update messages set conversation_key='dm:901'");
  expect(await revision()).not.toBe(edited);
  expect((await search(group, "fixed")).matchCount).toBe(0);
  expect((await search("dm:901", "fixed")).matchCount).toBe(1);
});

it("reprojects a return window locally after edits, suppression, deletion and filter changes", async () => {
  const ids = ["41", "42", "43", "44", "45", "46"];
  const read = async () => (await fetchTimelineWindow(account, group, ids, new AbortController().signal)).messages;
  upsertMessages(account, group, ids.slice(0, 4).map(id => toUpsert(row(Number(id)))), 1);
  upsertMessages("uid:202", group, [toUpsert(row(45, "private"))], 1);
  upsertMessages(account, "dm:901", [toUpsert(row(46, "other"))], 1);
  expect(await read()).toHaveLength(4);
  const writer = new DatabaseSync(path.join(dir, "history.sqlite"));
  try {
    writer.exec("delete from messages where message_id='41'");
    writer.prepare("update messages set raw_json=? where message_id='42'").run(JSON.stringify({ ...row(42), type: 3 }));
    writer.prepare("update messages set raw_json=? where message_id='43'").run(JSON.stringify(row(43, "corrected")));
    writer.exec("update messages set summary_only=1 where message_id='44'");
  } finally { writer.close(); }
  saveBannerFilter(account, "901", { enabled: true, keys: ["known:join"] }, { enabled: false, keys: [] });
  expect(await read()).toMatchObject([{ id: "43", content: "corrected" }]);
  const body = { accountId: account, conversationKey: group, ids };
  expect((await windowRoute(request(body, "https://example.org"))).status).toBe(403);
  expect((await windowRoute(request({ ...body, accountId: "uid:202" }))).status).toBe(409);
  expect((await windowRoute(request({ ...body, ids: Array(241).fill("1") }))).status).toBe(400);
  expect((await windowRoute(request({ ...body, ids: ["invalid"] }))).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
});

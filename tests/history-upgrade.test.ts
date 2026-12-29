import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as contactsRoute } from "@/app/api/weibo/contacts/route";
import { GET as messagesRoute } from "@/app/api/weibo/messages/route";
import { POST as timelineWindow } from "@/app/api/weibo/timeline/route";
import { POST as localRevision } from "@/app/api/weibo/search/route";
import { GET as pollRoute } from "@/app/api/weibo/poll/route";
import { ImController } from "@/client/im/controller";
import { fetchMessages, fetchTimelineWindow } from "@/client/im/transport";
import { saveBannerFilter } from "@/server/im/banner-filter";
import { archiveGroupPage, cachedHistory, traceHistory } from "@/server/im/history";
import { readContacts, readLatestMessages, readMessages, searchMessages, settleBackfillsForTests } from "@/server/im/read-through";
import { getDatabase, mergeRange, resetStoreForTests, upsertMessages } from "@/server/store";
import { historyProgress, historyStatus } from "@/server/store/history-state";

const session = { accountId: "uid:201", ownUserId: "201", cookie: "synthetic-only" };
const account = session.accountId;
const key = "group:901";
const group = { id: "901", isGroup: true };
const row = (n: number) => ({ id: String(n), mid: String(n), time: n, content: "body-" + n });
const status = () => historyStatus(account, key);
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "weibo-history-upgrade-"));
  vi.stubEnv("WEIBO_IM_DB", path.join(dir, "legacy.sqlite"));
  vi.stubEnv("WEIBO_COOKIE", session.cookie);
  vi.stubEnv("WEIBO_ACCOUNT_ID", session.ownUserId);
  resetStoreForTests();
  vi.stubGlobal("fetch", async () => { throw new Error("offline"); });
});

afterEach(async () => {
  await settleBackfillsForTests();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetStoreForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

function seed(...ids: number[]) {
  upsertMessages(account, key, ids.map(n => ({
    messageId: String(n), ord: BigInt(n), rawJson: JSON.stringify(row(n)),
    bodyText: row(n).content, imageUrl: null, time: n, isRecalled: false,
  })), 1);
}

it("reprojects only requested local IDs after deletion invalidates coverage", async () => {
  seed(240, 241, 242, 243, 244);
  mergeRange(account, key, { minOrd: BigInt(240), maxOrd: BigInt(244), reachedStart: false });
  const db = getDatabase();
  db.prepare("update messages set raw_json=? where message_id='241'").run(JSON.stringify({ ...row(241), content: "corrected" }));
  db.exec("delete from messages where message_id='242'; update messages set raw_json='{' where message_id='243'");
  for (const [owner, conversation] of [[account, "group:902"], ["uid:202", key]]) {
    upsertMessages(owner, conversation, [{ messageId: "242", ord: BigInt(242), time: 242,
      rawJson: JSON.stringify(row(242)), bodyText: "other", imageUrl: null, isRecalled: false }], 1);
  }
  const upstream = vi.fn(async () => { throw new Error("unexpected upstream read"); });
  vi.stubGlobal("fetch", upstream);
  const request = (ids: string[], accountId = account, origin = "http://localhost") => timelineWindow(
    new NextRequest("http://localhost/api/weibo/timeline", { method: "POST", headers: { host: "localhost", origin },
      body: JSON.stringify({ accountId, conversationKey: key, ids }) }));
  const response = await request(["241", "242", "243"]);
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result).toMatchObject({ ok: true, accountId: account, conversationKey: key });
  expect(result.messages).toHaveLength(2);
  expect(result.messages).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "241", content: "corrected" }),
    expect.objectContaining({ id: "243", content: "body-243", summaryOnly: true }),
  ]));
  expect((await request(["242"], "uid:202")).status).toBe(409);
  expect((await request(["242"], account, "http://elsewhere.invalid")).status).toBe(403);
  expect((await request(Array(241).fill("241"))).status).toBe(400);
  expect((await request(["invalid"])).status).toBe(400);
  expect(status().intervals).toEqual([]);
  expect(upstream).not.toHaveBeenCalled();
});

it("rechecks a detached window against a write committed before delivery without searching", async () => {
  seed(241, 242, 243);
  const writer = new DatabaseSync(path.join(dir, "legacy.sqlite"));
  let reads = 0, checks = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const request = new NextRequest("http://localhost" + url, {
      method: "POST", headers: { host: "localhost", origin: "http://localhost" }, body: String(init.body),
    });
    if (url === "/api/weibo/search") {
      expect(JSON.parse(String(init.body))).toEqual({ accountId: account, conversationKey: key, revisionOnly: true });
      checks++;
      return localRevision(request);
    }
    expect(url).toBe("/api/weibo/timeline");
    const response = await timelineWindow(request);
    if (++reads === 1) {
      writer.prepare("update messages set raw_json=? where message_id='241'").run(JSON.stringify({ ...row(241), content: "corrected" }));
      writer.exec("delete from messages where message_id='242'");
    }
    return response;
  });
  try {
    const { messages } = await fetchTimelineWindow(account, key, ["241", "242", "243"], new AbortController().signal);
    expect([reads, checks]).toEqual([2, 2]);
    expect(messages).toHaveLength(2);
    expect(messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "241", content: "corrected" }), expect.objectContaining({ id: "243", content: "body-243" }),
    ]));
  } finally { writer.close(); }
});

it("rejects invalid local windows and preserves an account change during revision verification", async () => {
  const scope = { ok: true, accountId: account, conversationKey: key, revision: "v1" };
  const read = () => fetchTimelineWindow(account, key, ["241"], new AbortController().signal);
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...scope, messages: [row(241), row(241)] }))
    .mockResolvedValueOnce(Response.json({ ...scope, messages: [row(242)] }))
    .mockResolvedValueOnce(Response.json({ ...scope, conversationKey: "group:902", messages: [row(241)] }))
    .mockResolvedValueOnce(Response.json({ ...scope, messages: [row(241)] }))
    .mockResolvedValueOnce(Response.json({ error: { code: "ACCOUNT_MISMATCH", message: "changed" } }, { status: 409 }));
  vi.stubGlobal("fetch", fetch);
  for (const code of ["PROTOCOL_ERROR", "PROTOCOL_ERROR", "CONVERSATION_MISMATCH", "ACCOUNT_MISMATCH"]) {
    await expect(read()).rejects.toMatchObject({ code });
  }
  expect(fetch).toHaveBeenCalledTimes(5);
});

it("retains the desktop cursor when the group returns only the anchor above a known gap", async () => {
  seed(1, 5);
  for (const id of [1, 5]) {
    mergeRange(account, key, { minOrd: BigInt(id), maxOrd: BigInt(id), reachedStart: false });
  }
  let stalled = true;
  const cursors: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    if (input.startsWith("/api/")) return messagesRoute(new NextRequest("http://localhost" + input));
    const cursor = new URL(input).searchParams.get("max_mid")!;
    if (cursor === "0") return Response.json({ messages: [] });
    cursors.push(cursor);
    return Response.json({ messages: stalled ? [row(5)] : [row(5), row(4), row(3), row(2), row(1)] });
  });
  // An empty latest page started no walk and recorded no stalled old page.
  const poll = await readLatestMessages(session, { ...group, after: "1" });
  expect(poll.backfill?.gap).toEqual({ before: "5", head: "5", stalled: true });
  const older = () => fetchMessages({ ...group, expectedAccountId: account, maxMid: "5" });
  await expect(older()).rejects.toMatchObject({ code: "HISTORY_UNAVAILABLE" });
  expect(cursors).toEqual(["5"]);
  stalled = false;
  expect((await older()).messages.map(m => m.id)).toEqual(["1", "2", "3", "4"]);
  expect(cursors).toEqual(["5", "5"]);
});

it("keeps a leading contact snapshot separate from the latest history window until the body arrives", async () => {
  vi.useFakeTimers();
  let summary = 5;
  let head = 4;
  const history = [1, 2, 3, 4, 5].map(row);
  vi.stubGlobal("fetch", async (input: string) => {
    if (input.includes("contacts.json")) return Response.json({ contacts: [
      { user: { id: group.id, type: 2, name: "group" }, message: row(summary), unread_count: 1 },
    ] });
    const params = new URL(input).searchParams;
    const before = Number(params.get("max_mid"));
    return Response.json({ messages: history.slice(0, head).filter(m => !before || +m.id < before)
      .slice(-Number(params.get("count"))).reverse() });
  });
  try {
    for (summary of [5, 5, 4]) {
      await vi.advanceTimersByTimeAsync(4000);
      await readContacts(session);
      const poll = await readLatestMessages(session, { ...group, after: "1" });
      expect(poll.newMessages.map(m => m.id)).toEqual(["1", "2", "3", "4"]);
      expect(poll.backfill).toBeUndefined();
      expect(status()).toMatchObject({ head: "4", connected: false, gaps: [{ after: "4", before: "5" }] });
    }
    resetStoreForTests();
    const latest = await readMessages(session, { ...group, before: null, count: 2 });
    expect(latest.messages.map(m => m.id)).toEqual(["3", "4"]);
    const older = await readMessages(session, { ...group, before: latest.nextCursor, count: 2 });
    expect(older.messages.map(m => m.id)).toEqual(["1", "2"]);
    expect(cachedHistory(session, group, 0, 10).messages.at(-1)).toMatchObject({ id: "5", summaryOnly: true });
    head = 5;
    await vi.advanceTimersByTimeAsync(4000);
    const confirmed = await readLatestMessages(session, { ...group, after: "4" });
    expect(confirmed.newMessages.map(m => m.id)).toEqual(["1", "2", "3", "4", "5"]);
    expect(confirmed.newMessages.at(-1)?.summaryOnly).toBeFalsy();
    expect(status().connected).toBe(true);
  } finally { vi.useRealTimers(); }
});

function groupStream(mentionAt: number, notifyOnMentionOnly = false) {
  vi.useFakeTimers();
  vi.stubGlobal("document", { visibilityState: "visible" });
  const source: {
    head: number; preview: number; unread?: number | string; read?: number | string;
    delayContacts?: boolean; filterHead?: number; omit?: number; recall?: number; otherGroup?: boolean;
  } = { head: 1, preview: 1, unread: 0, read: 1 };
  const reads = vi.fn();
  const alerts: number[] = [];
  const history = [1, 2, 3, 4, 5, 6].map(n => ({ ...row(n), gid: group.id, sender_id: 202,
    ...(n === mentionAt ? { group_chat_xinfo: { at: 1 } } : {}) }));
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (input === "/api/weibo/timeline" || input === "/api/weibo/search") {
      const route = input === "/api/weibo/timeline" ? timelineWindow : localRevision;
      return route(new NextRequest("http://localhost" + input, {
        method: "POST", headers: { host: "localhost", origin: "http://localhost" }, body: String(init?.body),
      }));
    }
    if (input.startsWith("/api/weibo/contacts")) {
      if (source.delayContacts) await new Promise(resolve => setTimeout(resolve, 20));
      return contactsRoute();
    }
    if (input.startsWith("/api/weibo/messages")) return messagesRoute(new NextRequest("http://localhost" + input));
    if (input.startsWith("/api/weibo/poll")) return pollRoute(new NextRequest("http://localhost" + input));
    if (input === "/api/weibo/read") {
      reads();
      return Response.json({ ok: true, accountId: account, conversationKey: key });
    }
    if (input.includes("contacts.json")) return Response.json({ contacts: [
      { user: { id: group.id, type: 2, name: "group" }, message: history[source.preview - 1],
        unread_count: reads.mock.calls.length ? 0 : source.unread },
      ...(source.otherGroup ? [{ user: { id: "902", type: 2, name: "other" },
        message: { ...row(1), gid: "902", sender_id: 202 }, unread_count: 0 }] : []),
    ] });
    if (new URL(input).searchParams.get("id") === "902") return Response.json({ messages: [] });
    const head = new URL(input).searchParams.get("count") === "50" ? source.filterHead ?? source.head : source.head;
    return Response.json({ messages: history.slice(0, head).filter(m => Number(m.id) !== source.omit)
      .map(m => Number(m.id) === source.recall ? { ...m, type: 344, recall_status: 1, content: "撤回" } : m).reverse(), last_read_mid: source.read });
  });
  const controller = new ImController({
    settings: { soundEnabled: false, desktopNotification: false, doNotDisturb: false, notifyOnMentionOnly },
    onToast: toast => alerts.push(Number(toast.body.split("body-").at(-1))),
  });
  return { source, reads, alerts, controller, contact: () => controller.getSnapshot().contacts[0] };
}

it.each([
  { read: 4, recall: 2, expected: [] },
  { read: 4, recall: undefined, expected: [] },
  { read: undefined, recall: undefined, expected: [2] },
  { read: 1, recall: undefined, expected: [2] },
])("fills a group history hole against the current read boundary ($read, recall $recall)", async ({ read, recall, expected }) => {
  const { source, reads, alerts, controller, contact } = groupStream(2);
  try {
    Object.assign(source, { head: 4, preview: 4, omit: 2, read: 4 });
    controller.start();
    await vi.advanceTimersByTimeAsync(0);
    const ids = () => controller.getSnapshot().conversations[key].messages.map(m => m.id);
    expect(ids()).toEqual(["1", "3", "4"]);
    Object.assign(source, { omit: undefined, read, recall });
    await vi.advanceTimersByTimeAsync(4000);
    expect(ids()).toEqual(["1", "2", "3", "4"]);
    expect(contact().unread_count).toBe(expected.length);
    expect(alerts).toEqual(expected);
    if (!expected.length) {
      await controller.acknowledge();
      expect(reads).not.toHaveBeenCalled();
    }
    source.head = 5;
    await vi.advanceTimersByTimeAsync(4000);
    expect(alerts).toEqual([...expected, 5]);
    expect(contact().unread_count).toBe(expected.length + 1);
  } finally {
    controller.stop();
    vi.useRealTimers();
  }
});

it.each([
  { switchGroup: false, mention: 5 },
  { switchGroup: true, mention: 5 },
  { switchGroup: true, mention: 6 },
  { switchGroup: true, mention: 5, refreshed: 2 },
  { switchGroup: true, mention: 5, refreshed: 1 },
])("retires only the recalled group preview (switch $switchGroup, mention $mention, refresh $refreshed)",
  async ({ switchGroup, mention, refreshed }) => {
    const { source, reads, alerts, controller, contact } = groupStream(mention);
    try {
      source.otherGroup = true;
      controller.start();
      await vi.advanceTimersByTimeAsync(8000);
      Object.assign(source, { head: 4, preview: 5, unread: 1, read: 4 });
      await vi.advanceTimersByTimeAsync(12000);
      Object.assign(source, { preview: 6, unread: 2 });
      await vi.advanceTimersByTimeAsync(4000);
      expect(contact()).toMatchObject({ unread_count: 2, hasMention: true });
      if (switchGroup) {
        for (const target of ["group:902", key]) {
          const loading = controller.selectConversation(target);
          await vi.advanceTimersByTimeAsync(500);
          await loading;
          expect(controller.getSnapshot().selectedKey).toBe(target);
          expect(controller.getSnapshot().conversations[target].error).toBeNull();
          if (target !== key && refreshed) {
            source.unread = refreshed;
            await vi.advanceTimersByTimeAsync(3000); // Let the contact cache expire before refreshing.
            await controller.refreshContacts();
          }
        }
      }
      expect(contact()).toMatchObject({ unread_count: refreshed ?? 2, hasMention: refreshed !== 1 });
      Object.assign(source, { head: 5, recall: 5 });
      await vi.advanceTimersByTimeAsync(4000);
      expect(controller.getSnapshot().conversations[key].messages.at(-1)).toMatchObject({
        id: "5", kind: "recalled", hasRecallArchive: true, content: "body-5",
      });
      expect(contact()).toMatchObject({ unread_count: 1, hasMention: mention === 6 });
      await controller.acknowledge();
      expect(reads).not.toHaveBeenCalled();
      source.head = 6;
      await vi.advanceTimersByTimeAsync(8000);
      expect(contact()).toMatchObject({ unread_count: 1, hasMention: mention === 6 });
      expect(alerts).toEqual([5, 6]);
      await controller.acknowledge();
      expect(reads).toHaveBeenCalledOnce();
      expect(contact()).toMatchObject({ unread_count: 0, hasMention: false });
    } finally {
      controller.stop();
      vi.useRealTimers();
    }
  }
);

it.each([
  { boundary: 4, unread: 1, expected: [5] },
  { boundary: "3", unread: 2, expected: [4, 5] },
  { boundary: 1, unread: 4, expected: [2, 3, 4, 5] },
  { boundary: "5", unread: 0, expected: [] },
  { boundary: undefined, unread: 1, expected: [2, 3, 4, 5] },
  { boundary: 4, unread: 1, mentionOnly: 3, expected: [] },
  { boundary: 4, unread: 1, mentionOnly: 5, expected: [5] },
])("separates recovered group bodies from arrivals ($boundary, @$mentionOnly)", async ({
  boundary, unread, expected, mentionOnly,
}) => {
  const { source, reads, alerts, controller, contact } = groupStream(mentionOnly ?? 3, !!mentionOnly);
  try {
    controller.start();
    const view = () => controller.getSnapshot().conversations[key];
    await vi.advanceTimersByTimeAsync(8000);
    expect(view().messages.map(m => m.id)).toEqual(["1"]);
    Object.assign(source, { head: 4, preview: 5, unread, read: boundary }); // The 12s contacts refresh commits preview 5 before the active poll.
    await vi.advanceTimersByTimeAsync(4000);
    expect(alerts).toEqual(expected);
    await vi.advanceTimersByTimeAsync(4000);
    expect(view().messages.map(m => m.id)).toEqual(["1", "2", "3", "4"]);
    expect(searchMessages(session, { query: "body-", conversationKey: key, count: 10 })
      .map(hit => hit.message.id).filter(id => ["2", "3", "4"].includes(String(id))).sort()).toEqual(["2", "3", "4"]);
    expect(alerts).toEqual(expected);
    const count = boundary === undefined ? 4 : unread;
    expect(contact()).toMatchObject({ unread_count: count, hasMention: expected.includes(mentionOnly ?? 3) });
    await controller.acknowledge();
    expect(reads).toHaveBeenCalledTimes(0);
    source.head = 5;
    await vi.advanceTimersByTimeAsync(8000);
    expect(alerts).toEqual(expected);
    expect(contact().unread_count).toBe(count);
    await controller.acknowledge();
    await controller.acknowledge();
    expect(reads).toHaveBeenCalledTimes(unread ? 1 : 0);
    expect(contact().unread_count).toBe(0);
  } finally {
    controller.stop();
    vi.useRealTimers();
  }
});

it.each([undefined, "bad"])("does not use an unread fallback as an explicit group zero (%s)", async unread => {
  const { source, reads, alerts, controller } = groupStream(3);
  try {
    controller.start();
    await vi.advanceTimersByTimeAsync(8000);
    Object.assign(source, { head: 4, preview: 5, unread, read: 5 });
    await vi.advanceTimersByTimeAsync(8000);
    expect(alerts).toEqual([2, 3, 4]);
    await controller.acknowledge();
    expect(reads).not.toHaveBeenCalled();
  } finally {
    controller.stop();
    vi.useRealTimers();
  }
});

it.each([false, true])("retires the earlier mention after filter undo (switch %s)", async switchGroup => {
  const { source, reads, alerts, controller, contact } = groupStream(5);
  try {
    Object.assign(source, { head: 4, preview: 4, read: 4, otherGroup: true });
    controller.start();
    await vi.advanceTimersByTimeAsync(4000);
    Object.assign(source, { head: 5, preview: 5, unread: 1 });
    await vi.advanceTimersByTimeAsync(4000);
    Object.assign(source, { preview: 6, filterHead: 6, unread: 2 });
    const off = { enabled: false, keys: [] };
    const on = saveBannerFilter(account, group.id, { enabled: true, keys: ["known:receipt"] }, off);
    controller.bannerFilterSaved(account, group.id, on);
    await vi.advanceTimersByTimeAsync(500);
    expect(contact()).toMatchObject({ unread_count: 2, hasMention: true });
    controller.bannerFilterSaved(account, group.id, saveBannerFilter(account, group.id, off, on));
    await vi.advanceTimersByTimeAsync(500);
    if (switchGroup) {
      for (const target of ["group:902", key]) {
        const loading = controller.selectConversation(target);
        await vi.advanceTimersByTimeAsync(500);
        await loading;
      }
    }
    expect(contact()).toMatchObject({ unread_count: 2, hasMention: true });
    source.recall = 5;
    await vi.advanceTimersByTimeAsync(4000);
    expect(contact()).toMatchObject({ unread_count: 1, hasMention: false });
    await controller.acknowledge();
    expect(reads).not.toHaveBeenCalled();
    source.head = 6;
    await vi.advanceTimersByTimeAsync(8000);
    expect(contact()).toMatchObject({ unread_count: 1, hasMention: false });
    expect(alerts).toEqual([5, 6]);
    await controller.acknowledge();
    expect(reads).toHaveBeenCalledOnce();
  } finally {
    controller.stop();
    vi.useRealTimers();
  }
});

it.each(["read", "next", "missing", "retry", "older", "split", "stale"])("hands the badge to a verified filtered contact once (%s)", async mode => {
  const { source, reads, alerts, controller, contact } = groupStream(5);
  try {
    controller.start();
    await vi.advanceTimersByTimeAsync(8000);
    Object.assign(source, { head: 4, preview: 5, unread: 1, read: 4 });
    await vi.advanceTimersByTimeAsync(4000);
    if (mode !== "missing" && mode !== "split") source.head = 5;
    await vi.advanceTimersByTimeAsync(4000);
    // Filter inspection and the active page can cover different heads.
    if (mode === "split" || mode === "stale") Object.assign(source, { preview: 6, unread: 2 });
    if (mode === "older") Object.assign(source, { preview: 4, unread: 0 });
    source.filterHead = mode === "retry" ? 4 : source.preview;
    const filter = saveBannerFilter(account, group.id, { enabled: true, keys: ["known:receipt"] }, { enabled: false, keys: [] });
    const seen: string[] = [];
    const unsubscribe = controller.subscribe(() => {
      const badge = contact().unread_count + "/" + !!contact().hasMention;
      if (badge !== seen.at(-1)) seen.push(badge);
    });
    controller.bannerFilterSaved(account, group.id, filter);
    await vi.advanceTimersByTimeAsync(4000);
    if (mode === "split") source.head = 5;
    await vi.advanceTimersByTimeAsync(4000);
    if (mode === "missing" || mode === "split") {
      await controller.acknowledge();
      expect(reads).not.toHaveBeenCalled();
      source.head = source.preview;
    }
    source.filterHead = undefined;
    if (mode === "older") Object.assign(source, { preview: 5, unread: 1 });
    if (mode === "read") Object.assign(source, { unread: 0, read: 5 });
    if (mode === "next") Object.assign(source, { head: 6, preview: 6, unread: 2 });
    if (mode === "stale") {
      Object.assign(source, { preview: 4, unread: 0 });
      await vi.advanceTimersByTimeAsync(8000);
      await controller.acknowledge();
      expect(reads).not.toHaveBeenCalled();
      Object.assign(source, { head: 6, preview: 6, unread: 2 });
    }
    await vi.advanceTimersByTimeAsync(12000);
    unsubscribe();
    const expected = mode === "read" ? ["0/false"] : source.preview === 6 ? ["2/true"] : [];
    expect(seen).toEqual(["1/true", ...expected]);
    expect(contact()).toMatchObject({ unread_count: source.unread, hasMention: mode !== "read" });
    expect(alerts).toEqual(source.preview === 6 ? [5, 6] : [5]);
    await controller.acknowledge();
    expect(reads).toHaveBeenCalledTimes(mode === "read" ? 0 : 1);
  } finally {
    controller.stop();
    vi.useRealTimers();
  }
});

it.each(["body", "rollback", "together", "same"])("waits for the filtered head without counting a fallback (%s)", async mode => {
  const { source, reads, alerts, controller, contact } = groupStream(5);
  try {
    controller.start();
    await vi.advanceTimersByTimeAsync(8000);
    Object.assign(source, { head: mode === "together" ? 5 : 4, preview: 5, unread: 1, read: 4 });
    await vi.advanceTimersByTimeAsync(4000);
    source.head = 5;
    await vi.advanceTimersByTimeAsync(8000);
    // Only the save-triggered refresh can see 6. Both histories still stop at 5.
    if (mode !== "same") Object.assign(source, { preview: 6, unread: 2 });
    source.delayContacts = true;
    const filter = saveBannerFilter(account, group.id, { enabled: true, keys: ["known:receipt"] }, { enabled: false, keys: [] });
    controller.bannerFilterSaved(account, group.id, filter);
    if (mode === "same") {
      await controller.acknowledge();
      expect(reads).not.toHaveBeenCalled();
    }
    await vi.advanceTimersByTimeAsync(4000);
    expect(contact()).toMatchObject({ unread_count: 1, hasMention: true });
    expect(alerts).toEqual([5]);

    if (mode !== "same") {
      await controller.acknowledge();
      expect(reads).not.toHaveBeenCalled();
      if (mode === "rollback") {
        // An older snapshot cannot release 6. A verified return to the visible 5 can.
        Object.assign(source, { preview: 4, unread: 0 });
        await vi.advanceTimersByTimeAsync(12000);
        await controller.acknowledge();
        expect(reads).not.toHaveBeenCalled();
        Object.assign(source, { preview: 5, unread: 1 });
      } else source.head = 6;
      await vi.advanceTimersByTimeAsync(12000);
      expect(contact()).toMatchObject({ unread_count: source.unread, hasMention: true });
      expect(alerts).toEqual(mode === "rollback" ? [5] : [5, 6]);
    }
    await controller.acknowledge();
    await controller.acknowledge();
    expect(reads).toHaveBeenCalledOnce();
  } finally {
    controller.stop();
    vi.useRealTimers();
  }
});

it.each([5, 6])("keeps an unread body across a stale contact and recovery to %i", async restore => {
  const { source, reads, alerts, controller, contact } = groupStream(5);
  try {
    controller.start();
    await vi.advanceTimersByTimeAsync(8000);
    Object.assign(source, { head: 4, preview: 5, unread: 1, read: 4 });
    await vi.advanceTimersByTimeAsync(12000);
    Object.assign(source, { head: 5, preview: 6, unread: 2 });
    await vi.advanceTimersByTimeAsync(12000);
    expect(contact()).toMatchObject({ unread_count: 2, hasMention: true });
    const mentions: boolean[] = [];
    controller.subscribe(() => mentions.push(!!contact().hasMention));
    // Only 6 is still a summary. History keeps returning body 5, read through 4.
    Object.assign(source, { preview: 4, unread: 0 });
    await vi.advanceTimersByTimeAsync(4000);
    expect(contact()).toMatchObject({ unread_count: 1, hasMention: true, message: { id: "5" } });
    await vi.advanceTimersByTimeAsync(8000);
    Object.assign(source, { preview: restore, unread: restore - 4 });
    await vi.advanceTimersByTimeAsync(4000);
    source.head = restore;
    await vi.advanceTimersByTimeAsync(8000);
    expect(contact()).toMatchObject({ unread_count: restore - 4, hasMention: true });
    expect(mentions).not.toContain(false);
    expect(alerts).toEqual([5, 6]);
    expect(reads).not.toHaveBeenCalled();
  } finally {
    controller.stop();
    vi.useRealTimers();
  }
});

it.each(["lag", "partial", "advance", "advance-later", "history-first", "opening"])(
  "hands off consecutive unread group previews once (%s)", async mode => {
    const { source, reads, alerts, controller, contact } = groupStream(5);
    try {
      if (mode === "opening") Object.assign(source, { preview: 5, unread: 1 });
      controller.start();
      await vi.advanceTimersByTimeAsync(8000);
      Object.assign(source, { head: 4, preview: 5, unread: 1, read: 4 });
      await vi.advanceTimersByTimeAsync(12000);
      expect(contact()).toMatchObject({ unread_count: 1, hasMention: true });
      const samples = ["1/true"];
      controller.subscribe(() => {
        const next = contact().unread_count + "/" + !!contact().hasMention;
        if (next !== samples.at(-1)) samples.push(next);
      });
      const advanced = mode === "advance" || mode === "advance-later" || mode === "history-first";
      Object.assign(source, { head: advanced || mode === "partial" ? 5 : 4, preview: 6,
        unread: mode === "advance" ? 1 : 2, read: mode === "advance" ? 5 : 4 });
      source.delayContacts = mode === "history-first";
      await vi.advanceTimersByTimeAsync(source.delayContacts ? 4025 : 4000);
      if (mode === "advance-later" || mode === "history-first") Object.assign(source, { unread: 1, read: 5 });
      await vi.advanceTimersByTimeAsync(4000);
      const expected = { unread_count: advanced ? 1 : 2, hasMention: !advanced };
      const notifications = mode === "opening" ? [6] : [5, 6];
      expect(contact()).toMatchObject(expected);
      expect(alerts).toEqual(notifications);
      await controller.acknowledge();
      expect(reads).not.toHaveBeenCalled();
      source.head = 6;
      await vi.advanceTimersByTimeAsync(8000);
      expect(contact()).toMatchObject(expected);
      const changes = mode === "advance-later" ? ["2/true", "1/false"] : advanced ? ["1/false"] : ["2/true"];
      expect(samples).toEqual(["1/true", ...changes]);
      expect(alerts).toEqual(notifications);
      await controller.acknowledge();
      await controller.acknowledge();
      expect(reads).toHaveBeenCalledTimes(1);
      expect(contact()).toMatchObject({ unread_count: 0, hasMention: false });
    } finally {
      controller.stop();
      vi.useRealTimers();
    }
  }
);

it.each([
  [',"last_read_mid":9007199254740993,"result":0', undefined],
  ["", undefined], [',"last_read_mid":4.0', undefined], [',"last_read_mid":4e0', undefined],
  [',"last_read_mid":"04"', undefined], [',"last_read_mid":2,"last_read_mid":4', undefined],
  [',"last_read_mid":9007199254740993', "9007199254740993"],
] as const)("only carries exact group read tokens on fresh polls (%s)", async (field, expected) => {
  const id = "9007199254740993";
  const messages = [{ ...row(4), id, mid: id, gid: group.id }];
  vi.stubGlobal("fetch", async () => new Response(`{"messages":${JSON.stringify(messages)}${field}}`));
  const poll = () => readLatestMessages(session, group);
  const fresh = await poll();
  expect(fresh.newMessages.map(m => m.id)).toEqual([id]);
  expect(fresh.readMid).toBe(expected);
  expect((await poll()).readMid).toBeUndefined();
});

function openBurst(total: number, reply: (cursor: string, count: number, rows: ReturnType<typeof row>[]) => Response) {
  vi.useFakeTimers();
  const history = Array.from({ length: total }, (_, index) => row(index + 1));
  Object.assign(history[2], { group_chat_xinfo: { at: 1 } });
  const onToast = vi.fn();
  const desktopCursors: string[] = [];
  const controller = new ImController({ onToast, settings: {
    soundEnabled: false, desktopNotification: false, doNotDisturb: false, notifyOnMentionOnly: false,
  } });
  vi.stubGlobal("fetch", async (input: string) => {
    if (input.startsWith("/api/weibo/contacts")) return Response.json({
      ok: true, accountId: account, upstream: { status: "ok", fetchedAt: 1 },
      contacts: [{ user: { id: group.id, type: 2, name: "group" }, message: row(1), unread_count: 0 }],
    });
    if (input.startsWith("/api/weibo/messages")) {
      const request = new NextRequest("http://localhost" + input);
      desktopCursors.push(request.nextUrl.searchParams.get("maxMid")!);
      return messagesRoute(request);
    }
    if (input.startsWith("/api/weibo/poll")) return pollRoute(new NextRequest("http://localhost" + input));
    const params = new URL(input).searchParams;
    const cursor = params.get("max_mid")!;
    return reply(cursor, Number(params.get("count")), history);
  });
  return { controller, onToast, history, desktopCursors };
}

it.each(["background", "empty", "duplicate"])("distinguishes automatic and manual retries after a gap 502 (%s)", async scenario => {
  const cursors: string[] = [];
  let recovered = false;
  const { controller, onToast, history, desktopCursors } = openBurst(46, (cursor, count, rows) => {
    cursors.push(cursor);
    if (cursor === "0") return Response.json({ messages: cursors.length === 1 ? [row(1)] : rows.slice(-count).reverse() });
    if (cursor === "27") return Response.json({ messages: rows.slice(7, 26).reverse() });
    if (cursors.length === 4 && scenario !== "background")
      return Response.json({ messages: scenario === "empty" ? [] : [row(8)] });
    return recovered ? Response.json({ messages: rows.slice(0, 7).reverse() }) : new Response("", { status: 502 });
  });
  const view = () => controller.getSnapshot().conversations[key];
  const stalled = () => historyProgress(account, key)?.stalled_at;
  try {
    controller.start();
    const automatic = scenario === "background";
    await vi.advanceTimersByTimeAsync(4500);
    expect(cursors).toEqual(["0", "0", "27", "8"]);
    expect(stalled()).toBe(automatic ? null : "8");
    await vi.advanceTimersByTimeAsync(4000);
    expect(cursors).toEqual(automatic ? ["0", "0", "27", "8", "0", "8"] : ["0", "0", "27", "8", "0"]);
    expect(stalled()).toBe(automatic ? null : "8");
    expect(view().messages.map(m => m.id)).toEqual(["1", ...history.slice(7).map(m => m.id)]);
    expect(view().nextCursor).toBe("1");
    expect(onToast).toHaveBeenCalledTimes(20);
    if (!automatic) {
      expect(view().pollGap).toEqual({ before: "8", head: "46", stalled: true });
      await controller.retryPollGap();
      expect(stalled()).toBe("8");
      expect(view().pollGap?.stalled).toBe(true);
    }
    expect(cursors).toEqual(["0", "0", "27", "8", "0", "8"]);
    expect(desktopCursors).toEqual(automatic ? ["0"] : ["0", "8"]);
    expect(status().connected).toBe(false);
    recovered = true;
    await vi.advanceTimersByTimeAsync(4000);
    if (!automatic) {
      expect(cursors).toEqual(["0", "0", "27", "8", "0", "8", "0"]);
      expect(view().pollGap?.before).toBe("8");
      await Promise.all([controller.retryPollGap(), controller.retryPollGap()]);
    }
    expect(cursors).toEqual(["0", "0", "27", "8", "0", "8", "0", "8"]);
    expect(desktopCursors).toEqual(automatic ? ["0"] : ["0", "8", "8"]);
    expect(stalled()).toBeNull();
    expect(status().connected).toBe(true);
    await vi.advanceTimersByTimeAsync(automatic ? 4000 : 8000);
    const joined = ["0", "0", "27", "8", "0", "8", "0", "8", "0"];
    expect(cursors).toEqual(automatic ? joined : [...joined, "0"]);
    expect(view().pollGap).toBeUndefined();
    expect(view().pollAfter).toBe("46");
    expect(view().nextCursor).toBe("1");
    expect(view().messages.map(m => m.id)).toEqual(history.map(m => m.id));
    expect(view().messages[2].group_chat_xinfo?.at).toBe(1);
    expect(controller.getSnapshot().contacts[0]).toMatchObject({ unread_count: 20, hasMention: false });
    expect(onToast.mock.calls.map(([toast]) => toast.body.split("body-").at(-1))).toEqual(history.slice(26).map(m => m.id));
  } finally {
    controller.stop();
    vi.useRealTimers();
  }
});

it.each([26, 46, 367])("brings a burst of %i rows back into the open conversation without replaying alerts", async total => {
  const cursors: string[] = [];
  const missingAnchor = total === 46;
  let offline = false;
  const { controller, onToast, history } = openBurst(total, (cursor, count, rows) => {
    cursors.push(cursor);
    if (offline) throw new Error("offline");
    const visible = cursors.length === 1 ? [row(1)] : missingAnchor && cursors.length <= 5 ? rows.slice(1) : rows;
    return Response.json({ messages: visible.filter(m => cursor === "0" || +m.id < +cursor)
      .slice(-count).reverse() });
  });
  try {
    controller.start();
    const view = () => controller.getSnapshot().conversations[key];
    await vi.advanceTimersByTimeAsync(0);
    expect(view().messages.map(m => m.id)).toEqual(["1"]);
    await vi.advanceTimersByTimeAsync(4500);
    const alerts = onToast.mock.calls.length;
    expect(alerts).toBe(20);
    await vi.advanceTimersByTimeAsync(total === 26 ? 4000 : 16000);
    if (total === 26) expect(cursors).toEqual(["0", "0", "7", "0"]);
    expect(cachedHistory(session, group, 0, 400).messages).toHaveLength(total);
    expect(view().messages.map(m => m.id)).toEqual(history.map(m => m.id));
    expect(view().messages[2].group_chat_xinfo?.at).toBe(1);
    expect(controller.getSnapshot().contacts[0]).toMatchObject({ unread_count: 20, hasMention: false });
    expect(view().nextCursor).toBe("1");
    if (missingAnchor) {
      expect(cursors).toEqual(["0", "0", "27", "7", "2", "0", "0", "0", "0"]);
      expect(status().status).toBe("incomplete");
      expect(view().pollGap).toEqual({ before: "2", head: "46", stalled: true });
      offline = true;
      await vi.advanceTimersByTimeAsync(4000);
      expect(view().pollGap?.stalled).toBe(true);
      await controller.retryPollGap();
      expect(view().pollGap?.stalled).toBe(true);
      offline = false;
      await vi.advanceTimersByTimeAsync(200);
      await Promise.all([controller.retryPollGap(), controller.retryPollGap()]);
      expect(status().connected).toBe(true);
      await vi.advanceTimersByTimeAsync(4000);
      expect(cursors.slice(9)).toEqual(["0", "2", "2", "0"]);
      expect(view().messages.map(m => m.id)).toEqual(history.map(m => m.id));
    }
    expect(view().pollGap).toBeUndefined();
    expect(view().pollAfter).toBe(String(total));
    expect(onToast).toHaveBeenCalledTimes(alerts);
  } finally {
    controller.stop();
    vi.useRealTimers();
  }
});

it("upgrades the v16 cache once, serves malformed rows via desktop transport and repairs only received records", async () => {
  seed(1, 2, 3);
  mergeRange(account, key, { minOrd: BigInt(1), maxOrd: BigInt(3), reachedStart: true });
  getDatabase().exec(`
    update messages set raw_json='{', is_recalled=1, original_json='[', quote_source_id='8' where message_id='1';
    update messages set raw_json='null', preserved_text=null where message_id='2';
    update messages set raw_json='{"id":"3","content":{}}' where message_id='3';
    drop trigger invalidate_history_delete;
    drop table message_ranges_v16;
    drop table history_progress;
    drop table archive_progress;
    drop index messages_by_date;
    update schema_version set version=16;
  `);
  let online = false;
  const cursors: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    if (input.startsWith("/api/weibo/messages?"))
      return messagesRoute(new NextRequest("http://localhost" + input));
    const cursor = new URL(input).searchParams.get("max_mid")!;
    cursors.push(cursor);
    if (!online || cursor !== "0") throw new Error("offline");
    return Response.json({ messages: [row(3), row(2)] });
  });
  const desktopRead = () => fetchMessages({ ...group, expectedAccountId: account });
  for (let attempt = 0; attempt < 2; attempt++) {
    resetStoreForTests();
    const result = await desktopRead();
    expect(result.upstream.status).toBe("unreachable");
    expect(result.messages).toMatchObject([
      { id: "1", content: "body-1", isRecalled: true, quote: { id: "8" } },
      { id: "2", content: "消息暂不可用", summaryOnly: true },
      { id: "3", content: "body-3" },
    ]);
    expect(status()).toMatchObject({ status: "unknown", intervals: [], head: null, earliest: false });
    expect(getDatabase().prepare("select count(*) n from message_ranges_v16").get()?.n).toBe(1);
  }
  online = true;
  expect((await desktopRead()).messages.map(m => m.content)).toEqual(["body-2", "body-3"]);
  await settleBackfillsForTests();
  expect(cursors).toEqual(["0", "0", "0", "2"]);
  expect(status()).toMatchObject({ status: "incomplete", head: "3", connected: false });
  resetStoreForTests();
  online = false;
  expect((await desktopRead()).messages).toHaveLength(3);
  expect(searchMessages(session, { query: "body-1", conversationKey: key, count: 5 })[0].message.isRecalled).toBe(true);
  expect(getDatabase().prepare("select raw_json,original_json from messages where message_id='1'").get())
    .toMatchObject({ raw_json: "{", original_json: "[" });
});

it("requires verified terminal evidence plus a single chain to the latest head, then invalidates on gaps or deletion", async () => {
  let history = [row(3), row(2), row(1)];
  vi.stubGlobal("fetch", async () => Response.json({ messages: history }));
  await traceHistory(session, group, 2);
  resetStoreForTests();
  expect(status()).toMatchObject({ status: "unknown", connected: true, earliest: false, head: "3",
    date: { start: 2, cursor: "1", stop: "crossed" } });
  // Synthetic terminal evidence; WebIM currently never supplies it.
  mergeRange(account, key, { minOrd: BigInt(1), maxOrd: BigInt(3), reachedStart: true });
  resetStoreForTests();
  expect(status().status).toBe("complete");
  expect(historyStatus(account, "dm:901").status).toBe("unknown");
  expect(historyStatus("uid:202", key).status).toBe("unknown");
  seed(6);
  mergeRange(account, key, { minOrd: BigInt(6), maxOrd: BigInt(6), reachedStart: false });
  expect(status()).toMatchObject({ status: "incomplete", earliest: true, head: "3",
    gaps: [{ after: "3", before: "6" }] });
  history = [row(6), row(5), row(4), row(3)];
  await traceHistory(session, group, 5);
  resetStoreForTests();
  expect(status()).toMatchObject({ status: "complete", head: "6", connected: true });
  getDatabase().exec("delete from messages where message_id='4'");
  expect(status()).toMatchObject({ status: "unknown", head: null, earliest: false, date: null });
  expect(cachedHistory(session, group, 0, 10).messages).toHaveLength(5);
});

it("persists a stalled gap and blocks background retries until an explicit retry makes progress", async () => {
  seed(1);
  const cursors: string[] = [];
  let repaired = false;
  vi.stubGlobal("fetch", async (url: string) => {
    const cursor = new URL(url).searchParams.get("max_mid")!;
    cursors.push(cursor);
    return Response.json({ messages: cursor === "0" ? [row(5), row(4)] :
      repaired ? [row(4), row(3), row(2), row(1)] : [row(4)] });
  });
  for (let pass = 0; pass < 2; pass++) {
    await readMessages(session, { ...group, before: null, count: 20 });
    await settleBackfillsForTests();
    resetStoreForTests();
    expect(status().status).toBe("incomplete");
  }
  expect(cursors).toEqual(["0", "4", "0"]);
  repaired = true;
  await readMessages(session, { ...group, before: "4", count: 20 });
  expect(status()).toMatchObject({ connected: true, earliest: false, status: "unknown" });
});

it("does not repeatedly probe a stalled archive head or treat an empty response as an endpoint", async () => {
  const upstream = vi.fn(async () => Response.json({ messages: [] }));
  vi.stubGlobal("fetch", upstream);
  for (let pass = 0; pass < 2; pass++) {
    expect(await archiveGroupPage(session, group.id, BigInt(9), true)).toBe(false);
    resetStoreForTests();
  }
  expect(upstream).toHaveBeenCalledTimes(1);
  await traceHistory(session, group, 1);
  resetStoreForTests();
  expect(status()).toMatchObject({ status: "unknown", head: null, earliest: false, date: { stop: "stalled" } });
});

it("keeps an interrupted date cursor despite a new head and rolls back progress with its page", async () => {
  const cursors: string[] = [];
  let fail = true;
  vi.stubGlobal("fetch", async (input: string) => {
    const cursor = new URL(input).searchParams.get("max_mid")!;
    cursors.push(cursor);
    if (cursor === "0") return Response.json({ messages: [row(8), row(7)] });
    if (fail) throw new Error("offline");
    return Response.json({ messages: [row(7), row(6), row(5)] });
  });
  await expect(traceHistory(session, group, 6)).rejects.toThrow("offline");
  resetStoreForTests();
  expect(status().date).toEqual({ start: 6, cursor: "7", stop: "budget" });
  seed(100);
  fail = false;
  getDatabase().exec(`create trigger reject_date before update of cursor on history_progress
    begin select raise(abort,'interrupted'); end`);
  await expect(traceHistory(session, group, 6)).rejects.toThrow("interrupted");
  expect(status().date?.cursor).toBe("7");
  expect(cachedHistory(session, group, 0, 7).messages).toHaveLength(0);
  getDatabase().exec("drop trigger reject_date");
  resetStoreForTests();
  expect(await traceHistory(session, group, 6)).toMatchObject({ stop: "crossed", cursor: "5" });
  expect(cursors).toEqual(["0", "7", "7", "7"]);
  expect(status()).toMatchObject({ status: "incomplete", head: "8", date: { stop: "crossed" } });
});

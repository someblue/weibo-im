import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/weibo/recall/route";
import { groupReplyDivider } from "@/domain/im/message-quote";
import { canRecall, editableOriginal } from "@/domain/im/recall";
import { toUpsert, visibleMessage } from "@/server/im/history";
import { resetStoreForTests, upsertMessages } from "@/server/store";
import { storedMessage } from "@/server/store/messages";

const mid = "9007199254740993";
const account = "uid:9001";
const original = { id: mid, sender_id: "9001", text: "三点见", time: 100 };
const notice = "你撤回了一条消息";

function request(key: string, action = "recall", extra = {}) {
  return POST(new NextRequest("http://localhost/api/weibo/recall", {
    method: "POST", headers: { host: "localhost", origin: "http://localhost" },
    body: JSON.stringify({ accountId: account, conversationKey: key, messageId: mid, action, ...extra }),
  }));
}

function save(key: string, fields = {}, summary = false) {
  upsertMessages(account, key, [toUpsert({ ...original, ...fields })], 100, summary);
}

beforeEach(() => {
  resetStoreForTests();
  vi.stubEnv("WEIBO_COOKIE", "synthetic");
  vi.stubEnv("WEIBO_ACCOUNT_ID", "9001");
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

for (const key of ["group:101", "dm:303"]) {
  const group = key.startsWith("group:");
  it(`${key} checks exact receipt and archives the latest original once`, async () => {
    save(key);
    save(key, { text: "四点见" });
    const info = `{"id":${mid},"recall_text":"${notice}"${group ? ',"gid":101' : ''}}`;
    vi.mocked(fetch).mockResolvedValueOnce(new Response(group ? `{"result":true,"info":${info}}` : info));
    const response = await (await request(key)).json();
    expect(response).toMatchObject({ state: "confirmed", message: { id: mid, isSelf: true, kind: "recalled",
      hasRecallArchive: true, content: "四点见", recallNotice: notice } });
    expect(editableOriginal(response.message)).toBe("四点见");
    expect(canRecall(response.message)).toBeFalsy();
    save(key);
    expect(visibleMessage(storedMessage(account, key, mid)!, "9001")).toMatchObject({ content: "四点见", kind: "recalled" });
    await request(key);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://api.weibo.com/webim/" + (group ? "groupchat" : "2/direct_messages") + "/recall.json");
    expect(init?.method).toBe("POST");
    expect(Object.fromEntries(init?.body as URLSearchParams)).toEqual({
      source: "209678993", ...(group ? { gid: "101", mid } : { id: mid }),
    });
  });

  it(`${key} recalls only the reply and restores its complete body without the quoted text`, async () => {
    const source = { id: "44", sender_id: "303", text: "几点见？", time: 99 };
    const reply = "三点见 [微笑]\n老地方！";
    upsertMessages(account, key, [toUpsert(source)], 100);
    const before = storedMessage(account, key, source.id);
    expect(before?.isRecalled).toBe(false);
    save(key, group
      ? { gid: "101", content: "「" + source.text + groupReplyDivider + reply, group_chat_xinfo: { source_mid: source.id } }
      : { recipient_id: "303", text: reply, source_msg: source, source_msg_id: source.id });
    const info = { id: mid, recall_text: notice };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(group ? { result: true, info: { ...info, gid: "101" } } : info));
    const response = await (await request(key)).json();
    expect(response).toMatchObject({ state: "confirmed", message: { id: mid, kind: "recalled",
      hasRecallArchive: true, content: reply, quote: { id: source.id, text: source.text } } });
    expect(editableOriginal(response.message)).toBe(reply);
    expect(canRecall(response.message)).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(vi.mocked(fetch).mock.calls[0][1]?.body as URLSearchParams)).toEqual({
      source: "209678993", ...(group ? { gid: "101", mid } : { id: mid }),
    });
    expect(storedMessage(account, key, source.id)).toEqual(before);
  });

  it(`${key} rejects wrong account, target, sender, summary, attachment and notices before POST`, async () => {
    save(key, {}, true);
    expect((await request(key)).status).toBe(400);
    save(key);
    expect((await request(key, "recall", { accountId: "uid:8" })).status).toBe(409);
    expect((await request(key, "recall", { messageId: Number(mid) })).status).toBe(400);
    for (const fields of [{ sender_id: "2" }, { from_uid: "2" }, { gid: "999" }, { media_type: 5 },
      { type: 322 }, { sub_type: 101 }, { source_msg_id: "44", sender_id: "2" }]) {
      save(key, fields);
      expect((await request(key)).status).toBe(400);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it(`${key} network ambiguity and mismatched receipts only allow exact history to confirm`, async () => {
    save(key);
    const history = (messages: unknown[]) => Response.json(group ? { messages } : { direct_messages: messages });
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(history([]))
      .mockResolvedValueOnce(Response.json(group ? { result: true, info: { id: mid, gid: "102", recall_text: notice } }
        : { id: "9007199254740992", recall_text: notice })).mockResolvedValueOnce(history([original]))
      .mockResolvedValueOnce(history([{ ...original, recall_status: 0, ...(group
        ? { type: 344, sub_type: 101, content: notice } : { dm_type: 9, text: notice }) }]));
    for (let i = 0; i < 2; i++) {
      expect(await (await request(key)).json()).toMatchObject({ state: "pending" });
      expect(storedMessage(account, key, mid)?.isRecalled).toBe(false);
    }
    expect(await (await request(key, "refresh")).json()).toMatchObject({ state: "confirmed",
      message: { isSelf: true, content: original.text, hasRecallArchive: true } });
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET", "POST", "GET", "GET"]);
  });
}

it.each([
  [{ error: "只能撤销三分钟之内的消息" }, { state: "expired" }],
  [{ result: false, msg: "recall msg not allowed, over 3 mins!" }, { state: "expired" }],
  [{ result: false, msg: "没有权限" }, { state: "rejected", reason: "没有权限" }],
  [{ error_code: 99, error: "SUB=private" }, { state: "rejected" }],
])("keeps explicit refusal separate from transport loss", async (receipt, expected) => {
  save("dm:303");
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(receipt));
  const result = await (await request("dm:303")).json();
  expect(result).toMatchObject(expected);
  expect(JSON.stringify(result)).not.toContain("private");
  expect(storedMessage(account, "dm:303", mid)?.isRecalled).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("never offers local placeholders, foreign messages or unarchived notices", () => {
  const own = { id: mid, text: "test", isSelf: true };
  for (const fields of [{ id: "pending-1" }, { id: "" }, { summaryOnly: true }, { isSelf: false },
    { imageUrl: "image" }, { isRecalled: true }]) {
    expect(canRecall({ ...own, ...fields })).toBeFalsy();
    expect(canRecall({ ...own, ...fields, quote: { sender: "A", text: "test" } })).toBeFalsy();
  }
  expect(editableOriginal({ ...own, kind: "recalled", hasRecallArchive: false })).toBeUndefined();
});

it.each(["", "fixture-password"])("keeps a confirmed recall redacted in favorites through ZIP restore (%s)", async password => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { favoriteList, setFavorite } = await import("@/server/backup/favorites");
  const { exportArchive, openStaging, validateArchive } = await import("@/server/backup/archive");
  const { mergeArchive } = await import("@/server/backup/merge");
  const root = mkdtempSync(join(tmpdir(), "recall-favorites-"));
  const zip = join(root, "favorites.zip");
  const stage = openStaging(":memory:");
  const op = { signal: new AbortController().signal, check() {}, progress() {} };
  const session = { accountId: account, ownUserId: "9001", cookie: "synthetic" };
  const expectHidden = () => {
    const list = favoriteList(account);
    expect(list).toHaveLength(2);
    for (const row of list) {
      expect(row).toMatchObject({ id: mid, sender: "9001", sent: 100, unavailable: "recalled" });
      expect(row).not.toHaveProperty("text");
      expect(row).not.toHaveProperty("preview");
    }
    expect(JSON.stringify(list)).not.toContain(original.text);
  };
  try {
    vi.stubEnv("WEIBO_IM_DB", join(root, "source.sqlite"));
    resetStoreForTests();
    for (const key of ["group:101", "dm:303"]) {
      save(key);
      setFavorite(account, key, mid, true);
      expect(favoriteList(account).find(item => item.key === key)).toMatchObject({ text: original.text });
      const info = { id: mid, recall_text: notice };
      vi.mocked(fetch).mockResolvedValueOnce(Response.json(key === "dm:303" ? info :
        { result: true, info: { ...info, gid: "101" } }));
      expect(await (await request(key)).json()).toMatchObject({ state: "confirmed" });
    }
    expectHidden();
    await exportArchive(zip, session, password, false, op);
    vi.stubEnv("WEIBO_IM_DB", join(root, "destination.sqlite"));
    resetStoreForTests();
    const manifest = await validateArchive(zip, stage, account, password, op);
    expect(mergeArchive(stage, manifest, false, op)).toMatchObject({ added: 2, skippedFavorites: 0 });
    expect(favoriteList(account)).toEqual([]);
    mergeArchive(stage, manifest, true, op);
    expectHidden();
    expect(visibleMessage(storedMessage(account, "dm:303", mid)!, "9001")).toMatchObject({ kind: "recalled", content: original.text });
  } finally {
    stage.close();
    vi.stubEnv("WEIBO_IM_DB", ":memory:");
    resetStoreForTests();
    rmSync(root, { recursive: true, force: true });
  }
});

import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/weibo/recall/route";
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

  it(`${key} rejects wrong account, target, sender, summary, quote, attachment and notices before POST`, async () => {
    save(key, {}, true);
    expect((await request(key)).status).toBe(400);
    save(key);
    expect((await request(key, "recall", { accountId: "uid:8" })).status).toBe(409);
    expect((await request(key, "recall", { messageId: Number(mid) })).status).toBe(400);
    for (const fields of [{ sender_id: "2" }, { from_uid: "2" }, { gid: "999" }, { media_type: 5 },
      { type: 322 }, { sub_type: 101 }, { source_msg_id: "44" }]) {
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
    { imageUrl: "image" }, { quote: { sender: "A", text: "test" } }, { isRecalled: true }]) {
    expect(canRecall({ ...own, ...fields })).toBeFalsy();
  }
  expect(editableOriginal({ ...own, kind: "recalled", hasRecallArchive: false })).toBeUndefined();
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/desktop/support/route";
import { groupReplyDivider } from "@/domain/im/message-quote";
import { LOG_NAME, VERSION_QUESTION, type Inquiry } from "@/domain/im/support";
import { toUpsert } from "@/server/im/history";
import { pairDigest, supportQuestion } from "@/server/im/support-question";
import { supportReply, type SupportRequest } from "@/server/im/support-reply";
import { currentSchemaVersion, getDatabase, resetStoreForTests, upsertMessages } from "@/server/store";
import { getSessionSelection, insertAgentSession } from "@/server/store/agent-sessions";
import { storeGlobals } from "@/server/store/globals";
import { claim, status } from "@/server/store/support-replies";
import { uploadAttachment } from "@/server/weibo/upload";
import type { RawWeiboMsg } from "@/server/weibo/normalize";

vi.mock("@/server/weibo/upload", { spy: true });
const pairs = new Set([pairDigest("100", "911"), pairDigest("9007199254740993", "912")]);
const target: Inquiry = { accountId: "uid:11", conversationKey: "group:100", askMid: "22", session: "" };
const content = "@小明 收到。\n" + VERSION_QUESTION + "。谢谢！";
const raw = { group_chat_xinfo: { at: 1 }, mid: "22", gid: "100", from_uid: "911", content, time: 100 };
const matches = (patch: Partial<RawWeiboMsg>, q = target) =>
  supportQuestion({ ...raw, ...patch }, q, "11", "小明", pairs);

describe("support question", () => {
  it("checks both exact pairs without rounding and only matches current text", () => {
    expect(matches({})).toBe(true);
    const group = "9007199254740993";
    expect(matches({ gid: group, from_uid: "912" }, { ...target, conversationKey: "group:" + group as Inquiry["conversationKey"] })).toBe(true);
    expect(matches({ from_uid: "912" })).toBe(false);
    expect(matches({ sender_id: "912" })).toBe(false);
    expect(matches({ from_uid: 9007199254740992 })).toBe(false);
    expect(matches({ gid: "101" })).toBe(false);
    expect(matches({ content: "「@客服：旧文" + groupReplyDivider + content, source_msg: { text: "旧文" } })).toBe(true);
    expect(matches({ content: "「" + content + groupReplyDivider + "知道了", source_msg: { content } })).toBe(false);
    expect(matches({ content: "「@小明" + groupReplyDivider + VERSION_QUESTION })).toBe(false);
    expect(matches({ content: "@小明 请回复", source_msg: { content } })).toBe(false);
    for (const name of ["小明同学", "所有人", "其他人"]) {
      expect(matches({ content: content.replace("小明", name), group_chat_xinfo: { at: 1 } })).toBe(false);
    }
    expect(matches({ group_chat_xinfo: { at: 0 } })).toBe(false);
    expect(matches({ group_chat_xinfo: undefined })).toBe(false);
    expect(matches({ type: 344 })).toBe(false);
    expect(matches({ sub_type: 101, type: 344, content: "某人撤回了一条消息" })).toBe(false);
  });
});

let root: string;
let request: SupportRequest;
const upstream = vi.fn<typeof fetch>();
const submit = (action: SupportRequest["action"], attempt = 0) =>
  supportReply({ ...request, action, attempt, text: ["both", "log"].includes(action) ? "one\ntwo\n" : null }, pairs);
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "support-test-"));
  vi.stubEnv("WEIBO_IM_DB", join(root, "db"));
  vi.stubEnv("WEIBO_COOKIE", "fake");
  vi.stubEnv("WEIBO_ACCOUNT_ID", "11");
  resetStoreForTests();
  vi.stubGlobal("fetch", upstream);
  upstream.mockReset().mockImplementation(async (url) => String(url).includes("/profile/info")
    ? Response.json({ ok: 1, data: { user: { id: "11", screen_name: "小明" } } })
    : Response.json({ mid: String(1000 + upstream.mock.calls.length), gid: "100" }));
  vi.mocked(uploadAttachment).mockReset().mockResolvedValue("fid");
  upsertMessages(target.accountId, target.conversationKey, [toUpsert(raw)], 100);
  request = { target, action: "inspect", attempt: 0, text: null };
  const state = await submit("inspect");
  request = { ...request, target: { ...target, session: state!.session } };
  upstream.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetStoreForTests();
  rmSync(root, { recursive: true, force: true });
});

it("migrates v20, persists a pending claim as unknown and never replays it", async () => {
  const selection = { launchId: "launch", model: "model-choice", effort: "high" };
  insertAgentSession({
    id: "prior", agentId: "claude", acpSessionId: "thread", title: null, cwd: "/tmp",
    model: null, effort: null, conversationKey: null, promptCount: 0, createdAt: 10, updatedAt: 10,
  }, selection);
  getDatabase().exec("drop trigger support_deleted; drop table support_replies; alter table messages drop column from_history; update schema_version set version=20");
  resetStoreForTests();
  expect(currentSchemaVersion()).toBe(23);
  expect(getSessionSelection("prior")).toEqual(selection);
  expect(await submit("inspect")).toBeNull();
  upsertMessages(target.accountId, target.conversationKey, [toUpsert(raw)], 100);
  claim(target, "version", 0);
  resetStoreForTests();
  expect(await submit("inspect")).toMatchObject({ version: "unknown", busy: false });
  expect(await submit("confirm", 1)).toMatchObject({ version: "manual" });
  expect(upstream).not.toHaveBeenCalled();
  expect(status({ ...target, accountId: "uid:12" }).version).toBe("idle");
});
it("sends an exact quote once, then supplements only the original bytes across a restart", async () => {
  const [state] = await Promise.all([submit("version"), submit("both")]);
  expect(state?.version).toBe("sent");
  expect(upstream).toHaveBeenCalledTimes(1);
  const form = upstream.mock.calls[0][1]?.body as URLSearchParams;
  expect(form.get("source_mid")).toBe("22");
  expect(form.get("content")).toBe(state!.versionText);
  expect(uploadAttachment).not.toHaveBeenCalled();
  resetStoreForTests();
  await submit("version");
  expect(await submit("log", 1)).toMatchObject({ version: "sent", log: "sent" });
  expect(upstream).toHaveBeenCalledTimes(2);
  const file = vi.mocked(uploadAttachment).mock.calls[0][3];
  expect(file.name).toBe(LOG_NAME);
  expect(await file.text()).toBe("one\ntwo\n");
  expect(getDatabase().prepare("select version_mid,log_mid from support_replies").get()).toMatchObject({ version_mid: "1001", log_mid: "1002" });
});
it("stops on ambiguous receipts and on interrupted transport", async () => {
  upstream.mockResolvedValueOnce(Response.json({ mid: "918" }));
  expect(await submit("both")).toMatchObject({ version: "unknown", log: "idle" });
  expect(await submit("both", 1)).toMatchObject({ attempt: 1, version: "unknown", log: "idle" });
  expect(upstream).toHaveBeenCalledTimes(1);
  request.retry = 1;
  upstream.mockRejectedValueOnce(new Error("offline"));
  expect(await submit("both", 1)).toMatchObject({ attempt: 2, version: "unknown", log: "idle" });
  expect(await submit("both", 2)).toMatchObject({ attempt: 2, version: "unknown", log: "idle" });
  expect(upstream).toHaveBeenCalledTimes(2);
  expect(uploadAttachment).not.toHaveBeenCalled();
});
it("rechecks withdrawal between upload and publication", async () => {
  vi.mocked(uploadAttachment).mockImplementationOnce(async () => {
    getDatabase().exec("update messages set is_recalled=1");
    return "fid";
  });
  expect(await submit("both")).toMatchObject({ version: "sent", log: "failed" });
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(await submit("log", 2)).toBeNull();
});
it("rejects a public loopback request even with correct origin", async () => {
  const response = await POST(new Request("http://localhost/api/desktop/support", {
    method: "POST", headers: { origin: "http://localhost" }, body: JSON.stringify(request),
  }));
  expect(response.status).toBe(403);
});

it("treats a contradictory send receipt as unknown and never uploads the log", async () => {
  upstream.mockResolvedValueOnce(Response.json({ mid: "1001", gid: "100", result: false }));
  expect(await submit("both")).toMatchObject({ version: "unknown", log: "idle" });
  expect(uploadAttachment).not.toHaveBeenCalled();
});

it.each(["22", "1001"])("refuses a file acknowledgement reusing mid %s", async mid => {
  upstream.mockResolvedValueOnce(Response.json({ mid: "1001", gid: "100" }))
    .mockResolvedValueOnce(Response.json({ mid, gid: "100" }));
  expect(await submit("both")).toMatchObject({ version: "sent", log: "unknown" });
});

it.each(["ok", "withdrawn", "switched"])("checks the actual upload boundary after init (%s)", async outcome => {
  vi.mocked(uploadAttachment).mockReset();
  upstream.mockResolvedValueOnce(Response.json({ mid: "1001", gid: "100" }))
    .mockImplementationOnce(async () => {
      if (outcome === "withdrawn") getDatabase().exec("update messages set is_recalled=1");
      if (outcome === "switched") vi.stubEnv("WEIBO_COOKIE", "other");
      return Response.json({ fileToken: "dummy", length: 1 });
    })
    .mockResolvedValueOnce(Response.json({ fid: "fid" }))
    .mockResolvedValueOnce(Response.json({ mid: "1002", gid: "100" }));
  const state = await submit("both");
  expect(state?.version).toBe("sent");
  if (outcome !== "ok") {
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(state?.log).toBe("failed");
    return;
  }
  expect(state?.log).toBe("sent");
  const body = upstream.mock.calls[2][1]!.body as FormData;
  const file = body.get("file") as File;
  expect(file.name).toBe(LOG_NAME);
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(new TextEncoder().encode("one\ntwo\n"));
  expect((upstream.mock.calls[3][1]!.body as URLSearchParams).get("fids")).toBe("fid");
});

it("saves a confirmed receipt before a stale poll is allowed to finish", async () => {
  let resume!: () => void;
  const poll = new Promise<void>(resolve => { resume = resolve; });
  storeGlobals().inflight.set("contacts:" + target.accountId, poll);
  const sending = submit("version");
  try {
    await vi.waitFor(() => expect(status(target)).toMatchObject({ version: "sent", busy: true }));
  } finally {
    resume();
    await sending;
  }
  expect(status(target)).toMatchObject({ version: "sent", busy: false });
});

it("does not promote a backup, stale session or summary into an authorized inquiry", async () => {
  request.target = { ...request.target, session: "stale" };
  expect(await submit("both")).toBeNull();
  for (const field of ["from_history=0", "from_history=1, summary_only=1", "summary_only=0, is_recalled=1"]) {
    getDatabase().exec("update messages set " + field);
    expect(await submit("inspect")).toBeNull();
  }
  expect(upstream).not.toHaveBeenCalled();
});

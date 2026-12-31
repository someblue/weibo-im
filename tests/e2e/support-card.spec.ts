import { groupReplyDivider } from "../../src/domain/im/message-quote";
import { pairDigest } from "../../src/server/im/support-question";
import { supportReply } from "../../src/server/im/support-reply";
import { toUpsert } from "../../src/server/im/history";
import { getDatabase, resetStoreForTests, upsertMessages } from "../../src/server/store";
import { expect, test } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID as accountId } from "../fixtures/synthetic-data";
import { VERSION_QUESTION } from "../../src/domain/im/support";

for (const scale of [90, 100, 115, 140]) {
  test(`support reply preserves draft and sends only the selected item at ${scale}%`, async ({ page }) => {
    await page.setViewportSize({ width: 840, height: 560 });
    await page.addInitScript(percent => {
      localStorage.setItem("weibo-im.display-scale", String(percent));
      const sent: string[] = [];
      Object.assign(window, { sent, isTauri: true, __TAURI_INTERNALS__: {
        transformCallback() { return 1; },
        async invoke(command: string, args: { action: string; snapshot?: string }) {
          if (command === "read_desktop_log") return { id: "local-preview", text: "first\nsecond\n" };
          if (command !== "support_request") return null;
          if (args.action !== "inspect") sent.push([args.action, args.snapshot].join(":"));
          return { session: "test", attempt: sent.length, versionText: "操作系统版本：macOS 15\n微博 IM 版本：0.6.0",
            version: sent.length ? "sent" : "idle", log: sent.some(x => !x.startsWith("version:")) ? "sent" : "idle",
            updatedAt: Date.now(), busy: false };
        },
      } });
    }, scale);
    const text = "@测试账号 收到。 " + VERSION_QUESTION + "。";
    await setupDeterministicMocks(page, { messagesMap: { "101": { accountId, conversationKey: "group:101",
      messages: [{ id: "501", text, content: text, sender_screen_name: "客服", time: 1700000501, kind: "chat" }],
      hasMore: false, nextCursor: null } } });
    await page.goto("/");
    const card = page.getByRole("region", { name: "回复版本信息" });
    await expect(card).toContainText("最近 2 行 · 13 字节");
    expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await card.getByText(/查看全文/).click();
    await expect(card.locator("pre")).toHaveText("first\nsecond\n");
    const editor = page.getByRole("textbox", { name: "消息内容" });
    await editor.fill("草稿不动");
    if (scale === 100) {
      await card.getByRole("button", { name: "发送版本信息", exact: true }).click();
      await expect(editor).toBeFocused();
      await card.getByText("补发脱敏日志").click();
      await card.getByText("仅发送脱敏日志").press("Enter");
    } else {
      await card.getByText("发送版本信息与脱敏日志").press("Space");
    }
    await expect(card).toContainText("已发送版本信息与脱敏日志");
    expect(await page.evaluate(() => Reflect.get(window, "sent"))).toEqual(
      scale === 100 ? ["version:", "log:local-preview"] : ["both:local-preview"]);
    expect(await editor.evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.textContent)).toBe("草稿不动");
  });
}

test("each lost receipt needs new consent, including after reload", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
      transformCallback() { return 1; },
      async invoke(command: string, args: { action: string; retry?: number | null }) {
        if (command === "read_desktop_log") return { id: "snapshot", text: "safe\n" };
        if (command !== "support_request") return null;
        if (args.action !== "inspect") {
          const previous = sessionStorage.getItem("actions") || "";
          if (args.action === "both" && previous === "both" && args.retry !== 1) throw "missing consent";
          sessionStorage.setItem("actions", previous + args.action);
          if (args.action === "both") throw "unknown";
        }
        const actions = sessionStorage.getItem("actions");
        return { session: "demo", attempt: actions?.match(/both/g)?.length || 0, versionText: "版本",
          version: actions === "bothbothconfirm" ? "manual" : actions ? "unknown" : "idle",
          log: "idle", updatedAt: Date.now(), busy: false };
      },
    } });
  });
  const text = "@测试账号 " + VERSION_QUESTION;
  await setupDeterministicMocks(page, { messagesMap: { "101": { accountId, conversationKey: "group:101",
    messages: [{ id: "502", text, content: text, sender_screen_name: "客服", time: 1700000501, kind: "chat" }],
    hasMore: false, nextCursor: null } } });
  await page.goto("/");
  const card = page.getByRole("region", { name: "回复版本信息" });
  await card.getByText("发送版本信息与脱敏日志").click();
  await expect(card.getByRole("alert")).toContainText("重发可能会重复");
  await card.getByText("仍要重试").click();
  await card.getByText("发送版本信息与脱敏日志").click();
  await expect(card.getByRole("alert")).toContainText("重发可能会重复");
  await expect(card.getByText("发送版本信息与脱敏日志")).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("actions"))).toBe("bothboth");
  await page.reload();
  await expect(card.getByRole("alert")).toContainText("发送结果未确认");
  await card.getByText("已在群里看到").click();
  await expect(card).toContainText("已自行确认版本信息");
  await expect(card.getByText("补发脱敏日志")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("actions"))).toBe("bothbothconfirm");
});

test("history without an at flag shows only the complete self mention and tolerates missing logs", async ({ page }) => {
  const oldEnv = process.env;
  const oldFetch = globalThis.fetch;
  process.env = { ...oldEnv, WEIBO_IM_DB: ":memory:", WEIBO_COOKIE: "fake", WEIBO_ACCOUNT_ID: "11", WEIBO_DESKTOP_KEY: "", WEIBO_SHELL_KEY: "" };
  globalThis.fetch = async url => {
    if (!String(url).includes("/profile/info")) throw Error("Unexpected request");
    return Response.json({ ok: 1, data: { user: { id: "11", screen_name: "TestUser" } } });
  };
  try {
    const rows = ["@TestUser2", "@别人", "@所有人", "@全体成员", "「客服：@TestUser" + groupReplyDivider + "@别人",
      "@TestUser", "好的，正在排查。@TestUser"].map((mention, i) => ({
      mid: String(501 + i), gid: "101", from_uid: i === 5 ? "11" : "911",
      time: 1700000501 + i, content: mention + "，" + VERSION_QUESTION + "。",
    }));
    const conversationKey = "group:101";
    upsertMessages("uid:11", conversationKey, rows.map(row => toUpsert(row)), 100);
    expect(getDatabase().prepare("select count(*) as n from messages where from_history=1").get()?.n).toBe(rows.length);
    const pairs = new Set([pairDigest("101", "911"), pairDigest("101", "11")]);
    const inspected = new Set<string>();
    await page.exposeFunction("inspectSupport", async (askMid: string) => {
      const result = await supportReply({ target: { accountId: "uid:11", conversationKey, askMid, session: "" },
        action: "inspect", attempt: 0, text: null }, pairs);
      inspected.add(askMid);
      return result;
    });
    await page.addInitScript(() => {
      Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
        transformCallback() { return 1; },
        async invoke(command: string, args: { action: string; target: { askMid: string } }) {
          if (command === "read_desktop_log") throw "missing";
          if (command === "support_request" && args.action === "inspect") return Reflect.get(window, "inspectSupport")(args.target.askMid);
          return null;
        },
      } });
    });
    await setupDeterministicMocks(page, { messagesMap: { "101": { accountId, conversationKey,
      messages: rows.map(row => ({ id: row.mid, text: row.content, content: row.content, time: row.time,
        sender_screen_name: "客服", kind: "chat" as const })), hasMore: false, nextCursor: null } } });
    await page.goto("/");
    const card = page.getByTestId("message-507").getByRole("region", { name: "回复版本信息" });
    await expect(card).toContainText("本次日志暂不可用");
    await expect.poll(() => inspected.size).toBe(rows.length);
    await expect(page.getByRole("region", { name: "回复版本信息" })).toHaveCount(1);
    await expect(card.getByRole("button", { name: "发送版本信息", exact: true })).toBeEnabled();
    await expect(card.getByRole("button", { name: "发送版本信息与脱敏日志" })).toBeDisabled();
  } finally {
    resetStoreForTests();
    globalThis.fetch = oldFetch;
    process.env = oldEnv;
  }
});

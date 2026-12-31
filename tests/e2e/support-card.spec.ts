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

import { expect, test } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID, SYNTHETIC_CONTACT_GROUP_101, SYNTHETIC_MESSAGES_GROUP_101 } from "../fixtures/synthetic-data";
import { emptyBannerFilter, knownBanner } from "../../src/domain/im/banner-filter";
import type { WeiboMessage } from "../../src/types/im";

test("keeps the banner menu at the pointer inside each viewport edge and dismisses outside or on Escape", async ({ page }) => {
  const packet = {
    ...SYNTHETIC_MESSAGES_GROUP_101.messages[0], id: "1004", mid: "1004", time: 1700000110,
    content: "发出红包消息，请在手机上查看", type: 321, sub_type: 101, media_type: 13,
    is_redenvelope: 1, recall_status: 1, kind: "system-notice",
    banner: { key: "number:321/101", kind: "number", code: "321/101", label: "未识别横幅" },
  };
  await setupDeterministicMocks(page, { messagesMap: {
    "101": { ...SYNTHETIC_MESSAGES_GROUP_101, messages: [packet] },
  } });
  await page.setViewportSize({ width: 900, height: 600 });
  await page.goto("/");
  const row = page.getByTestId("message-1004");
  const menu = page.getByRole("menu", { name: "横幅操作" });
  await row.click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "复制消息文字" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "在本群隐藏这种横幅…" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect.poll(() => row.evaluate(el => document.activeElement?.contains(el))).toBe(true);

  const selected = await row.getByText(packet.content, { exact: true }).evaluate(el => {
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 4);
    const { left, right, top, height } = range.getBoundingClientRect();
    return { left, right, y: top + height / 2 };
  });
  await page.mouse.move(selected.left + 1, selected.y);
  await page.mouse.down();
  await page.mouse.move(selected.right - 1, selected.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(packet.content.slice(0, 4));
  await page.mouse.click((selected.left + selected.right) / 2, selected.y, { button: "right" });
  await expect(menu.getByRole("menuitem", { name: "复制所选文字" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Most banner rows physically sit in the middle pane. Supply edge coordinates to the same
  // trigger to exercise placement at window positions that the normal layout cannot occupy.
  for (const [x, y] of [[2, 2], [898, 2], [2, 598], [898, 598]]) {
    await row.evaluate((el, point) => el.dispatchEvent(new MouseEvent("contextmenu", {
      clientX: point.x, clientY: point.y, button: 2, bubbles: true, cancelable: true,
    })), { x, y });
    await expect(menu).toBeVisible();
    await expect.poll(async () => {
      const rect = await menu.boundingBox();
      if (!rect) return false;
      const right = rect.x + rect.width, bottom = rect.y + rect.height;
      return rect.x >= 0 && rect.y >= 0 && right <= 900 && bottom <= 600 &&
        Math.max(0, rect.x - x, x - right, rect.y - y, y - bottom) <= 8;
    }).toBe(true);
    await page.mouse.click(450, 300);
    await expect(menu).toBeHidden();
  }
});

test("undoing a banner filter preserves the earlier mention and counts the late body once", async ({ page }) => {
  await page.clock.install();
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const first: WeiboMessage = { id: "1005", time: 1700000102, text: "先到的提及", group_chat_xinfo: { at: 1 }, sender_id: 9001 };
  const next = { id: "1006", time: 1700000103, text: "随后到达", sender_id: 9002 };
  const contact = { ...SYNTHETIC_CONTACT_GROUP_101, unread_count: 0, bannerFilter: emptyBannerFilter };
  const poll = { ...scope, newMessages: [first] };
  const { getRecordedReads } = await setupDeterministicMocks(page, {
    contactsResponse: { accountId: scope.accountId, contacts: [contact] },
    pollResponseMap: { "101": poll },
  });
  const choice = knownBanner("receipt");
  await page.route("**/api/weibo/banner-filter*", route => {
    if (route.request().method() === "POST") {
      contact.bannerFilter = route.request().postDataJSON().filter;
      Object.assign(contact, { message: next, unread_count: 2, hasMention: contact.bannerFilter.enabled });
      contact.user = { ...contact.user, name: contact.bannerFilter.enabled ? "已保存" : "已撤销" };
    }
    return route.fulfill({ json: { accountId: scope.accountId, id: "101",
      filter: contact.bannerFilter, choices: [{ ...choice, examples: [] }] } });
  });
  await page.goto("/");
  await expect(page.getByTestId("message-1003")).toBeInViewport();
  await page.getByRole("button", { name: "群设置", exact: true }).click();
  await page.getByRole("tab", { name: "横幅过滤" }).click();
  const row = page.getByTestId("conversation-group-101");
  const badge = row.getByTestId("conversation-unread-badge");
  await page.clock.runFor(4100);
  await expect(badge).toHaveText("1");
  await expect(row).toContainText("有人@我");
  await page.getByRole("checkbox", { name: choice.label }).click();
  await expect(row).toContainText("已保存");
  await expect(badge).toHaveText("2");
  await page.getByRole("button", { name: "撤销过滤更改" }).click();
  await expect(row).toContainText("已撤销");
  await expect(row).toContainText("有人@我");
  poll.newMessages = [next];
  await page.clock.runFor(4100);
  await expect(page.getByTestId("message-1006")).toBeAttached();
  await expect(badge).toHaveText("2");
  await expect(row).toContainText("有人@我");
  contact.user.name = "再次刷新";
  await page.clock.fastForward(12000);
  await expect(row).toContainText("再次刷新");
  await expect(badge).toHaveText("2");
  await expect(row).toContainText("有人@我");
  expect(getRecordedReads()).toHaveLength(0);
  await page.keyboard.press("Escape");
  await expect.poll(getRecordedReads).toHaveLength(1);
  await expect(badge).toHaveCount(0);
  await expect(row).not.toContainText("有人@我");
});

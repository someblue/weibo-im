import { expect, test, type Page } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_MESSAGES_DM_303, SYNTHETIC_MESSAGES_GROUP_101 } from "../fixtures/synthetic-data";

async function openChat(page: Page, group: boolean, quoted = false) {
  const fixture = group ? SYNTHETIC_MESSAGES_GROUP_101 : SYNTHETIC_MESSAGES_DM_303;
  const other = fixture.messages[0];
  const text = "三点见 [微笑]";
  const own = { ...other, id: "9007199254740993", mid: "9007199254740993", isSelf: true,
    ...(quoted ? { quote: { id: other.id, sender: other.sender_screen_name, text: other.text } } : {}),
    text, content: text, time: other.time + 1, sender_id: "123", from_uid: "123" };
  await setupDeterministicMocks(page, { pollResponseMap: {
    "303": { accountId: fixture.accountId, conversationKey: "dm:303", newMessages: [] },
  }, messagesMap: {
    [group ? "101" : "303"]: { ...fixture, messages: [other, own] },
  } });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => {
      sessionStorage.setItem("copied", text);
    } } });
  });
  await page.goto("/");
  if (!group) await page.getByTestId("conversation-dm-303").click();
  const row = page.getByTestId("message-" + own.id);
  const editor = page.getByRole("textbox", { name: "消息内容" });
  const menu = page.getByRole("menuitem", { name: "撤回", exact: true });
  const bubble = (id: string) => page.getByTestId("message-" + id).locator('[data-slot="message-bubble"]');
  const open = async (id = own.id) => {
    await bubble(id).click({ button: "right" });
    await expect(page.getByRole("menu")).toBeVisible();
  };
  const request = { accountId: fixture.accountId, conversationKey: fixture.conversationKey, messageId: own.id };
  const confirmed = { ...request, state: "confirmed", message: { ...own, kind: "recalled", isRecalled: true, hasRecallArchive: true } };
  return { row, other, text, menu, open, editor, confirmed, request };
}

for (const [scale, group, quoted] of [[90, true, false], [100, false, false], [115, true, true], [140, false, true]] as const) {
  test(`recall old ${group ? "group" : "DM"} ${quoted ? "reply" : "text"}, archive and restore at ${scale}%`, async ({ page }) => {
    await page.setViewportSize({ width: 840, height: 560 });
    await page.addInitScript(percent => localStorage.setItem("weibo-im.display-scale", String(percent)), scale);
    const { row, other, text, menu, open, editor, confirmed, request } = await openChat(page, group, quoted);
    expect(confirmed.message.time).toBeLessThan(Date.now() / 1000 - 7 * 86400);
    if (quoted) await expect(row.locator('[data-slot="message-quote"]')).toContainText(other.text);
    await open(other.id);
    await expect(menu).toHaveCount(0);
    await page.keyboard.press("Escape");
    const calls: unknown[] = [];
    await page.route("**/api/weibo/recall", route => {
      calls.push(route.request().postDataJSON());
      return route.fulfill({ json: confirmed });
    });
    await open();
    await expect(menu).toHaveText("撤回");
    await expect(menu).toBeInViewport({ ratio: 1 });
    await menu.click();
    await expect(row.getByText("已撤回")).toBeVisible();
    await expect(row).toContainText("三点见");
    const source = page.getByTestId("message-" + other.id);
    await expect(source).toContainText(other.text);
    await expect(source).not.toContainText("已撤回");
    expect(calls).toEqual([{ ...request, action: "recall" }]);
    await open();
    await expect(menu).toHaveCount(0);
    await page.keyboard.press("Escape");
    const restore = row.getByRole("button", { name: "重新编辑" });
    await expect(restore).toBeInViewport({ ratio: 1 });
    await restore.click();
    await expect(editor).toBeFocused();
    await expect(editor).toContainText("三点见");
    await expect(editor).not.toContainText(other.text);
    await editor.fill("保留已有草稿");
    const copy = row.getByRole("button", { name: "复制原文" });
    await copy.click();
    await expect(editor).toHaveText("保留已有草稿");
    expect(await page.evaluate(() => sessionStorage.getItem("copied"))).toBe(text);
  });
}

test("an attachment or an outstanding quote each prevent restore", async ({ page }) => {
  const { row, other, menu, open, editor, confirmed } = await openChat(page, false);
  await page.route("**/api/weibo/recall", route => route.fulfill({ json: confirmed }));
  await open();
  await menu.click();
  const copy = row.getByRole("button", { name: "复制原文" });
  await page.locator('input[type=file]:not([accept])').last().setInputFiles({
    name: "draft.txt", mimeType: "text/plain", buffer: Buffer.from("draft"),
  });
  await copy.click();
  await page.getByRole("button", { name: "移除 draft.txt" }).click();
  await expect(row.getByText("重新编辑")).toBeVisible();
  const source = page.getByTestId("message-" + other.id);
  await source.hover();
  await source.getByRole("button", { name: "引用回复" }).click();
  await copy.click();
  await expect(page.getByRole("button", { name: "取消引用" })).toBeVisible();
  await expect(editor).toHaveText("");
});

for (const state of ["expired", "rejected", "pending"]) {
  test(`preserve body on ${state}, only refresh after a lost receipt`, async ({ page }) => {
    const { row, menu, open, confirmed, request } = await openChat(page, true);
    const actions: string[] = [];
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/weibo/recall", async route => {
      const { action } = route.request().postDataJSON();
      actions.push(action);
      await wait;
      if (action === "refresh") return route.fulfill({ json: confirmed });
      if (state === "pending") return route.abort();
      return route.fulfill({ json: { ...request, state, reason: "没有权限" } });
    });
    await open();
    await menu.click();
    await expect(row.getByText("撤回中…")).toBeVisible();
    await open();
    await expect(menu).toHaveCount(0);
    await page.keyboard.press("Escape");
    release();
    await expect(row).toContainText(state === "expired" ? "已超过微博允许的撤回时间" :
      state === "rejected" ? "没有权限，消息未撤回" : "撤回结果待确认");
    await expect(row).toContainText("三点见");
    await expect(row.getByText("已撤回")).toHaveCount(0);
    if (state === "pending") {
      await row.getByText("刷新状态").click();
      await expect(row.getByText("已撤回")).toBeVisible();
      expect(actions).toEqual(["recall", "refresh"]);
    } else if (state === "expired") {
      await open();
      await expect(menu).toHaveCount(0);
    }
  });
}

test("summaries, local placeholders and other people's replies have no recall action", async ({ page }) => {
  const fixture = SYNTHETIC_MESSAGES_GROUP_101;
  const quote = { text: "引用", sender: "作者" };
  const rows = [{ id: "pending-1", quote }, { id: "failed-1" }, { id: "1014", summaryOnly: true },
    { id: "1015", isSelf: false, quote }].map((fields, index) => ({
    ...fixture.messages[0], isSelf: true, time: 1700000100 + index, mid: fields.id, ...fields,
  }));
  await setupDeterministicMocks(page, { messagesMap: { "101": { ...fixture, messages: rows } } });
  await page.goto("/");
  for (const item of rows) {
    await page.getByTestId("message-" + item.id).locator('[data-slot="message-bubble"]').click({ button: "right" });
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "撤回" })).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
});

test("收藏自己的消息后撤回，收藏列表只留状态且原文不能搜到", async ({ page }) => {
  let starred = false;
  let recalled = false;
  await page.route("**/api/backup", route => {
    const { action, active } = route.request().postDataJSON();
    if (action === "favorite") starred = active;
    const key = "group:101", id = "9007199254740993";
    const state = recalled ? { unavailable: "recalled" } : { text: "三点见 [微笑]", kind: "文本" };
    return route.fulfill({ json: action === "stars" ? (starred ? [key + "/" + id] : []) :
      action === "favorites" ? (starred ? [{ key, id, sender: "我", name: "测试群", sent: 100, ...state }] : []) : {} });
  });
  const { row, open, menu, confirmed } = await openChat(page, true);
  await page.route("**/api/weibo/recall", route => {
    recalled = true;
    return route.fulfill({ json: confirmed });
  });
  await open();
  await page.getByRole("menuitem", { name: "收藏", exact: true }).click();
  await expect(row.getByText("已收藏")).toBeVisible();
  await open();
  await menu.click();
  await expect(row.getByText("已撤回")).toBeVisible();
  await page.getByRole("button", { name: "收藏消息", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "收藏消息" });
  await expect(dialog).toContainText("原消息已撤回");
  await expect(dialog).not.toContainText("三点见");
  await expect(dialog).not.toContainText("定位原消息");
  await dialog.getByLabel("搜索收藏").fill("三点见");
  await expect(dialog).toContainText("没有匹配的收藏");
});

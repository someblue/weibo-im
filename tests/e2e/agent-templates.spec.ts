import { expect, type Page, test } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID, SYNTHETIC_CONTACTS_RESPONSE, SYNTHETIC_MESSAGES_GROUP_101 } from "../fixtures/synthetic-data";

const storageKey = "weibo-im:agent-templates:v1:" + SYNTHETIC_ACCOUNT_ID;
const templates = (page: Page) => page.getByRole("region", { name: "常用提问" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const draft = (page: Page) => page.getByTestId("agent-composer-input");

async function open(page: Page) {
  await setupDeterministicMocks(page);
  await page.goto("/");
  await page.getByTestId("agent-panel-toggle").click();
  await expect(page.getByTestId("agent-scope")).toContainText("河湾读书群");
}

async function fillTemplate(page: Page, title: string, prompt: string) {
  await button(page, "添加模板").click();
  const name = page.getByRole("textbox", { name: "标题", exact: true });
  await expect(name).toBeFocused();
  await name.fill(title);
  await page.getByRole("textbox", { name: "提问内容" }).fill(prompt);
}

test("scoped templates fill only the draft, preserve picker choices and protect edits", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/agent/sessions") && request.method() !== "GET") writes.push(path);
  });
  await open(page);
  for (const title of ["总结聊天", "提取待办", "查找消息"]) await expect(button(page, title)).toBeVisible();
  const trigger = page.getByTestId("agent-select");
  await trigger.click();
  await button(page, "Smart · Smart 1").click();
  await page.getByRole("slider", { name: "思考程度" }).press("End");
  await page.keyboard.press("Escape");
  await expect(trigger).toContainText("max");
  const selection = await trigger.innerText();
  await draft(page).fill("保留这段");
  await button(page, "查找消息").click();
  await expect(button(page, "取消")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(draft(page)).toHaveValue("保留这段");
  await button(page, "查找消息").click();
  await button(page, "替换").click();
  await expect(draft(page)).toBeFocused();
  await expect(draft(page)).toHaveJSProperty("selectionStart", "帮我找这段聊天里关于「".length);
  await fillTemplate(page, "我的提问", "从「示例」里找「」和「」");
  await button(page, "保存").click();
  await expect(button(page, "我的提问")).toBeFocused();
  await draft(page).fill("");
  await button(page, "我的提问").click();
  await expect(draft(page)).toHaveJSProperty("selectionStart", "从「示例」里找「".length);
  await draft(page).evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(1, 3));
  await button(page, "我的提问").click();
  await expect(draft(page)).toBeFocused();
  await expect(draft(page)).toHaveJSProperty("selectionStart", 1);
  await expect(draft(page)).toHaveJSProperty("selectionEnd", 3);
  expect(await trigger.innerText()).toEqual(selection);
  await expect(page.getByTestId("agent-scope")).toContainText("河湾读书群");
  await page.getByTestId("agent-history-toggle").click();
  await expect(templates(page)).toHaveCount(0);
  await page.getByTestId("agent-new-session").click();
  await button(page, "移除 河湾读书群").click();
  await expect(templates(page)).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("validates visible characters, IME, NFC, duplicates and multiline text", async ({ page }) => {
  await open(page);
  await fillTemplate(page, "　", "  ");
  const title = page.getByRole("textbox", { name: "标题", exact: true });
  const body = page.getByRole("textbox", { name: "提问内容" });
  const save = button(page, "保存");
  await expect(save).toBeDisabled();
  await title.fill("总结聊天");
  await expect(page.getByText(/已有同名/)).toBeVisible();
  await title.fill("🍐".repeat(13));
  await body.fill("题".repeat(2001));
  await expect(page.getByText("超出 1 字")).toHaveCount(2);
  await title.fill("🍐".repeat(12));
  await body.fill("题".repeat(2000));
  await expect(save).toBeEnabled();
  await title.fill(" Café ");
  await body.fill("é");
  await body.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(save).toBeEnabled();
  await save.press("Enter");
  await fillTemplate(page, "Cafe\u0301", "e\u0301");
  await expect(page.getByText(/已有同名/)).toBeVisible();
  await expect(page.getByText(/已保存为『Café』/)).toBeVisible();
  await expect(save).toBeDisabled();
  await title.fill("整理日报");
  await body.fill("  第一行");
  await body.press("Enter");
  await body.pressSequentially("abc");
  await save.click();
  await button(page, "整理日报").click();
  await expect(draft(page)).toHaveValue("第一行\nabc");
  await expect(draft(page)).toHaveJSProperty("selectionStart", 7);
});

test("deleting all keeps history and draft, stays empty after reopening, restores only on request", async ({ page, browser }) => {
  await open(page);
  await draft(page).fill("历史样例172");
  await page.getByTestId("agent-send").click();
  await expect(page.getByTestId("agent-entry-text").first()).toBeVisible({ timeout: 30000 });
  await expect(templates(page)).toHaveCount(0);
  await page.getByTestId("agent-new-session").click();
  await button(page, "总结聊天").click();
  const text = await draft(page).inputValue();
  await button(page, "管理").click();
  await button(page, "删除「总结聊天」").click();
  await expect(button(page, "取消")).toBeFocused();
  await button(page, "取消").click();
  for (const name of ["总结聊天", "提取待办", "查找消息"]) {
    await button(page, `删除「${name}」`).click();
    await button(page, "删除").click();
  }
  await expect(page.getByText(/还没有模板/)).toBeVisible();
  await expect(draft(page)).toHaveValue(text);
  await page.getByTestId("agent-history-toggle").click();
  await expect(page.getByTestId("agent-session-list")).toContainText("历史样例172");
  expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe("[]");
  const reopened = await browser.newPage({ storageState: await page.context().storageState() });
  try {
    await setupDeterministicMocks(reopened);
    await reopened.goto("/");
    await reopened.getByTestId("agent-new-session").click();
    await expect(reopened.getByText(/还没有模板/)).toBeVisible();
    await button(reopened, "恢复默认模板").click();
    await expect(reopened.getByRole("dialog")).toContainText("查找消息");
    await button(reopened, "恢复").click();
    await expect(button(reopened, "查找消息")).toBeVisible();
    await expect(button(reopened, "恢复默认模板")).toHaveCount(0);
  } finally {
    await reopened.close();
  }
});

test("full list, conflicts and capacity prevent partial restores", async ({ page }) => {
  const list = Array.from({ length: 20 }, (_, i) => ({ id: String(i), title: "t" + i, prompt: "p" + i }));
  list[0].title = "总结聊天";
  list[1].prompt = "帮我找这段聊天里关于「」的消息。";
  const raw = JSON.stringify(list);
  await page.addInitScript(({ storageKey, raw }) => localStorage.setItem(storageKey, raw), { storageKey, raw });
  await open(page);
  await expect(button(page, "添加模板")).toBeDisabled();
  await button(page, "管理").click();
  await button(page, "恢复默认模板").click();
  for (const message of ["重名", "提问内容相同", "腾出 3 个位置"]) {
    await expect(page.getByRole("dialog")).toContainText(message);
  }
  await expect(button(page, "恢复")).toBeDisabled();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe(raw);
});

test("switching identity closes the dialog, removes drafts and restores only that account's templates", async ({ page }) => {
  await open(page);
  await fillTemplate(page, "仅甲可见", "甲的私有提问");
  await button(page, "保存").click();
  await button(page, "仅甲可见").click();
  await fillTemplate(page, "未保存", "换号后丢弃");
  let accountId = "another-account";
  await page.route("**/api/weibo/messages*", route => route.fulfill({ json: { ...SYNTHETIC_MESSAGES_GROUP_101, accountId } }));
  await page.route("**/api/weibo/read*", route => route.fulfill({ json: { ok: true, accountId, conversationKey: "group:101" } }));
  await page.route("**/api/weibo/poll*", route => route.fulfill({ json: {
    ok: true, accountId, conversationKey: "group:101", newMessages: [], upstream: SYNTHETIC_CONTACTS_RESPONSE.upstream,
  } }));
  await page.route("**/api/weibo/contacts*", route => route.fulfill({ json: { ...SYNTHETIC_CONTACTS_RESPONSE, accountId } }));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button(page, "总结聊天")).toBeVisible();
  await expect(button(page, "仅甲可见")).toHaveCount(0);
  await expect(draft(page)).toHaveValue("");
  await fillTemplate(page, "仅乙可见", "另一个问题");
  await button(page, "保存").click();
  accountId = SYNTHETIC_ACCOUNT_ID;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(button(page, "仅甲可见")).toBeVisible();
  await expect(button(page, "仅乙可见")).toHaveCount(0);
});

test("failed reads, corrupt records and write errors never silently replace a list", async ({ page }) => {
  await page.addInitScript(key => {
    localStorage.setItem(key, "{");
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    Storage.prototype.getItem = function (name) {
      if (name === key && !sessionStorage.allowRead) throw new Error();
      return get.call(this, name);
    };
    Storage.prototype.setItem = function (name, value) {
      if (name === key && sessionStorage.failWrite) throw new Error();
      set.call(this, name, value);
    };
  }, storageKey);
  await open(page);
  await expect(page.getByText(/模板读取失败/)).toBeVisible();
  await page.evaluate(() => { sessionStorage.allowRead = "yes"; });
  await templates(page).getByText("重试").click();
  await button(page, "清除损坏记录并恢复默认").click();
  await button(page, "取消").click();
  expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe("{");
  await button(page, "清除损坏记录并恢复默认").click();
  await button(page, "清除并恢复").click();
  await expect(button(page, "总结聊天")).toBeVisible();
  await page.evaluate(() => { sessionStorage.failWrite = "yes"; });
  await fillTemplate(page, "重试样例", "输入仍在");
  await button(page, "保存").click();
  await expect(page.getByText(/模板未保存/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "提问内容" })).toHaveValue("输入仍在");
  await page.evaluate(() => { sessionStorage.removeItem("failWrite"); });
  await button(page, "保存").click();
  await expect(button(page, "重试样例")).toBeVisible();
  await draft(page).fill("保留未发草稿$分享");
  await page.getByRole("option", { name: "河湾分享群" }).click();
  await fillTemplate(page, "冲突", "不能覆盖新的设置");
  await page.evaluate(key => localStorage.setItem(key, "[]"), storageKey);
  await button(page, "保存").click();
  await expect(page.getByText(/模板已变化/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "提问内容" })).toHaveValue("不能覆盖新的设置");
  expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe("[]");
  await button(page, "保存").click();
  await expect(button(page, "冲突")).toBeVisible();
  await expect(button(page, "重试样例")).toHaveCount(0);
  await expect(draft(page)).toHaveValue("保留未发草稿");
  await expect(page.getByTestId("agent-scope")).toContainText("河湾分享群");
  await expect(page.getByTestId("agent-scope")).toContainText("河湾读书群");
  await fillTemplate(page, "记录损坏", "不能误覆盖");
  await page.evaluate(key => localStorage.setItem(key, "{"), storageKey);
  await button(page, "保存").click();
  await expect(button(page, "保存")).toBeDisabled();
  await expect(page.getByRole("textbox", { name: "提问内容" })).toHaveValue("不能误覆盖");
  await button(page, "取消").click();
  await expect(button(page, "清除损坏记录并恢复默认")).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe("{");
  await expect(draft(page)).toHaveValue("保留未发草稿");
});

for (const scale of [90, 100, 115, 140]) {
  test(`template controls and long titles fit at ${scale}% on 840×560`, async ({ page }) => {
    await page.setViewportSize({ width: 840, height: 560 });
    await page.addInitScript(value => {
      localStorage.setItem("weibo-im.display-scale", String(value));
    }, scale);
    await open(page);
    await expect(page.locator("html")).toHaveCSS("font-size", 16 * scale / 100 + "px");
    const handle = page.getByTestId("agent-panel-resize-handle");
    await handle.hover();
    await page.mouse.down();
    await page.mouse.move(730, 280, { steps: 8 });
    await page.mouse.up();
    const minimum = Math.round(260 * Math.max(1, scale / 100));
    await expect.poll(async () => (await page.getByTestId("agent-panel").boundingBox())?.width).toBeCloseTo(minimum, 0);
    const title = "每日工作项目回顾总结报告";
    await fillTemplate(page, title, "很长的提问\n".repeat(100));
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeInViewport({ ratio: 0.99 });
    await expect(button(page, "保存")).toBeInViewport({ ratio: 0.99 });
    await button(page, "保存").click();
    await expect(button(page, title)).toBeInViewport({ ratio: 0.99 });
    await button(page, "管理").click();
    await button(page, `删除「${title}」`).click();
    await expect(dialog).toContainText("无法找回");
    await expect(button(page, "删除")).toBeInViewport({ ratio: 0.99 });
    await button(page, "删除").click();
    await button(page, "完成").click();
    await expect(page.getByTestId("agent-send")).toBeInViewport({ ratio: 0.99 });
    expect(await templates(page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  });
}

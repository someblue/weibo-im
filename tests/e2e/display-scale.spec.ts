import { expect, test, type Page } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_CONTACT_GROUP_101, SYNTHETIC_MESSAGES_GROUP_101 } from "../fixtures/synthetic-data";

const settings = (page: Page) => page.getByRole("button", { name: /通知与系统偏好设置/ });
const back = (page: Page) => page.getByRole("button", { name: "返回", exact: true });
const editor = (page: Page) => page.getByRole("textbox", { name: "消息内容" });

test("one settings entry, five linked anchors and the session-only DND indicator", async ({ page }) => {
  await setupDeterministicMocks(page);
  await page.goto("/");
  await expect(page.getByTestId("message-1003")).toBeVisible();
  const identity = page.getByTestId("account-identity");
  await expect(identity.locator("..").getByRole("button")).toHaveCount(2);
  await settings(page).click();
  await page.keyboard.press("Control+f");
  await expect(page.getByTestId("message-search")).toHaveCount(0);
  const nav = page.getByRole("navigation");
  const sections = ["外观与显示", "消息通知", "微博账号", "聊天记录", "版本与反馈"];
  await expect(nav.getByRole("button")).toHaveText(sections);
  for (const name of sections) {
    const item = nav.getByRole("button", { name });
    await item.click();
    await expect(item).toHaveAttribute("aria-current", "location");
    await expect(page.getByRole("heading", { name, exact: true })).toBeInViewport();
  }
  const scroll = page.locator("[data-section=appearance]").locator("..");
  await expect.poll(() => scroll.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(1);
  await scroll.hover();
  await page.mouse.wheel(0, -2000);
  await expect(nav.locator("[aria-current]")).toHaveText("外观与显示");
  await page.mouse.wheel(0, 2000);
  await expect(nav.locator("[aria-current]")).toHaveText("版本与反馈");
  await expect(page.getByText(/群设置允许的 @我/)).toBeVisible();
  const dnd = page.getByRole("switch", { name: "全局消息免打扰" });
  await dnd.click();
  await back(page).click();
  await expect(identity).toContainText("全局免打扰");
  await expect(identity.getByRole("button")).toHaveCount(0);
  await expect(settings(page)).toHaveAccessibleName(/已开启.*消息通知/);
  await settings(page).click();
  await dnd.click();
  await back(page).click();
  await expect(identity).not.toContainText("全局免打扰");
  await settings(page).click();
  await dnd.click();
  await page.reload();
  await expect(settings(page)).toHaveAccessibleName(/已关闭/);
});

for (const [width, height] of [[840, 560], [1280, 900]]) {
  test(`all four sizes fit settings, search, agent and send at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await setupDeterministicMocks(page);
    await page.goto("/");
    await editor(page).fill("草稿".repeat(160));
    const send = page.getByTestId("im-main-panel").getByRole("button", { name: "发送", exact: true });
    for (const [name, percent] of [["小号", 90], ["标准", 100], ["大号", 115], ["特大", 140]] as const) {
      await settings(page).click();
      const radio = page.getByRole("radio", { name });
      await radio.check();
      await expect(radio).toBeChecked();
      await expect(back(page)).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("button", { name: "恢复默认" })).toBeInViewport({ ratio: 1 });
      await expect(page.locator("[data-fullscreen]")).toHaveCSS("height", height + "px");
      await expect(page.locator("[data-fullscreen]")).toHaveCSS("width", width + "px");
      expect(await page.locator("[data-section=appearance]").locator("..").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
      await back(page).click();
      await expect(editor(page)).toHaveCSS("font-size", 16 * percent / 100 + "px");
      await expect(send).toBeInViewport({ ratio: 1 });
      await send.click({ trial: true });
      await page.getByTestId("message-search-toggle").click();
      await page.getByTestId("message-search-close").click();
      await page.getByTestId("agent-panel-toggle").click();
      await expect(page.getByTestId("agent-panel")).toBeInViewport();
      await send.click({ trial: true });
      await expect.poll(() => page.locator("body, main, main header, [role=log], form[aria-label=撰写消息], [data-agent-surface]").evaluateAll(
        nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.tagName)
      )).toEqual([]);
      await page.getByTestId("agent-panel-toggle").click();
      await expect(settings(page)).toBeInViewport();
    }
    await page.reload();
    await expect(editor(page)).toHaveCSS("font-size", "22.4px");
    await settings(page).click();
    await page.getByRole("button", { name: "恢复默认" }).click();
    await expect(page.getByRole("radio", { name: "标准" })).toBeChecked();
    await page.reload();
    await expect(editor(page)).toHaveCSS("font-size", "16px");
  });
}

test("changing scale keeps the same history, filter, selection and unsent draft", async ({ page }) => {
  const messages = Array.from({ length: 300 }, (_, index) => ({
    ...SYNTHETIC_CONTACT_GROUP_101.message,
    id: String(index + 704), mid: String(index + 704), time: 1700000000 + index,
    text: "历史 " + index, content: "历史 " + index,
  }));
  await setupDeterministicMocks(page, { messagesMap: { "101": { ...SYNTHETIC_MESSAGES_GROUP_101, messages, hasMore: false } } });
  await page.goto("/");
  await page.getByRole("textbox", { name: "搜索会话" }).fill("河湾");
  await editor(page).fill("未发草稿");
  await editor(page).press("ArrowLeft");
  const row = page.getByTestId("message-860").locator('[data-slot="message-bubble"]');
  await row.evaluate(el => el.scrollIntoView({ block: "start" }));
  await expect(row).toBeInViewport();
  await settings(page).click();
  await page.getByRole("radio", { name: "特大" }).check();
  await back(page).click();
  await expect(page.getByTestId("message-pane")).toHaveAttribute("data-conversation-key", "group:101");
  await expect(page.getByRole("textbox", { name: "搜索会话" })).toHaveValue("河湾");
  await expect(row).toBeInViewport();
  await expect(editor(page)).toHaveText("未发草稿");
  await editor(page).focus();
  await page.keyboard.insertText("原");
  await expect(editor(page)).toHaveText("未发草原稿");
});

test("desktop settings wait for notification delivery and allow retry after an update check fails", async ({ page }) => {
  await setupDeterministicMocks(page);
  await page.addInitScript(() => {
    let checks = 0;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback() { return 1; },
        async invoke(command: string) {
          if (command === "send_desktop_notification") {
            return new Promise<void>(resolve => { Reflect.set(window, "finishDelivery", resolve); });
          }
          if (command === "check_desktop_update") {
            if (++checks === 1) throw "check_timeout";
            return { version: "1.2.3", notes: "隔离更新说明" };
          }
          if (command === "install_desktop_update") Reflect.set(window, "installed", true);
          return null;
        },
      },
    });
  });
  await page.goto("/");
  await settings(page).click();
  const send = page.getByTestId("settings-test-notification");
  const status = page.getByTestId("settings-test-notification-status");
  await send.click();
  await expect(send).toBeDisabled();
  await expect(status).toContainText("正在发送");
  await page.waitForFunction(() => typeof Reflect.get(window, "finishDelivery") === "function");
  await page.evaluate(() => Reflect.get(window, "finishDelivery")());
  await expect(status).toContainText("已调用系统通知接口");
  const check = page.getByRole("button", { name: "检查更新" });
  await check.click();
  await expect(page.getByText(/检查更新超时/)).toBeVisible();
  await check.click();
  await expect(page.getByText("隔离更新说明")).toBeVisible();
  await expect(page.getByRole("button", { name: "安装并重启" })).toBeEnabled();
  expect(await page.evaluate(() => Reflect.has(window, "installed"))).toBe(false);
  await page.getByRole("button", { name: "诊断信息", exact: true }).click();
  await expect(page.getByRole("button", { name: "显示日志文件" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "诊断信息", exact: true })).toBeFocused();
});

test("storage failure leaves the requested size applied and warns about restart", async ({ page }) => {
  await setupDeterministicMocks(page);
  await page.goto("/");
  await settings(page).click();
  await page.evaluate(() => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === "weibo-im.display-scale") throw new Error("quota");
      save.call(this, key, value);
    };
  });
  await page.getByRole("radio", { name: "大号" }).check();
  await expect(page.getByRole("alert").filter({ hasText: "本次已生效" })).toBeVisible();
  await back(page).click();
  await expect(editor(page)).toHaveCSS("font-size", "18.4px");
});

test("a quote and pending attachment survive the full-page round trip", async ({ page }) => {
  await setupDeterministicMocks(page);
  await page.goto("/");
  const message = page.getByTestId("message-1003");
  await message.hover();
  await message.getByRole("button", { name: "引用回复" }).click();
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加附件" }).click();
  await (await picker).setFiles({ name: "draft.txt", mimeType: "text/plain", buffer: Buffer.from("draft") });
  await settings(page).click();
  await page.getByRole("radio", { name: "特大" }).check();
  await back(page).click();
  await expect(page.getByRole("button", { name: "取消引用" })).toBeVisible();
  await expect(page.getByRole("list", { name: "待发送附件" })).toContainText("draft.txt");
});

test("the history anchor follows the locally confirmed account even if contacts are offline", async ({ page }) => {
  await setupDeterministicMocks(page);
  await page.route("**/api/weibo/contacts*", route => route.fulfill({ status: 503, json: { ok: false } }));
  let account: string | null = null;
  await page.route("**/api/backup", route => route.fulfill({ json: { account } }));
  await page.goto("/");
  const lookup = page.waitForResponse("**/api/backup");
  await settings(page).click();
  await lookup;
  await expect(page.getByRole("navigation").getByRole("button")).toHaveCount(4);
  await expect(page.getByTestId("settings-login")).toHaveText("登录微博");
  await back(page).click();
  account = "uid:local";
  await settings(page).click();
  await expect(page.getByRole("navigation").getByRole("button")).toHaveCount(5);
  await expect(page.getByRole("button", { name: "导入备份" })).toBeVisible();
  await expect(page.getByRole("button", { name: "本地历史" })).toBeVisible();
});

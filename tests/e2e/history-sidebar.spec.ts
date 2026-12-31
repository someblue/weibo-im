import { test, expect, type Page } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";

async function open(page: Page, isRemoved = () => false) {
  await setupDeterministicMocks(page);
  await page.route("**/api/weibo/search", (route) => {
    const { accountId, conversationKey, filter, query } = route.request().postDataJSON();
    const edge = {
      cursor: "1001",
      head: "1003",
      time: new Date(2026, 10, 18, 12).getTime() / 1000,
      connected: true,
    };
    const hit = { messageId: "1003", time: edge.time, sender: "阿栗", text: "书单" };
    const removed = isRemoved();
    const hits =
      filter?.kind === "file"
        ? [{ ...hit, filename: "冬日海报.pdf" }]
        : filter?.kind === "media"
          ? [{ ...hit, media: "video" }]
          : removed && filter?.start
            ? []
            : query || filter?.uid || filter?.start
              ? [hit]
              : [];
    return route.fulfill({
      json: {
        accountId,
        conversationKey,
        ok: true,
        revision: removed ? "v2" : "v1",
        total: 3,
        matchCount: hits.length,
        hits,
        edge,
        days: removed ? [] : [1, 11],
        people: [
          { uid: "101", name: "阿栗" },
          { uid: "102", name: "阿栗" },
        ],
        earliest: edge.time,
        offset: 0,
        next: null,
        previous: null,
        olderCursor: null,
      },
    });
  });
  await page.goto("/");
  await page.getByTestId("message-search-toggle").click();
  const panel = page.getByTestId("message-search");
  await expect(panel).toContainText("已加载到 2026-11-18");
  return panel;
}

for (const focus of ["button", "body"] as const)
  test("Escape dismisses only the load menu from " + focus, async ({ page }) => {
    const panel = await open(page);
    const more = panel.getByLabel("更多加载方式");
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(panel.getByTestId("message-search-input")).not.toBeFocused();
    if (focus === "button") await more.focus();
    else {
      // Clicking a button can leave WebKit's keyboard focus on the document.
      await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
      await expect(page.locator("body")).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(more).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(page.getByTestId("message-search-toggle")).toBeFocused();
  });

test("Escape unwinds the date load menu, calendar and search in order", async ({ page }) => {
  const panel = await open(page);
  const date = panel.getByRole("button", { name: "日期", exact: true });
  await date.click();
  const load = panel.getByText("加载到指定日期", { exact: true });
  await load.click();
  const trigger = panel.getByTestId("load-date");
  await trigger.click();
  await expect(panel.getByTestId("calendar-popover").filter({ visible: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveCount(0);
  await expect(load).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(load).toHaveCount(0);
  await expect(date).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("message-search-toggle")).toBeFocused();
});

test("Escape returns to the new picker after a keyboard switch out of the calendar menu", async ({ page }) => {
  const panel = await open(page);
  await panel.getByRole("button", { name: "日期", exact: true }).press("Enter");
  await panel.getByText("加载到指定日期", { exact: true }).press("Enter");
  const more = panel.getByLabel("更多加载方式");
  await expect(more).toHaveAttribute("aria-expanded", "true");
  const members = panel.getByRole("button", { name: "群成员", exact: true });
  await members.press("Enter");
  await expect(panel.getByLabel("查找昵称或 UID")).toBeFocused();
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Escape");
  await expect(members).toBeFocused();
  await expect(panel.getByLabel("查找昵称或 UID")).toHaveCount(0);
});

test("Escape dismisses the automatic calendar when the selected day loses its last message", async ({ page }) => {
  let removed = false;
  const panel = await open(page, () => removed);
  const date = panel.getByRole("button", { name: "日期", exact: true });
  const input = panel.getByTestId("message-search-input");
  await input.fill("书单");
  await date.click();
  await panel.getByRole("button", { name: /月1日$/ }).click();
  await expect(panel.getByTestId("message-search-result")).toBeVisible();
  removed = true;
  await expect(panel.getByText("所选日期已无本地消息，请重新选择日期")).toBeVisible();
  await expect(panel.getByLabel("上个月")).toBeVisible();
  // A new search has no page yet. It must not hide the automatic calendar.
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route("**/api/weibo/search", async (route) => {
    await pending;
    await route.fallback();
  });
  await input.fill("书单更新");
  await expect(panel).toHaveAttribute("aria-busy", "true");
  await expect(panel.getByLabel("上个月")).toBeVisible();
  await page.keyboard.press("Escape");
  resume();
  await expect(panel.getByLabel("上个月")).toHaveCount(0);
  await expect(date).toBeFocused();
  await expect(input).toHaveValue("书单更新");
  await expect(panel.getByLabel("取消日期筛选")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("message-search-toggle")).toBeFocused();
});

test("Escape respects composition and closes only the member picker before search", async ({ page }) => {
  const panel = await open(page);
  const members = panel.getByRole("button", { name: "群成员", exact: true });
  await members.click();
  const person = panel.getByLabel("查找昵称或 UID");
  await person.focus();
  await person.dispatchEvent("compositionstart");
  await page.keyboard.press("Escape");
  await expect(person).toBeFocused();
  await person.dispatchEvent("compositionend");
  await person.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  await person.dispatchEvent("keydown", { key: "Escape", keyCode: 229 });
  await expect(person).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(person).toHaveCount(0);
  await expect(members).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("message-search-toggle")).toBeFocused();
});

test("single-line split controls and four exclusive filters retain the term", async ({ page }) => {
  const panel = await open(page);
  const button = (name: string) => panel.getByRole("button", { name, exact: true });
  const input = panel.getByTestId("message-search-input");
  await expect(panel.getByText("详情")).toHaveCount(0);
  await expect(button("往前加载 500 条")).toBeVisible();
  await button("更多加载方式").click();
  await expect(panel.getByTestId("load-date")).toHaveText("2026年10月18日");
  await expect(button("加载完整历史消息")).toBeVisible();
  await page.keyboard.press("Escape");
  await input.fill("海报");
  await button("文件").click();
  await expect(panel.locator("mark")).toHaveText("海报");
  await expect(button("取消文件筛选")).toBeVisible();
  expect((await input.boundingBox())!.y).toBeLessThan((await button("文件").boundingBox())!.y);
  await button("图片与视频").click();
  await expect(input).toHaveCount(0);
  await page.keyboard.insertText("不应出现");
  await expect(panel).not.toContainText("不应出现");
  await expect(panel).toContainText("按时间浏览图片与视频");
  await expect(panel.getByTestId("message-search-result")).toHaveAccessibleName(/视频/);
  await button("取消图片与视频筛选").click();
  await expect(input).toHaveValue("海报");
  await button("清除关键词").click();
  await button("日期").click();
  await expect(panel.getByRole("button", { name: /月10日$/ })).toBeDisabled();
  await panel.getByRole("button", { name: /月1日$/ }).click();
  await expect(panel).toContainText("月1日");
  await button("群成员").click();
  await panel.getByLabel("查找昵称或 UID").fill("102");
  await panel.getByRole("button", { name: /阿栗 · 102/ }).click();
  await input.fill("书单");
  await expect(panel.getByTestId("message-search-result")).toHaveCount(1);
  await button("关闭搜索").click();
  await page.getByTestId("conversation-dm-303").click();
  await page.getByTestId("message-search-toggle").click();
  await expect(button("往前加载 300 条")).toBeVisible();
  await button("发送人").click();
  await expect(panel.getByLabel("查找昵称或 UID")).toBeVisible();
  await expect(button("刷新名单")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(button("发送人")).toBeFocused();
  await expect(panel.getByLabel("查找昵称或 UID")).toHaveCount(0);
  await button("发送人").click();
  await panel.getByRole("button", { name: /我$/ }).click();
  const selected = button("我 ▾");
  await selected.click();
  await expect(panel.getByLabel("查找昵称或 UID")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(selected).toBeFocused();
  await expect(panel.getByLabel("查找昵称或 UID")).toHaveCount(0);
});

test("cancel settles committed progress and full history permits rechecking", async ({ page }) => {
  const panel = await open(page);
  const edge = {
    cursor: "1001",
    head: "1003",
    time: new Date(2026, 10, 18, 12).getTime() / 1000,
    connected: true,
  };
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let requests = 0;
  await page.route("**/api/weibo/search/load", async (route) => {
    const { cancel, goal } = route.request().postDataJSON();
    if (cancel) {
      resume();
      return route.fulfill({ json: { ok: true } });
    }
    requests++;
    if (goal === "batch") await gate;
    return route.fulfill({
      body:
        JSON.stringify({ edge, revision: "v1", added: 12, stopped: goal === "batch" ? "cancelled" : "earliest" }) +
        "\n",
    });
  });
  await panel.getByTestId("message-search-extend").click();
  await expect(panel.getByRole("progressbar")).toBeVisible();
  await panel.getByText("取消", { exact: true }).click();
  await expect(panel).toContainText("已取消，已保存 12 条");
  await expect(panel.getByRole("progressbar")).toHaveCount(0);
  await panel.getByLabel("更多加载方式").click();
  await panel.getByText("加载完整历史消息").click();
  await expect(panel).toContainText("已加载到最早消息 2026年11月18日");
  await panel.getByText("再查一次").click();
  await expect.poll(() => requests).toBe(3);
});

for (const scale of [90, 100, 115, 140])
  test("narrow search closes without restoring Agent at " + scale, async ({ page }) => {
    await page.setViewportSize({ width: 840, height: 560 });
    await page.addInitScript((value) => {
      localStorage.setItem("weibo-im.display-scale", String(value));
      localStorage.setItem("weibo-im.agent-panel.open", "true");
    }, scale);
    const panel = await open(page);
    await expect(page.getByTestId("agent-panel")).toHaveCount(0);
    await expect(panel.getByLabel("更多加载方式")).toBeInViewport({ ratio: 1 });
    await expect(panel.getByText("群成员", { exact: true })).toBeInViewport({ ratio: 1 });
    await expect.poll(() => panel.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await panel.getByText("日期", { exact: true }).click();
    const calendar = panel.getByTestId("calendar-popover").filter({ visible: true });
    await expect(calendar).toBeInViewport({ ratio: 1 });
    await panel.getByText("加载到指定日期", { exact: true }).click();
    await panel.getByTestId("load-date").click();
    await expect(calendar).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Shift+PageUp");
    await expect(calendar.locator("strong")).toHaveText("2025年10月");
    await page.keyboard.press("Escape");
    await expect(panel.getByTestId("load-date")).toBeFocused();
    await expect(panel.getByRole("button", { name: "确认" })).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(panel.getByLabel("切换会话")).toBeInViewport({ ratio: 1 });
    await panel.getByLabel("切换会话").click();
    await page.getByRole("option", { name: "用户小明" }).click();
    await expect(page.getByTestId("message-search")).toHaveCount(0);
    await expect(page.getByTestId("agent-panel")).toHaveCount(0);
    await expect(page.getByTestId("agent-panel-toggle")).toBeVisible();
  });

test("late calendar completion preserves a newer filter and keyword", async ({ page }) => {
  const panel = await open(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/weibo/search/load", async (route) => {
    await gate;
    await route.fulfill({
      body:
        JSON.stringify({
          edge: { cursor: "10", head: "1003", time: 1, connected: true },
          added: 22,
          stopped: "crossed",
        }) + "\n",
    });
  });
  await panel.getByText("日期", { exact: true }).click();
  await panel.getByText("加载到指定日期", { exact: true }).click();
  await panel.getByTestId("load-date").click();
  await panel.getByRole("button", { name: "2026年10月11日" }).click();
  await panel.getByRole("button", { name: "确认" }).click();
  await expect(panel.getByRole("progressbar")).toBeVisible();
  await panel.getByText("文件", { exact: true }).click();
  await panel.getByTestId("message-search-input").fill("海报");
  release();
  await expect(panel.getByRole("progressbar")).toHaveCount(0);
  await expect(panel.locator("mark")).toHaveText("海报");
  await expect(panel.getByLabel("取消文件筛选")).toBeVisible();
  await expect(panel.getByTestId("message-search-input")).toHaveValue("海报");
});

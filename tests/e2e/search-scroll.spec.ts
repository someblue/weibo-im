import { expect, test, type Page } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID } from "../fixtures/synthetic-data";

const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

async function setup(page: Page, failOnce = false) {
  await setupDeterministicMocks(page);
  const requests: string[] = [];
  const time = Math.floor(new Date(2026, 10, 18, 12).getTime() / 1000);
  await page.route("**/api/weibo/search", (route) => {
    const { accountId, conversationKey, cursor, query, filter, revisionOnly } = route.request().postDataJSON();
    const head = { accountId, conversationKey, ok: true, revision: "v1" };
    if (revisionOnly) return route.fulfill({ json: head });
    const selected = query || filter?.start || filter?.uid || filter?.kind === "media" || filter?.kind === "file";
    if (cursor) {
      requests.push(cursor.messageId);
      if (failOnce) {
        failOnce = false;
        return route.fulfill({ status: 503 });
      }
    }
    const offset = cursor ? 100 : 0;
    const hits = selected
      ? Array.from({ length: cursor ? 10 : 100 }, (_, i) => ({
          messageId: String(1003 - offset - i),
          time: time - offset - i,
          sender: "成员",
          text: i === 2 ? "群A第一条消息" : "记录",
          ...(filter?.kind === "media"
            ? { media: i % 2 ? "video" : "image" }
            : filter?.kind === "file"
              ? { filename: "记录.pdf" }
              : {}),
        }))
      : [];
    return route.fulfill({
      json: {
        ...head,
        total: 110,
        matchCount: selected ? 110 : 0,
        earliest: time - 109,
        offset,
        hits,
        previous: null,
        olderCursor: null,
        next: !cursor && selected ? { direction: "older", time: time - 99, messageId: "904" } : null,
        days: [1],
        people: [{ uid: "102", name: "阿栗" }],
        edge: { head: "1003", cursor: "894", connected: true, time },
      },
    });
  });
  await page.goto("/");
  await page.getByTestId("message-search-toggle").click();
  const panel = page.getByTestId("message-search");
  await expect(panel).toContainText("已加载到 2026-11-18");
  return { panel, requests };
}

for (const kind of ["全部", "文件", "图片与视频", "日期", "群成员"]) {
  test(kind + "自动续载，保留首批、去重并在末尾停止", async ({ page }) => {
    const { panel, requests } = await setup(page, kind === "文件");
    await page.route("**/api/weibo/search/preview", (r) => r.fulfill({ contentType: "image/png", body: pixel }));
    if (kind === "全部") await panel.getByTestId("message-search-input").fill("记录");
    else await panel.getByRole("button", { name: kind, exact: true }).click();
    if (kind === "日期") await panel.getByRole("button", { name: /月1日$/ }).click();
    if (kind === "群成员") await panel.getByRole("button", { name: /阿栗/ }).click();
    const hits = panel.getByTestId("message-search-result");
    await expect(hits).toHaveCount(100);
    await expect(panel.getByRole("button", { name: /上一页|下一页/ })).toHaveCount(0);
    expect(requests).toHaveLength(0);
    await hits.last().scrollIntoViewIfNeeded();
    if (kind === "文件") {
      const retry = panel.getByRole("button", { name: "加载失败，重试" });
      await expect(retry).toBeVisible();
      await expect(hits).toHaveCount(100);
      expect(requests).toHaveLength(1);
      await retry.click();
    }
    await expect(hits).toHaveCount(110);
    await expect(hits.first()).toHaveAttribute("data-message-id", "1003");
    await expect(hits.last()).toHaveAttribute("data-message-id", "894");
    if (kind === "图片与视频") await expect(panel.locator("h3")).toHaveCount(1);
    expect(requests).toEqual(kind === "文件" ? ["904", "904"] : ["904"]);
  });
}

for (const action of ["关闭", "切会话"]) {
  test("图库按可见顺序取封面，最多两个请求，" + action + "停派发", async ({ page }) => {
    const { panel } = await setup(page);
    const requests: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/weibo/search/preview", async (route) => {
      const input = route.request().postDataJSON();
      expect(input.accountId).toBe(SYNTHETIC_ACCOUNT_ID);
      expect(input.conversationKey).toBe("group:101");
      requests.push(input.messageId);
      await gate;
      await route.fulfill({ contentType: "image/png", body: pixel });
    });
    await panel.getByText("图片与视频", { exact: true }).click();
    await expect.poll(() => requests).toEqual(["1003", "1002"]);
    if (action === "关闭") await panel.getByLabel("关闭搜索").click();
    else await page.getByTestId("conversation-dm-303").click();
    await expect(panel).toHaveCount(0);
    release();
    await expect(page.getByTestId("agent-panel-toggle")).toBeVisible();
    await page.waitForTimeout(220);
    expect(requests).toEqual(["1003", "1002"]);
  });
}

test("图库只请求可见项，失败保留定位，限频不重试，重开复用解码缓存", async ({ page }) => {
  const { panel } = await setup(page);
  const ids: string[] = [];
  await page.route("**/api/weibo/search/preview", async (route) => {
    const { messageId } = route.request().postDataJSON();
    ids.push(messageId);
    if (messageId === "1001") return route.fulfill({ status: 429 });
    return route.fulfill({ contentType: "image/png", body: pixel });
  });
  const media = panel.getByText("图片与视频", { exact: true });
  await media.click();
  const first = panel.getByTestId("message-search-result").first();
  await expect.poll(() => first.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  const failed = panel.locator('[data-message-id="1001"]');
  await expect(failed).toContainText("暂无预览");
  await failed.click();
  await expect(page.getByRole("button", { name: "返回原位置" })).toBeVisible();
  await page.waitForTimeout(200);
  expect(ids).toEqual(["1003", "1002", "1001"]);
  await panel.getByLabel("关闭搜索").click();
  await page.getByTestId("message-search-toggle").click();
  await media.click();
  await expect(first.locator("img")).toHaveAttribute("src", /^data:image/);
  expect(ids.filter((id) => id === "1003")).toHaveLength(1);
});

test("同一右栏共享拖拽宽度，日历不随栏宽拉伸，关搜索不回退", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  const { panel } = await setup(page);
  const toggle = page.getByTestId("agent-panel-toggle");
  const agent = page.getByTestId("agent-panel");
  const search = page.getByTestId("message-search-toggle");
  const width = () => panel.evaluate((n) => n.clientWidth);
  await panel.getByLabel("关闭搜索").click();
  await toggle.click();
  await page.getByTestId("conversation-dm-303").click();
  await expect(agent).toBeVisible();
  await search.click();
  await expect(agent).toHaveCount(0);
  const date = panel.getByRole("button", { name: "日期", exact: true });
  await date.click();
  const calendar = panel.getByTestId("calendar-popover");
  await expect(calendar).toHaveCSS("position", "fixed");
  const initialCalendar = await calendar.evaluate((n) => n.clientWidth);
  const start = await width();
  const grip = (await page.getByTestId("agent-panel-resize-handle").boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 60);
  await page.mouse.down();
  await page.mouse.move(grip.x - 120, grip.y + 60, { steps: 12 });
  await page.mouse.up();
  await expect.poll(width).toBeGreaterThan(start + 80);
  const widened = await width();
  await expect(calendar).toBeVisible();
  await expect.poll(() => calendar.evaluate((n) => n.clientWidth)).toBe(initialCalendar);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(agent).toHaveCount(0);
  await toggle.click();
  await expect.poll(() => agent.evaluate((n) => n.clientWidth)).toBeCloseTo(widened, -1);
  await search.click();
  await panel.getByLabel("更多加载方式").click();
  const trigger = panel.getByTestId("load-date");
  await expect(trigger).toHaveText("2026年10月18日");
  await trigger.click();
  await expect(calendar).toHaveCSS("position", "fixed");
  await expect.poll(() => calendar.evaluate((n) => n.clientWidth)).toBe(initialCalendar);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveText("2026年10月17日");
  await panel.getByLabel("关闭搜索").click();
  await expect(agent).toHaveCount(0);
  await page.reload();
  await expect(agent).toHaveCount(0);
  await search.click();
  await expect.poll(width).toBeCloseTo(widened, -1);
  await page.getByTestId("conversation-dm-303").click();
  await expect(panel).toHaveCount(0);
  await expect(agent).toHaveCount(0);
});

test("宽屏拖到 20% 以下仍能跨工具和重启保留", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 850 });
  const { panel } = await setup(page);
  const grip = (await page.getByTestId("agent-panel-resize-handle").boundingBox())!;
  await page.mouse.move(grip.x + 2, grip.y + 100);
  await page.mouse.down();
  await page.mouse.move(2068, grip.y + 100, { steps: 10 });
  await page.mouse.up();
  const width = await panel.evaluate((n) => n.clientWidth);
  expect(width).toBeLessThan(380);
  await panel.getByLabel("关闭搜索").click();
  await page.getByTestId("agent-panel-toggle").click();
  await expect.poll(() => page.getByTestId("agent-panel").evaluate((n) => n.clientWidth)).toBeCloseTo(width, -1);
  await page.reload();
  await page.getByTestId("message-search-toggle").click();
  await expect.poll(() => panel.evaluate((n) => n.clientWidth)).toBeCloseTo(width, -1);
});

for (const action of ["收藏往返", "加载失败", "加载完成"]) {
  test(action + "后保留搜索第二批结果和阅读位置", async ({ page }) => {
    const { panel } = await setup(page);
    const gate = Promise.withResolvers<void>();
    if (action === "收藏往返") {
      await page.route("**/api/backup", (route) => route.fulfill({
        json: route.request().postDataJSON().action === "favorites"
          ? [{ key: "dm:303", id: "3001", name: "用户小明", sender: "小明", sent: 1700000000, kind: "文本", text: "私信" }]
          : [],
      }));
    } else {
      await page.route("**/api/weibo/search/load", async (route) => {
        await gate.promise;
        if (action === "加载失败") return route.fulfill({ status: 503 });
        return route.fulfill({ body: JSON.stringify({ added: 10, stopped: "batch" }) + "\n" });
      });
      await panel.getByTestId("message-search-extend").click();
      await expect(panel.getByRole("progressbar")).toBeVisible();
    }
    await panel.getByText("文件", { exact: true }).click();
    const hits = panel.getByTestId("message-search-result");
    await expect(hits).toHaveCount(100);
    await hits.last().scrollIntoViewIfNeeded();
    await expect(hits).toHaveCount(110);
    await hits.last().scrollIntoViewIfNeeded();
    await expect(hits.last()).toBeInViewport();
    if (action === "收藏往返") {
      await page.getByRole("button", { name: "收藏消息", exact: true }).click();
      await page.locator('[data-star="dm:303/3001"]').getByRole("button", { name: /定位/ }).click();
      await expect(panel).toHaveCount(0);
      await page.getByRole("button", { name: /返回收藏消息/ }).click();
      await page.getByRole("button", { name: "返回", exact: true }).click();
    } else {
      gate.resolve();
      await expect(panel.getByRole("progressbar")).toHaveCount(0);
    }
    await expect(hits).toHaveCount(110);
    await expect(hits.last()).toBeInViewport();
  });
}

test("触底排队期间新版移除下一页后仍能发现新消息", async ({ page }) => {
  const { panel } = await setup(page);
  await panel.getByText("文件", { exact: true }).click();
  const hits = panel.getByTestId("message-search-result");
  await expect(hits).toHaveCount(100);
  const gate = Promise.withResolvers<void>();
  let version = 1;
  const cursors: string[] = [];
  await page.route("**/api/weibo/search", async (route) => {
    const { accountId, conversationKey, cursor, revisionOnly } = route.request().postDataJSON();
    if (cursor) cursors.push(cursor.messageId);
    if (revisionOnly && version === 1) {
      version = 2;
      await gate.promise;
    }
    const head = { ok: true, accountId, conversationKey, revision: "v" + version };
    if (revisionOnly) return route.fulfill({ json: head });
    const count = version === 2 ? 99 : 100;
    return route.fulfill({ json: {
      ...head, offset: 0, total: count, matchCount: count, earliest: 1,
      previous: null, olderCursor: null, next: null,
      hits: Array.from({ length: count }, (_, i) => ({
        messageId: String(1003 - i), time: 200 - i, sender: "成员", text: "记录", filename: "记录.pdf",
      })),
    } });
  });
  await expect.poll(() => version).toBe(2);
  const sentinel = panel.getByTestId("message-search-results-limited");
  await sentinel.scrollIntoViewIfNeeded();
  await expect(sentinel).toBeInViewport();
  await page.evaluate(() => new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  gate.resolve();
  await expect(hits).toHaveCount(99);
  version = 3;
  await expect(hits).toHaveCount(100);
  expect(cursors).toEqual([]);
});

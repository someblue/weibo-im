import { expect, test, type Page } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";

function list(page: Page) {
  return page.getByText("所属会话", { exact: true }).locator("../..");
}

async function scrollToEnd(page: Page) {
  await expect(page.locator("[data-star]").first()).toBeAttached();
  await list(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
}

async function setup(page: Page, count = 35) {
  await setupDeterministicMocks(page);
  const rows = Array.from({ length: count }, (_, i) => ({
    key: "group:101",
    id: String(990 + i),
    name: "读书会",
    sender: "小林",
    sent: 1700000000,
    kind: "文件",
    filename: "合同" + i + ".pdf",
    text: "",
    summary: "",
  }));
  if (count > 35) {
    rows.forEach((row, i) => {
      row.name = "Team " + "收藏测试".repeat(15);
      row.sender = "TEAM " + "longname".repeat(12);
      row.filename = "Team 合同" + i + "内容".repeat((i % 4) * 16) + ".pdf";
    });
    rows[count - 2].id = "1003";
    rows[13].id = "90001";
    rows[1] = {
      ...rows[1],
      kind: "引用",
      text: "tEam Team <script>window.attacked=true</script>",
      summary: "来自 TEam",
    };
  }
  rows.push({
    ...rows[0],
    key: "dm:303",
    id: "3001",
    name: "用户小明",
    sender: "小明",
    kind: "文本",
    filename: "",
    text: "私信消息内容",
  });
  const stars = new Set(rows.map((row) => row.key + "/" + row.id));
  if (count === 35) stars.delete("group:101/1003");
  await page.route("**/api/backup", (route) => {
    const { action, key, id, active } = route.request().postDataJSON();
    if (action === "favorite") {
      if (active) stars.add(key + "/" + id);
      else stars.delete(key + "/" + id);
    }
    return route.fulfill({
      json:
        action === "stars"
          ? [...stars]
          : action === "favorites"
            ? rows.filter((row) => stars.has(row.key + "/" + row.id))
            : {},
    });
  });
  await page.goto("/");
  await expect(page.getByTestId("message-1003")).toBeVisible();
}
test("收藏、文件筛选、定位、返回并撤销取消，四档窄窗", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 560 });
  await setup(page);
  const editor = page.getByRole("textbox", { name: "消息内容" });
  await editor.fill("我会提前十分钟到");
  await page
    .getByTestId("message-1003")
    .locator('[data-slot="message-text"]')
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "收藏", exact: true }).click();
  await expect(page.getByTestId("message-1003").getByText("已收藏", { exact: true })).toBeVisible();
  const star = page.getByRole("button", { name: "收藏消息", exact: true });
  const back = page.getByRole("button", { name: "返回", exact: true });
  for (const name of ["小号", "标准", "大号", "特大"]) {
    await page.getByRole("button", { name: /通知与系统偏好设置/ }).click();
    await page.getByRole("radio", { name }).check();
    await back.click();
    await star.click();
    const search = page.getByLabel("搜索收藏");
    await expect(search).toHaveValue("");
    await search.fill("合同");
    await page.getByRole("button", { name: "文件", exact: true }).click();
    const row = page.locator('[data-star="group:101/1003"]');
    await expect(page.getByText(/共 35 条/)).toBeVisible();
    await list(page).evaluate((el) => (el.scrollTop = (el.scrollHeight * 13) / 35));
    await row.scrollIntoViewIfNeeded();
    await expect(back).toBeInViewport();
    expect(await page.locator("[data-fullscreen]").evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
    const target = row.getByRole("button", { name: /定位原消息/ });
    await target.click({ trial: true });
    const y = (await row.boundingBox())!.y;
    await target.click();
    const resume = page.getByRole("button", { name: /返回收藏消息/ });
    await expect(resume).toBeInViewport();
    await expect(page.getByRole("log").getByTestId("message-1003")).toBeInViewport();
    await resume.click();
    await expect(search).toHaveValue("合同");
    await expect(target).toBeFocused();
    await expect.poll(async () => Math.abs((await row.boundingBox())!.y - y)).toBeLessThan(3);
    await row.getByText("取消收藏").click();
    await expect(row).toHaveCount(0);
    await page.getByText("撤销", { exact: true }).click();
    await expect(row).toBeVisible();
    await back.click();
    await expect(editor).toHaveText("我会提前十分钟到");
  }
});

test("Esc 只清会话列表搜索或退出收藏，不连带关闭聊天记录搜索", async ({ page }) => {
  await setup(page);
  await page.getByTestId("message-search-toggle").click();
  const input = page.getByTestId("message-search-input");
  await input.fill("第二条");
  const conversations = page.getByLabel("搜索会话", { exact: true });
  await conversations.fill("读书会");
  await page.keyboard.press("Escape");
  await expect(conversations).toHaveValue("");
  await expect(input).toHaveValue("第二条");
  const editor = page.getByRole("textbox", { name: "消息内容" });
  await editor.focus();
  await editor.dispatchEvent("compositionstart");
  await page.keyboard.press("Escape");
  await editor.dispatchEvent("compositionend");
  await expect(editor).toBeFocused();
  await expect(input).toHaveValue("第二条");
  await page.getByRole("button", { name: "收藏消息", exact: true }).click();
  await page.getByLabel("搜索收藏").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("搜索收藏")).toBeHidden();
  await expect(input).toHaveValue("第二条");
});

test("跨会话定位，保留原搜索和两份草稿，关闭和重新浏览互相独立", async ({ page }) => {
  await setup(page);
  const star = page.getByRole("button", { name: "收藏消息", exact: true });
  const editor = page.getByRole("textbox", { name: "消息内容" });
  await editor.fill("群聊草稿");
  await page.getByTestId("message-search-toggle").click();
  await page.getByTestId("message-search-input").fill("第二条");
  let cancelled = false;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve });
  await page.route("**/api/weibo/search/load", async route => {
    if (route.request().postDataJSON().cancel) {
      cancelled = true;
      release();
      return route.fulfill({ json: { ok: true } });
    }
    await gate;
    return route.abort();
  });
  await page.getByTestId("message-search-extend").click();
  await expect(page.getByRole("progressbar")).toBeVisible();
  await star.click();
  await expect.poll(() => cancelled).toBe(true);
  await page.getByLabel("搜索收藏").fill("小明");
  const dm = page.locator('[data-star="dm:303/3001"]');
  await dm.getByRole("button", { name: /定位/ }).click();
  await expect(page.getByRole("log").getByTestId("message-3001")).toBeVisible();
  await editor.fill("私信草稿");
  const bar = page.getByRole("button", { name: /返回收藏消息/ });
  await page.getByRole("main").getByTestId("message-search-toggle").click();
  const temporary = page.getByRole("search").getByTestId("message-search-input");
  await temporary.fill("临时搜索");
  await page.keyboard.press("Escape");
  await expect(temporary).toBeHidden();
  await expect(bar).toBeVisible();
  await page.getByRole("main").getByTestId("message-search-toggle").click();
  await bar.click();
  await expect(page.getByLabel("搜索收藏")).toHaveValue("小明");
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(editor).toHaveText("群聊草稿");
  await expect(page.getByTestId("message-search-input")).toHaveValue("第二条");
  await star.click();
  await scrollToEnd(page);
  await dm.getByRole("button", { name: /定位/ }).click();
  await expect(editor).toHaveText("私信草稿");
  await page.getByLabel("关闭收藏返回栏").click();
  await expect(bar).toBeHidden();
  await expect(page.getByTestId("message-3001")).toBeVisible();
  await star.click();
  await page.getByLabel("搜索收藏").fill("小明");
  await dm.getByRole("button", { name: /定位/ }).click();
  await star.click();
  await expect(page.getByLabel("搜索收藏")).toHaveValue("");
  await scrollToEnd(page);
  await dm.getByRole("button", { name: /定位/ }).click();
  await page.getByRole("button", { name: "回到最新", exact: true }).click();
  await expect(bar).toBeHidden();
});

test("找不到精确消息时留在列表，关闭后迟到响应不会切换会话", async ({ page }) => {
  await setup(page);
  await page.getByRole("button", { name: "收藏消息", exact: true }).click();
  const missing = page.locator('[data-star="group:101/990"]');
  await missing.getByRole("button", { name: /定位/ }).click();
  await expect(missing).toContainText("暂时无法定位");
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route("**/api/weibo/timeline?*", async (route) => {
    await pending;
    await route.fallback();
  });
  const lookup = page.waitForRequest("**/api/weibo/timeline?*");
  await scrollToEnd(page);
  await page.locator('[data-star="dm:303/3001"]').getByRole("button", { name: /定位/ }).click();
  await lookup;
  await page.getByRole("button", { name: "返回", exact: true }).click();
  finish();
  await expect(page.getByTestId("message-1003")).toBeVisible();
  await expect(page.getByRole("button", { name: /返回收藏消息/ })).toBeHidden();
});

test("仅导入会话回本地历史，撤回项不可定位，回溯后仍有原搜索词", async ({ page }) => {
  await setupDeterministicMocks(page);
  const message = {
    key: "dm:555",
    id: "10",
    time: 100,
    sender: "林先生",
    text: "已导入的内容",
    links: [],
    attachments: [],
    recalled: false,
  };
  const row = { ...message, name: "林先生", kind: "文本", sent: 100 };
  await page.route("**/api/backup", (route) => {
    const { action } = route.request().postDataJSON();
    const json =
      action === "favorites"
        ? [
            row,
            {
              id: "11",
              key: row.key,
              name: row.name,
              sender: row.sender,
              sent: 100,
              unavailable: "recalled",
            },
          ]
        : action === "history"
          ? { items: [message], next: null }
          : action === "threads"
            ? [{ key: row.key, name: row.name }]
            : [];
    return route.fulfill({ json });
  });
  await page.goto("/");
  await expect(page.getByTestId("message-1003")).toBeVisible();
  await page.getByRole("button", { name: "收藏消息", exact: true }).click();
  await page.getByLabel("搜索收藏").fill("林先生");
  const recalled = page.locator('[data-star="dm:555/11"]');
  await expect(recalled).toContainText("原消息已撤回");
  await expect(recalled.getByText("定位原消息")).toHaveCount(0);
  await page.getByText("定位原消息").click();
  await expect(page.getByRole("heading", { name: "本地历史" })).toBeVisible();
  await expect(page.getByText("已导入的内容")).toBeVisible();
  const threads = page.getByRole("combobox", { name: "历史会话" });
  await expect(threads).toContainText("林先生");
  await threads.click();
  await expect(page.getByRole("option", { name: "所有已导入会话" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(threads).toBeFocused();
  await page.getByRole("button", { name: /返回收藏消息/ }).click();
  await expect(page.getByLabel("搜索收藏")).toHaveValue("林先生");
});

test("切到另一会话再从收藏返回，光标、待发附件和引用都保留", async ({ page }) => {
  await setup(page);
  const editor = page.getByRole("textbox", { name: "消息内容" });
  const message = page.getByTestId("message-1003");
  await message.hover();
  await message.getByRole("button", { name: "引用回复" }).click();
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加附件" }).click();
  await (await picker).setFiles({ name: "draft.txt", mimeType: "text/plain", buffer: Buffer.from("draft") });
  await editor.fill("准备材料");
  await editor.press("End");
  await editor.press("ArrowLeft");
  await editor.press("ArrowLeft");
  await page.getByRole("button", { name: "收藏消息", exact: true }).click();
  await scrollToEnd(page);
  await page.locator('[data-star="dm:303/3001"]').getByRole("button", { name: /定位/ }).click();
  await page.getByRole("button", { name: /返回收藏消息/ }).click();
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(editor).toBeFocused();
  await page.keyboard.insertText("合同");
  await expect(editor).toHaveText("准备合同材料");
  await expect(page.getByRole("button", { name: "取消引用" })).toBeVisible();
  await expect(page.getByRole("list", { name: "待发送附件" })).toContainText("draft.txt");
});

test("400 条变高收藏只挂载附近行，深处定位后恢复偏移、焦点与筛选", async ({ page }) => {
  await setup(page, 400);
  await page.getByRole("button", { name: "收藏消息", exact: true }).click();
  const search = page.getByLabel("搜索收藏");
  await search.fill("team");
  const files = page.getByRole("button", { name: "文件", exact: true });
  await files.click();
  await expect(page.getByText(/共 399 条/)).toBeVisible();
  const rows = page.locator("[data-star]");
  const count = await rows.count();
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThan(35);
  await rows.first().locator("button").first().focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowDown");
  await expect(page.locator('[data-index="20"] button').first()).toBeFocused();
  await scrollToEnd(page);
  const row = page.locator('[data-star="group:101/1003"]');
  await row.scrollIntoViewIfNeeded();
  await list(page).evaluate((el) => (el.scrollTop -= 123));
  const target = row.getByRole("button", { name: /定位原消息/ });
  await target.click({ trial: true });
  const y = (await row.boundingBox())!.y;
  const top = await list(page).evaluate((el) => el.scrollTop);
  expect(top).toBeGreaterThan(20000);
  const deep = await rows.count();
  expect(deep).toBeLessThan(35);
  await target.click();
  await expect(page.getByRole("log").getByTestId("message-1003")).toBeInViewport();
  await page.getByRole("button", { name: /返回收藏消息/ }).click();
  await expect(search).toHaveValue("team");
  await expect(files).toHaveAttribute("aria-pressed", "true");
  await expect(target).toBeFocused();
  await page
    .locator("[data-fullscreen]")
    .evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
  const restored = await list(page).evaluate((el) => el.scrollTop);
  console.log({ count, deep, top, restored, y, returnedY: (await row.boundingBox())!.y });
  expect(Math.abs(restored - top)).toBeLessThanOrEqual(1);
  expect(Math.abs((await row.boundingBox())!.y - y)).toBeLessThanOrEqual(1);
  await search.fill("合同4.pdf");
  await expect(page.locator("[data-star]")).toHaveCount(1);
  await expect.poll(() => list(page).evaluate((el) => el.scrollTop)).toBe(0);
});

test("收藏搜索在五处高亮原文，标签只作文本", async ({ page }) => {
  await setup(page, 400);
  await page.getByRole("button", { name: "收藏消息", exact: true }).click();
  const search = page.getByLabel("搜索收藏");
  await search.fill("team");
  await expect(page.locator('[data-index="0"] mark')).toHaveText(["Team", "TEAM", "Team"]);
  await expect(page.locator('[data-index="1"] mark')).toHaveText([
    "Team",
    "TEAM",
    "tEam",
    "Team",
    "Team",
    "TEam",
  ]);
  await search.fill("  Team team  ");
  await expect(page.locator("[data-star] mark")).toHaveText(["tEam Team"]);
  await search.fill("<script>");
  await expect(page.locator("[data-star] mark")).toHaveText(["<script>"]);
  await expect(page.locator("[data-star] script")).toHaveCount(0);
  expect(await page.evaluate(() => "attacked" in window)).toBe(false);
});

test("宽窄窗四档字号下表头与收藏列对齐，有无滚动条均不遮挡", async ({ page }) => {
  await setup(page, 400);
  const back = page.getByRole("button", { name: "返回", exact: true });
  for (const name of ["小号", "标准", "大号", "特大"]) {
    await page.getByRole("button", { name: /通知与系统偏好设置/ }).click();
    await page.getByRole("radio", { name }).check();
    await back.click();
    await page.getByRole("button", { name: "收藏消息", exact: true }).click();
    for (const [width, height] of [
      [1280, 900],
      [840, 560],
    ]) {
      await page.setViewportSize({ width, height });
      const header = page.getByText("所属会话", { exact: true }).locator("..");
      const search = page.getByLabel("搜索收藏");
      for (const phrase of ["私信消息", "team"]) {
        await search.fill(phrase);
        const many = phrase === "team";
        if (many) await scrollToEnd(page);
        const row = page.locator(many ? '[data-index="399"]' : '[data-index="0"]');
        await row.scrollIntoViewIfNeeded();
        await expect(row).toBeInViewport();
        await expect(header).toBeInViewport();
        const scroll = list(page);
        expect(await scroll.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(many);
        for (const el of [scroll, page.locator("[data-fullscreen]"), row]) {
          expect(await el.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
        }
        const diffs = [];
        for (let i = 0; i < 4; i++) {
          const x = (await header.locator("> span").nth(i).boundingBox())!.x;
          const cell = row.locator("button").first().locator("> span").nth(i);
          diffs.push(Math.abs((await cell.boundingBox())!.x - x));
        }
        if (many) {
          expect(
            await page
              .locator("[data-star]")
              .evaluateAll((rows) =>
                rows.every(
                  (row, i) =>
                    i === 0 || row.getBoundingClientRect().top >= rows[i - 1].getBoundingClientRect().bottom,
                ),
              ),
          ).toBe(true);
        }
        console.log(name, width, many, diffs);
        expect(Math.max(...diffs)).toBeLessThanOrEqual(1);
        expect(
          await row
            .getByText("取消收藏")
            .evaluate((el) => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1),
        ).toBe(true);
        const [locate, cancel] = await Promise.all(
          [0, 1].map((i) => row.locator("button").nth(i).boundingBox()),
        );
        expect(locate!.x + locate!.width).toBeLessThanOrEqual(cancel!.x);
        await row.getByText("取消收藏").click({ trial: true });
        await row.getByRole("button", { name: /定位原消息/ }).click({ trial: true });
      }
    }
    await back.click();
  }
});

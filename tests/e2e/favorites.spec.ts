import { expect, test, type Page } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";

async function setup(page: Page) {
  await setupDeterministicMocks(page);
  const rows = Array.from({ length: 35 }, (_, i) => ({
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
  stars.delete("group:101/1003");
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
    await row.scrollIntoViewIfNeeded();
    await expect(back).toBeInViewport();
    expect(await page.locator("[data-fullscreen]").evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
    const y = (await row.boundingBox())!.y;
    const target = row.getByRole("button", { name: /定位原消息/ });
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

test("跨会话定位，保留原搜索和两份草稿，关闭和重新浏览互相独立", async ({ page }) => {
  await setup(page);
  const star = page.getByRole("button", { name: "收藏消息", exact: true });
  const editor = page.getByRole("textbox", { name: "消息内容" });
  await editor.fill("群聊草稿");
  await page.getByTestId("message-search-toggle").click();
  await page.getByTestId("message-search-input").fill("第二条");
  await star.click();
  await page.getByLabel("搜索收藏").fill("小明");
  const dm = page.locator('[data-star="dm:303/3001"]');
  await dm.getByRole("button", { name: /定位/ }).click();
  await expect(page.getByRole("log").getByTestId("message-3001")).toBeVisible();
  await editor.fill("私信草稿");
  const bar = page.getByRole("button", { name: /返回收藏消息/ });
  await page.getByRole("main").getByTestId("message-search-toggle").click();
  await bar.click();
  await expect(page.getByLabel("搜索收藏")).toHaveValue("小明");
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(editor).toHaveText("群聊草稿");
  await expect(page.getByTestId("message-search-input")).toHaveValue("第二条");
  await star.click();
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
            { id: "11", key: row.key, name: row.name, sender: row.sender, sent: 100, unavailable: "recalled" },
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
  await page.locator('[data-star="dm:303/3001"]').getByRole("button", { name: /定位/ }).click();
  await page.getByRole("button", { name: /返回收藏消息/ }).click();
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(editor).toBeFocused();
  await page.keyboard.insertText("合同");
  await expect(editor).toHaveText("准备合同材料");
  await expect(page.getByRole("button", { name: "取消引用" })).toBeVisible();
  await expect(page.getByRole("list", { name: "待发送附件" })).toContainText("draft.txt");
});

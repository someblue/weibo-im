import { expect, test, type Page } from "@playwright/test";
import { SYNTHETIC_ACCOUNT_ID } from "../fixtures/synthetic-data";
import { setupDeterministicMocks } from "./helpers/mock-network";

async function openGroup(page: Page, fail = false) {
  await setupDeterministicMocks(page);
  const members = [
    { id: "1", name: "夏楠", qp: "xianan", jp: "xn" },
    { id: "2", name: "许宁", qp: "xuning", jp: "xn" },
    ...Array.from({ length: 980 }, (_, i) => ({ id: String(i + 3), name: (i < 5 ? "同名" : i === 5 ? "同学" : "成员") + i, jp: i < 6 ? "xn" : "cy" })),
  ];
  const requests: string[] = [];
  await page.route("**/api/weibo/group-members?*", route => {
    const id = new URL(route.request().url()).searchParams.get("id");
    requests.push(id!);
    if (fail && requests.length === 1) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { id, accountId: SYNTHETIC_ACCOUNT_ID, truncated: true,
      members: id === "101" ? members : [{ id: "7", name: "另一群" }] } });
  });
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "消息内容" });
  await editor.click();
  const list = page.getByRole("listbox", { name: "选择群成员" });
  return { editor, list, requests };
}

test("scrolls a large roster, filters locally, inserts in place and continues typing", async ({ page }) => {
  const { editor, list, requests } = await openGroup(page);
  await page.keyboard.insertText("想请带大家读");
  for (let i = 0; i < 4; i++) await editor.press("ArrowLeft");
  await page.keyboard.insertText("@");
  const selected = list.getByRole("option", { selected: true });
  await expect(selected).toHaveAttribute("aria-setsize", "982");
  await list.hover();
  await page.mouse.wheel(0, 1000);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(500);
  await page.keyboard.type("xn");
  await expect(selected).toHaveAttribute("aria-setsize", "8");
  await expect(selected).toContainText("xianan");
  await expect(selected.locator("mark")).toHaveText(["x", "n"]);
  await expect(selected).toBeInViewport();
  for (let i = 0; i < 5; i++) await editor.press("ArrowDown");
  await expect(selected).toHaveAttribute("aria-posinset", "6");
  expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  for (let i = 0; i < 4; i++) await editor.press("ArrowUp");
  await editor.press("Enter");
  await expect(list).toHaveCount(0);
  await expect(editor).toHaveText("想请@许宁 带大家读");
  await page.keyboard.insertText("来");
  await expect(editor).toHaveText("想请@许宁 来带大家读");
  await page.route("**/api/weibo/send", route => route.fulfill({
    json: { ok: true, accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" },
  }));
  const sent = page.waitForRequest("**/api/weibo/send");
  await editor.press("Enter");
  expect((await sent).postDataJSON()).toMatchObject({ conversationKey: "group:101", text: "想请@许宁 来带大家读" });
  expect(requests).toEqual(["101"]);
});

for (const space of ["", " "]) {
  test(`click, backspace and undo preserve the original separator (${space.length})`, async ({ page }) => {
    const { editor, list } = await openGroup(page);
    await page.keyboard.insertText(space + "正文");
    await editor.press("Home");
    await page.keyboard.insertText("@xuni");
    await list.getByRole("option", { name: "许宁" }).click();
    expect(await editor.textContent()).toBe("@许宁 正文");
    await editor.press("Backspace");
    expect(await editor.textContent()).toBe(space + "正文");
    await editor.evaluate(() => document.execCommand("undo"));
    expect(await editor.textContent()).toBe("@许宁 正文");
  });
}

test("retries with the current query, defers to IME, and isolates groups and DMs", async ({ page }) => {
  const { editor, list, requests } = await openGroup(page, true);
  await page.keyboard.insertText("@");
  await expect(list).toContainText("暂时无法读取群成员");
  await page.keyboard.type("xuni");
  await list.getByRole("button", { name: "重试" }).click();
  await expect(list.getByRole("option")).toHaveCount(1);
  await editor.dispatchEvent("compositionstart");
  await editor.dispatchEvent("keydown", { key: "Enter" });
  await expect(editor).toHaveText("@xuni");
  await editor.dispatchEvent("compositionend");
  await page.keyboard.type("zzz");
  await expect(list).toContainText("没有匹配");
  await editor.press("Enter");
  await expect(editor).toHaveText("@xunizzz");
  await page.getByTestId("conversation-group-202").click();
  await editor.click();
  await page.keyboard.insertText("@");
  await expect(list.getByRole("option")).toHaveAccessibleName("另一群");
  await editor.press("Escape");
  await expect(list).toHaveCount(0);
  await page.getByTestId("conversation-dm-303").click();
  await editor.click();
  await page.keyboard.insertText("@");
  await expect(list).toHaveCount(0);
  expect(requests).toEqual(["101", "101", "202"]);
});

test("resizes at the five-row boundary and preserves manual mentions on quote cancellation", async ({ page }) => {
  const { editor, list } = await openGroup(page);
  const row = page.getByTestId("message-1001");
  await row.hover();
  await row.getByRole("button", { name: "引用回复" }).click();
  await page.keyboard.insertText("@同");
  await expect(list.getByRole("option")).toHaveCount(6);
  expect(await list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await editor.dispatchEvent("compositionstart");
  await page.keyboard.insertText("名");
  await expect(list.getByRole("option")).toHaveCount(6);
  await editor.dispatchEvent("compositionend", { data: "名" });
  await expect(list.getByRole("option")).toHaveCount(5);
  expect(await list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(false);
  await editor.press("Enter");
  await page.getByRole("button", { name: "取消引用" }).click();
  expect(await editor.textContent()).toBe("@同名0 ");
});

for (const scale of [90, 100, 115, 140]) {
  test(`keeps up to five scaled rows above the caret at ${scale}%`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem("weibo-im.display-scale", String(value)), scale);
    await page.setViewportSize({ width: 920, height: 740 });
    const { list, editor } = await openGroup(page);
    await page.keyboard.insertText("带大家读序言可以吗".repeat(3) + " ");
    await page.keyboard.insertText("@");
    await expect(list.getByRole("option").first()).toBeVisible();
    for (const height of [740, 410]) {
      await page.setViewportSize({ width: height === 740 ? 920 : 760, height });
      await expect(list.locator("..")).toBeInViewport({ ratio: 1 });
      const row = (await list.getByRole("option").first().boundingBox())!.height;
      expect(row).toBeCloseTo(48 * scale / 100, 1);
      const count = (await list.boundingBox())!.height / row;
      expect(count).toBeLessThanOrEqual(5.01);
      expect(count).toBeGreaterThanOrEqual(0.99);
      if (height === 740) expect(count).toBeCloseTo(5, 1);
      expect(await list.evaluate(el => el.parentElement!.getBoundingClientRect().bottom <=
        getSelection()!.getRangeAt(0).getBoundingClientRect().top)).toBe(true);
    }
    await editor.press("Escape");
  });
}

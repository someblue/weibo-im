import { expect, test, type Page } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID, SYNTHETIC_MESSAGES_GROUP_101 } from "../fixtures/synthetic-data";

test("keeps the reply with its draft and clears only the automatic mention on cancel", async ({ page }) => {
  await setupDeterministicMocks(page);
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "消息内容" });
  await editor.fill("pending reply");
  const message = SYNTHETIC_MESSAGES_GROUP_101.messages.find(item => !item.isSelf)!;
  const row = page.getByTestId("message-" + message.id);
  await row.hover();
  await row.getByRole("button", { name: "引用回复" }).click();
  await expect(editor).toHaveText(`@${message.sender_screen_name} pending reply`);
  await page.getByTestId("conversation-dm-303").click();
  await expect(page.getByRole("button", { name: "取消引用" })).toHaveCount(0);
  await page.getByTestId("conversation-group-101").click();
  await page.getByRole("button", { name: "取消引用" }).click();
  await expect(editor).toHaveText("pending reply");
});

test("renders reaction icons and counts under their own message with a text fallback", async ({ page }) => {
  const message = SYNTHETIC_MESSAGES_GROUP_101.messages[0];
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101", hasMore: false, nextCursor: null,
    messages: [{ ...message, reactions: [{ name: "good", count: 2 }, { name: "Future reaction", count: 3 }] }],
  } } });
  await page.route("**/api/avatar?url=*face.t.sinajs.cn*", route => route.fulfill({
    contentType: "image/png",
    body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a94AAAAASUVORK5CYII=", "base64"),
  }));
  await page.goto("/");
  const reactions = page.getByTestId("message-" + message.id).getByRole("list", { name: "表情回应" });
  await expect(reactions.getByRole("listitem", { name: "good × 2" }).getByAltText("good")).toBeVisible();
  await expect(reactions.getByRole("listitem", { name: "Future reaction × 3" })).toHaveText("Future reaction3");
});

const names = "太开心 鼓掌 嘻嘻 哈哈 抱一抱 憧憬 哇 666 求饶 打call 彩虹屁 送花花 爱慕 期待 点赞 不愧是你 yeah 比耶 努力 来抱抱 给你小心心 心 good 干杯 赞啊".split(" ");

async function openGroup(page: Page) {
  const messages = SYNTHETIC_MESSAGES_GROUP_101.messages.map((item, index) =>
    ({ ...item, isSelf: index === 2, reactions: [{ name: "鼓掌", count: 1 }] }));
  await setupDeterministicMocks(page, { messagesMap: { "101": { ...SYNTHETIC_MESSAGES_GROUP_101, messages } } });
  const writes: string[] = [];
  const mine = new Set<string>();
  await page.route("**/api/weibo/like", route => {
    const { accountId, conversationKey, messageId, action, name, selected } = route.request().postDataJSON();
    if (action === "choices") return route.fallback();
    writes.push([messageId, name, selected].join("/"));
    if (selected) mine.add(name);
    else mine.delete(name);
    const reactions = names.filter(item => mine.has(item) || item === "鼓掌").map(item => ({
      name: item, selected: mine.has(item), count: Number(mine.has(item)) + Number(item === "鼓掌"),
    }));
    return route.fulfill({ json: { ok: true, accountId, conversationKey, messageId, reactions } });
  });
  await page.goto("/");
  const row = page.getByTestId("message-1003");
  const like = row.getByRole("button", { name: /^(取消)?点赞$/ });
  const picker = page.getByRole("group", { name: "选择表情回应" });
  await expect(like).toHaveAttribute("aria-expanded", "false");
  return { row, like, picker, writes };
}

test("immediate picker, independent quick like, aggregation and capsule undo", async ({ page }) => {
  const { row, like, picker, writes } = await openGroup(page);
  // Freeze browser timers to distinguish immediate opening from any hover delay.
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await like.hover();
  await expect(picker).toBeVisible();
  await page.clock.resume();
  await like.click();
  await expect(picker).toHaveCount(0);
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await like.hover();
  await expect(picker).toHaveCount(0);
  await row.hover();
  await like.hover();
  await expect(picker.getByRole("button", { name: /取消我的赞（快捷点赞）/ })).toHaveAttribute("aria-pressed", "true");
  const clap = picker.getByRole("button", { name: /添加鼓掌/ });
  const rect = (await clap.boundingBox())!;
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2, { steps: 15 });
  await clap.click();
  await expect(picker).toHaveCount(0);
  const chip = row.getByRole("button", { name: "取消我的鼓掌，2 次" });
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  const highlighted = await chip.evaluate(el => getComputedStyle(el).backgroundColor);
  await expect(row.getByRole("listitem")).toHaveCount(2);
  await expect(row).not.toContainText("✓");
  await like.hover();
  await expect(picker).not.toContainText("✓");
  const selected = picker.getByRole("button", { name: /取消我的鼓掌/ });
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  await expect(selected).toHaveCSS("background-color", highlighted);
  await expect(picker.getByRole("button", { name: /添加哈哈/ })).not.toHaveCSS("background-color", highlighted);
  await page.keyboard.press("Escape");
  await chip.click();
  await expect(row.getByRole("button", { name: "添加鼓掌，1 次" })).toHaveAttribute("aria-pressed", "false");
  await like.click();
  await expect(row.getByRole("listitem")).toHaveCount(1);
  await row.getByRole("button", { name: "添加鼓掌，1 次" }).click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  expect(writes).toEqual(["1003/good/true", "1003/鼓掌/true", "1003/鼓掌/false", "1003/good/false", "1003/鼓掌/true"]);
  await page.getByTestId("conversation-dm-303").click();
  await expect(page.getByRole("button", { name: "引用回复" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /点赞/ })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "表情回应" })).toHaveCount(0);
});

test("keyboard opens on good, moves by grid and returns to another sender's shortcut", async ({ page }) => {
  const { picker, writes } = await openGroup(page);
  const like = page.getByTestId("message-1001").getByRole("button", { name: "点赞", exact: true });
  await like.focus();
  await page.keyboard.press("ArrowDown");
  await expect(picker.getByRole("button", { name: /快捷点赞/ })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(picker.getByRole("button", { name: /比耶/ })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  await expect(picker).toHaveCount(0);
  await expect(like).toBeFocused();
  await expect.poll(() => writes).toEqual(["1001/努力/true"]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(like).toBeFocused();
  await expect(picker).toHaveCount(0);
});

for (const scale of [90, 100, 115, 140]) {
  test(`25 decoded icons fit five rows at ${scale}% near each window edge`, async ({ page }) => {
    await page.setViewportSize({ width: 840, height: 560 });
    await page.addInitScript(percent => localStorage.setItem("weibo-im.display-scale", String(percent)), scale);
    await page.emulateMedia({ reducedMotion: scale === 140 ? "reduce" : "no-preference" });
    const { like, picker } = await openGroup(page);
    for (const [x, y] of [[2, 2], [802, 2], [2, 522], [802, 522]]) {
      await like.evaluate((button, [left, top]) => Object.assign(button.style,
        { position: "fixed", zIndex: "40", left: left + "px", top: top + "px" }), [x, y]);
      await like.hover();
      const images = picker.locator("img");
      await expect(images).toHaveCount(25);
      expect(await images.evaluateAll(items => items.map(item => item.getAttribute("alt")))).toEqual(names);
      await expect.poll(() => images.evaluateAll(items => items.every(item => (item as HTMLImageElement).naturalWidth > 0))).toBe(true);
      const grid = picker.locator(":scope > div");
      if (scale === 140) await expect(grid).toHaveCSS("animation-name", "none");
      else await expect(grid).not.toHaveCSS("animation-name", "none");
      await grid.evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished)); });
      const cells = await picker.getByRole("button").evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
      expect(new Set(cells.map(cell => cell.x)).size).toBe(5);
      expect(new Set(cells.map(cell => cell.y)).size).toBe(5);
      expect(cells.every(cell => cell.left >= 0 && cell.top >= 0 && cell.right <= 840 && cell.bottom <= 560)).toBe(true);
      expect((await images.first().boundingBox())!.width).toBeCloseTo(24 * scale / 100, 0);
      await page.keyboard.press("Escape");
      await expect(picker).toHaveCount(0);
    }
  });
}

test("all 25 selected capsules wrap, and cancelling one preserves the other two likes", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 560 });
  const { row, picker, like } = await openGroup(page);
  const all = names.map(name => ({ name, count: 2, selected: true }));
  await page.route("**/api/weibo/like", route => {
    const { accountId, conversationKey, messageId, name, selected } = route.request().postDataJSON();
    const reactions = all.map(item => item.name === name && !selected ? { name, count: 1 } : item);
    return route.fulfill({ json: { ok: true, accountId, conversationKey, messageId, reactions } });
  });
  await like.click();
  const chips = row.getByRole("list", { name: "表情回应" });
  await expect(chips.getByRole("button", { pressed: true })).toHaveCount(25);
  expect(await chips.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  // The new rows of capsules can move the shortcut out of view without blurring it.
  await like.scrollIntoViewIfNeeded();
  await expect(like).toBeInViewport();
  await like.press("ArrowDown");
  await expect(picker.getByRole("button", { pressed: true })).toHaveCount(25);
  await picker.getByRole("button", { name: "取消我的点赞，2 次" }).click();
  await expect(picker).toHaveCount(0);
  await expect(chips.getByRole("button", { pressed: true })).toHaveCount(24);
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await expect(chips.getByRole("button", { name: "取消我的赞啊，2 次" })).toBeVisible();
});

test("a failed response keeps confirmed reactions, refresh is read-only and the draft survives", async ({ page }) => {
  const { like, row, picker } = await openGroup(page);
  const editor = page.getByRole("textbox", { name: "消息内容" });
  await editor.fill("保留草稿");
  const actions: string[] = [];
  await page.route("**/api/weibo/like", route => {
    const { action, accountId, conversationKey, messageId } = route.request().postDataJSON();
    actions.push(action);
    if (action !== "refresh") return route.fulfill({ status: 502, json: { ok: false } });
    return route.fulfill({ json: { ok: true, accountId, conversationKey, messageId, reactions: [] } });
  });
  await like.hover();
  await picker.getByRole("button", { name: /添加鼓掌/ }).click();
  await expect(row.getByRole("alert")).toContainText("回应未确认");
  await expect(row.getByRole("button", { name: "添加鼓掌，1 次" })).toHaveAttribute("aria-pressed", "false");
  await row.getByRole("button", { name: "刷新" }).click();
  await expect(row.getByRole("alert")).toHaveCount(0);
  await expect(row.getByRole("listitem")).toHaveCount(0);
  expect(actions).toEqual(["toggle", "refresh"]);
  await expect(editor).toHaveText("保留草稿");
});

test("an early hover opens in place and a second group reuses the account list", async ({ page }) => {
  await setupDeterministicMocks(page);
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  await page.route("**/api/weibo/like", async route => {
    requests++;
    await delayed;
    await route.fallback();
  });
  await page.goto("/");
  const row = page.getByTestId("message-1003");
  await row.getByRole("button", { name: "选择表情回应" }).hover();
  await expect(page.getByText("正在加载表情…")).toBeVisible();
  release();
  const panel = page.getByRole("group", { name: "选择表情回应" });
  await expect(panel.getByRole("button")).toHaveCount(25);
  await page.getByTestId("conversation-group-202").click();
  await expect(panel).toHaveCount(0);
  await page.getByTestId("message-2001").getByRole("button", { name: "点赞" }).hover();
  await expect(panel.getByRole("button")).toHaveCount(25);
  expect(requests).toBe(1);
});

for (const manual of [true, false]) {
  test(`configuration failure offers recovery by ${manual ? "button" : "automatic retry"}`, async ({ page }) => {
    await setupDeterministicMocks(page);
    let requests = 0;
    await page.route("**/api/weibo/like", route => ++requests === 1
      ? route.fulfill({ status: 502, json: { ok: false } }) : route.fallback());
    await page.goto("/");
    await page.getByTestId("message-1003").getByRole("button", { name: "选择表情回应" }).hover();
    const panel = page.getByRole("group", { name: "选择表情回应" });
    await expect(panel).toContainText("表情加载失败");
    if (manual) await panel.getByRole("button", { name: "重试" }).click();
    await expect(panel.getByRole("button")).toHaveCount(25);
    expect(requests).toBe(2);
  });
}

for (const [kind, extra] of Object.entries({
  text: { content: "普通文字" },
  reminder: { content: "@成员 谢谢", groupNotice: "特别提醒", quote: { sender: "成员", text: "[图片]" } },
  image: { media_type: 1, imageUrl: "https://wx1.sinaimg.cn/large/test.png" },
  video: { media_type: 10, fids: ["421"] },
  file: { media_type: 5, fids: ["422"] },
})) {
  test(`${kind} keeps reactions on hover and out of the context menu`, async ({ page }) => {
    const base = SYNTHETIC_MESSAGES_GROUP_101;
    const message = { ...base.messages[0], ...extra };
    await setupDeterministicMocks(page, { messagesMap: { "101": { ...base, messages: [message], hasMore: false } } });
    const writes: string[] = [];
    await page.route("**/api/weibo/like", route => {
      const { accountId, conversationKey, messageId, action, name, selected } = route.request().postDataJSON();
      if (action === "choices") return route.fallback();
      writes.push([messageId, name, selected].join("/"));
      const reactions = selected ? [{ name, selected, count: 1 }] : [];
      return route.fulfill({ json: { ok: true, accountId, conversationKey, messageId, reactions } });
    });
    await page.goto("/");
    const row = page.getByTestId("message-" + message.id);
    const bubble = row.locator('[data-slot="message-bubble"]');
    const target = kind === "image" ? bubble.getByRole("button").first() :
      kind === "video" ? bubble.getByRole("button", { name: "播放视频" }) :
      kind === "file" ? bubble.locator('[data-slot="message-file"]') : bubble;
    await target.click({ button: "right" });
    const menu = page.getByRole("menu", { name: kind === "image" ? "图片操作" : "消息操作" });
    await expect(menu.getByRole("menuitem", { name: "收藏", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "表态" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    await row.getByRole("button", { name: "点赞", exact: true }).hover();
    const picker = page.getByRole("group", { name: "选择表情回应" });
    await expect(picker.getByRole("button")).toHaveCount(25);
    await picker.getByRole("button", { name: /添加鼓掌/ }).click();
    await expect(picker).toHaveCount(0);
    await row.getByRole("button", { name: "取消我的鼓掌，1 次" }).click();
    await expect(row.getByRole("list", { name: "表情回应" })).toHaveCount(0);
    expect(writes).toEqual([message.id + "/鼓掌/true", message.id + "/鼓掌/false"]);
  });
}

test("the shortcut stays within the visible part of a tall bubble", async ({ page }) => {
  const base = SYNTHETIC_MESSAGES_GROUP_101;
  const message = { ...base.messages[2], content: "很长的消息\n".repeat(220) };
  await setupDeterministicMocks(page, { messagesMap: { "101": { ...base, messages: [message], hasMore: false } } });
  await page.goto("/");
  const stream = page.getByRole("log");
  const like = page.getByTestId("message-1003").getByRole("button", { name: "点赞" });
  await expect(like).toHaveCount(1);
  await expect.poll(() => stream.evaluate(el => el.scrollHeight / el.clientHeight)).toBeGreaterThan(3);
  for (const ratio of [0, 0.5, 1]) {
    await stream.evaluate((el, fraction) => { el.scrollTop = fraction * (el.scrollHeight - el.clientHeight); }, ratio);
    await expect(like).toBeInViewport({ ratio: 1 });
  }
});

test("summary and recalled archive have no writable reaction controls", async ({ page }) => {
  const base = SYNTHETIC_MESSAGES_GROUP_101;
  const messages = base.messages.map((item, index) => ({ ...item, reactions: [{ name: "good", count: 1 }],
    ...(index === 0 ? { summaryOnly: true } : index === 1 ? { kind: "recalled", hasRecallArchive: true } : { kind: "system-notice" }) }));
  await setupDeterministicMocks(page, { messagesMap: { "101": { ...base, messages } } });
  await page.goto("/");
  await expect(page.getByTestId("message-1002").getByRole("list", { name: "表情回应" })).toBeVisible();
  for (const message of messages) {
    const row = page.getByTestId("message-" + message.id);
    await expect(row).toBeVisible();
    await expect(row.getByRole("button", { name: /点赞|选择表情回应/ })).toHaveCount(0);
  }
});

test("a late list cannot reopen a dismissed panel or follow the user into a DM", async ({ page }) => {
  await setupDeterministicMocks(page);
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/weibo/like", async route => {
    await delayed;
    await route.fallback();
  });
  await page.goto("/");
  const row = page.getByTestId("message-1003");
  const loading = row.getByRole("button", { name: "选择表情回应" });
  await loading.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByText("正在加载表情…")).toBeVisible();
  await page.keyboard.press("Escape");
  release();
  await expect(row.getByRole("button", { name: "点赞" })).toHaveAttribute("aria-expanded", "false");
  await page.getByTestId("conversation-dm-303").click();
  await page.getByTestId("message-3001").locator('[data-slot="message-bubble"]').click({ button: "right" });
  await expect(page.getByRole("menu", { name: "消息操作" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "表态" })).toHaveCount(0);
});

test("renewing the account list preserves the focused expression", async ({ page }) => {
  await page.clock.install();
  const { like, picker } = await openGroup(page);
  await like.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  const cell = picker.getByRole("button", { name: /比耶/ });
  await expect(cell).toBeFocused();
  const renewal = page.waitForResponse(response => response.url().endsWith("/api/weibo/like") &&
    response.request().postDataJSON().action === "choices");
  await page.clock.fastForward(301_000);
  await renewal;
  await expect(cell).toBeFocused();
});

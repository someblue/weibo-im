import { expect, test, type Page } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID, SYNTHETIC_CONTACTS_RESPONSE } from "../fixtures/synthetic-data";

const msg = (id: number, text: string, sender = "Alex") => ({
  id: String(id), text, content: text, sender_screen_name: sender, time: 1700000000 + id,
});
const reply = { ...msg(501, "reply"), quote: { id: "80", text: "original", sender: "" } };
const envelope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };

test("emoticons survive previews and the last quote returns to the reply", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 560 });
  const marker = "[/ee8194.png]";
  const retired = "[/retired.png]";
  const original = msg(500, `Survey\n${marker} https://example.org/a ${retired}`);
  const last = { ...msg(501, "Reply " + marker), quote: { id: original.id, text: original.text, sender: "Alex" } };
  const contacts = SYNTHETIC_CONTACTS_RESPONSE.contacts.map(contact => contact.user.id !== "101" ? contact : {
    ...contact, message: last, unread_count: 0,
  });
  await setupDeterministicMocks(page, {
    contactsResponse: { ...SYNTHETIC_CONTACTS_RESPONSE, contacts },
    messagesMap: { "101": { ...envelope, hasMore: false, nextCursor: null, messages: [
      ...Array.from({ length: 20 }, (_, i) => msg(450 + i, "Earlier message " + i)), original, last,
    ] } },
  });
  await page.route("**/api/avatar?url=*retired.png", route => route.fulfill({ status: 404 }));
  await page.goto("/");

  const body = page.getByTestId("message-500");
  const quote = page.getByTestId("message-501").getByTitle("定位原消息");
  const source = await body.getByAltText(marker).getAttribute("src");
  expect(source).toContain("ee8194.png");
  await expect(body.getByRole("link")).toHaveAttribute("href", "https://example.org/a");
  await expect(page.getByTestId("conversation-group-101").getByAltText(marker)).toHaveAttribute("src", source!);
  await expect(quote.getByAltText(marker)).toHaveAttribute("src", source!);
  await expect(quote.getByRole("link")).toHaveCount(0);

  await body.hover();
  await body.getByRole("button", { name: "引用回复" }).click();
  const draft = page.getByRole("form", { name: "撰写消息" });
  await expect(draft.getByAltText(marker)).toHaveAttribute("src", source!);
  await expect(draft.getByRole("link")).toHaveCount(0);
  await draft.getByRole("button", { name: "取消引用" }).click();

  await page.getByTestId("message-search-toggle").click();
  const input = page.getByTestId("message-search-input");
  await input.fill("survey");
  const result = page.getByTestId("message-search-result");
  await expect(result.locator("mark")).toHaveText("Survey");
  await expect(result.getByAltText(marker)).toHaveAttribute("src", source!);
  await expect(result).toContainText(retired);
  await expect(result.getByRole("link")).toHaveCount(0);
  await input.fill("8194");
  await expect(result).toHaveCount(2);
  await expect(result.last().locator("mark").getByAltText(marker)).toHaveAttribute("src", source!);
  await result.last().focus();
  await page.keyboard.press("Enter");
  await expect(body.locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
  await page.keyboard.press("Escape");

  await quote.click();
  const back = page.getByRole("button", { name: "返回引用处" });
  const latest = page.getByRole("button", { name: "回到最新" });
  await expect(back).toBeVisible();
  await quote.click({ trial: true });
  await back.click();
  await expect(page.getByTestId("message-501").locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
  await latest.click();
  await expect(back).toHaveCount(0);
  await expect(latest).toHaveCount(0);
  await expect(quote).toBeInViewport();
});

for (const viewport of [{ width: 1080, height: 720 }, { width: 840, height: 560 }]) {
  test(`floating quote controls preserve reading space and position at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const original = { ...msg(80, "A · Meet at the library at 10"), isSelf: true };
    const response = {
      ...msg(100, "B · See you there"), isSelf: true,
      quote: { id: original.id, text: original.text, sender: "Alex" },
    };
    const messages = Array.from({ length: 44 }, (_, i) => {
      const id = i + 70;
      if (id === 80) return original;
      if (id === 100) return response;
      return { ...msg(id, "Reading group · " + id), isSelf: true };
    });
    const contacts = SYNTHETIC_CONTACTS_RESPONSE.contacts.map(contact =>
      ({ ...contact, unread_count: 0 }));
    await setupDeterministicMocks(page, {
      contactsResponse: { ...SYNTHETIC_CONTACTS_RESPONSE, contacts },
      messagesMap: { "101": { ...envelope, messages, hasMore: false, nextCursor: null } },
    });
    await page.goto("/");
    const log = page.getByRole("log");
    const back = page.getByRole("button", { name: "返回引用处" });
    const latest = page.getByRole("button", { name: "回到最新" });
    const origin = page.getByTestId("message-100");
    const target = page.getByTestId("message-80");
    const end = page.getByTestId("message-113");
    await expect(end).toBeInViewport();
    await expect(latest).toHaveCount(0);
    const bounds = (await log.boundingBox())!;
    await origin.evaluate(el => el.scrollIntoView({ block: "center" }));
    await expect(latest).toBeVisible();
    const y = (await origin.boundingBox())!.y;
    await origin.getByTitle("定位原消息").click();
    await expect(target.locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
    await expect(target.locator('[data-slot="message-bubble"]')).not.toBeFocused();
    await expect(target).toBeInViewport();
    await expect(back).toBeVisible();
    expect(await log.boundingBox()).toEqual(bounds);
    const upper = (await back.boundingBox())!;
    const lower = (await latest.boundingBox())!;
    expect(upper.y + upper.height).toBeCloseTo(bounds.y + bounds.height - 60, 0);
    for (const button of [upper, lower]) {
      expect(button.x + button.width).toBeCloseTo(bounds.x + bounds.width - 24, 0);
    }
    expect(lower.y + lower.height).toBeCloseTo(bounds.y + bounds.height - 16, 0);
    await back.click();
    await expect(origin.locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
    await expect.poll(async () => (await origin.boundingBox())!.y).toBeCloseTo(y, 0);
    await expect(back).toHaveCount(0);
    await latest.click();
    await expect(end).toBeInViewport();
    await expect(latest).toHaveCount(0);
    await expect.poll(() => log.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(1);
    expect(await log.boundingBox()).toEqual(bounds);

    await test.step("keyboard focus follows the destination without changing the tab order", async () => {
      const body = target.locator('[data-slot="message-bubble"]');
      const quote = origin.getByTitle("定位原消息");
      await origin.evaluate(el => el.scrollIntoView({ block: "center" }));
      await origin.locator('[data-slot="message-bubble"]').focus();
      await page.keyboard.press("Tab");
      await expect(quote).toBeFocused();
      const start = (await origin.boundingBox())!.y;
      await page.keyboard.press("Enter");
      await expect(body).toBeFocused();
      await expect(log.locator(".ring-highlight")).toHaveCount(1);
      const scroll = await log.evaluate(el => el.scrollTop);
      await page.keyboard.press("Tab");
      await expect(target.getByTitle("引用回复")).toBeFocused();
      await expect(target).toBeInViewport();
      expect(await log.evaluate(el => el.scrollTop)).toBe(scroll);
      await page.keyboard.press("Shift+Tab");
      await expect(body).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(page.getByTestId("message-79").getByTitle("点赞")).toBeFocused();
      await end.getByTitle("点赞").focus();
      await page.keyboard.press("Tab");
      await expect(back).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(quote).toBeFocused();
      expect((await origin.boundingBox())!.y).toBeCloseTo(start, 0);
      await page.keyboard.press("Tab");
      await expect(origin.getByTitle("引用回复")).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(quote).toBeFocused();
      await end.getByTitle("点赞").evaluate(el => el.focus({ preventScroll: true }));
      await page.keyboard.press("Tab");
      await expect(latest).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(end.locator('[data-slot="message-bubble"]')).toBeFocused();
      await expect(latest).toHaveCount(0);
      expect(await log.boundingBox()).toEqual(bounds);
      expect(await log.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(1);
    });
  });
}

test("keyboard readers can inspect a long draft quote, dismiss it and resume editing", async ({ page }) => {
  const lines = Array.from({ length: 24 }, (_, i) => "Line " + (i + 1));
  const original = msg(500, lines.join("\n") + "\n[/ee8194.png]");
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...envelope, messages: [original], hasMore: false, nextCursor: null,
  } } });
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "消息内容" });
  await editor.fill("Unfinished reply");
  const row = page.getByTestId("message-500");
  await row.hover();
  await row.getByRole("button", { name: "引用回复" }).click();
  await expect(editor).toBeFocused();
  const cancel = page.getByRole("button", { name: "取消引用" });
  const preview = page.getByRole("button", { name: "回复 Alex · 查看引用全文" });
  await page.keyboard.press("Shift+Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(preview).toBeFocused();
  await expect(preview).toHaveCSS("outline-style", "solid");
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toBeVisible();
  await expect(preview).toHaveAttribute("aria-describedby", (await tooltip.getAttribute("id"))!);
  await expect(tooltip).toContainText("Line 24");
  const whale = tooltip.getByAltText("[/ee8194.png]");
  await expect(whale).not.toBeInViewport();
  for (let i = 0; i < 4; i++) await page.keyboard.press("PageDown");
  await expect(whale).toBeInViewport();
  await expect(preview).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
  await expect(preview).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(tooltip).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(preview).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText("Unfinished reply");
});

async function timeline(page: Page, target = msg(80, "original")) {
  await page.route("**/api/weibo/timeline?*", route => {
    const params = new URL(route.request().url()).searchParams;
    const direction = params.get("direction");
    const anchor = Number(params.get("messageId"));
    const start = direction === "newer" ? anchor : anchor - 24;
    const end = direction === "older" ? anchor : anchor + 24;
    const messages = Array.from({ length: end - start + 1 }, (_, i) =>
      start + i === 80 ? target : msg(start + i, "neighbor " + (start + i)));
    return route.fulfill({ json: { ...envelope, ok: true, page: {
      messages, older: String(start), newer: String(end),
    } } });
  });
}

for (const recovered of [false, true]) {
  test(`filtered summary target when history ${recovered ? "recovers a full row" : "still has only a summary"}`, async ({ page }) => {
    const summary = { ...msg(80, "original"), summaryOnly: true };
    const contacts = SYNTHETIC_CONTACTS_RESPONSE.contacts.map(contact => ({
      ...contact, bannerFilter: { enabled: true, keys: ["known:receipt"] },
    }));
    await setupDeterministicMocks(page, {
      contactsResponse: { ...SYNTHETIC_CONTACTS_RESPONSE, contacts },
      messagesMap: { "101": { ...envelope, messages: [summary, reply], hasMore: false, nextCursor: null } },
    });
    await timeline(page);
    const probes: string[] = [];
    await page.route("**/api/weibo/quote-record?*", route => {
      const params = new URL(route.request().url()).searchParams;
      probes.push(params.get("messageId") + ":" + params.get("upstream"));
      const target = params.get("upstream") === "true" && recovered ? msg(80, "original") : summary;
      return route.fulfill({ json: { ok: true, ...envelope, messages: [target] } });
    });
    await page.goto("/");
    const bubble = page.getByTestId("message-501");
    await expect(page.getByTestId("message-80")).toHaveCount(0);
    await bubble.getByRole("button", { name: "original" }).click();
    if (recovered) {
      await expect(page.getByTestId("message-80").locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
      await expect(page.getByTestId("message-80")).toBeInViewport();
    } else {
      await expect(bubble.getByText("无法定位原消息")).toBeVisible();
      await expect(page.getByTestId("message-80")).toHaveCount(0);
    }
    expect(probes).toEqual(["80:false", "80:true"]);
    await expect(page.getByText("查看原因")).toHaveCount(0);
  });
}

test("one quote scroll keeps the original anchor through two short pages", async ({ page }) => {
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...envelope, messages: [reply], hasMore: false, nextCursor: null,
  } } });
  await timeline(page);
  await page.route("**/api/weibo/quote-record?*", route => route.fulfill({ json: {
    ...envelope, ok: true, messages: [msg(80, "original")],
  } }));
  await page.route("**/api/weibo/timeline?*", route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("direction") !== "older") return route.fallback();
    const cursor = Number(params.get("messageId"));
    const first = cursor === 56 ? 55 : 47;
    return route.fulfill({ json: { ...envelope, ok: true, page: {
      messages: Array.from({ length: cursor - first + 1 }, (_, i) => msg(first + i, "neighbor " + (first + i), "Other")),
      older: first === 55 ? "55" : null, newer: String(cursor),
    } } });
  });
  await page.goto("/");
  await page.getByTestId("message-501").getByRole("button", { name: "original" }).click();
  await expect(page.getByTestId("message-80")).toBeInViewport();
  const before = await page.getByRole("log").evaluate(el => {
    el.scrollTop = 0;
    const y = el.querySelector('[data-testid="message-56"]')!.getBoundingClientRect().top;
    el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -240 }));
    return y;
  });
  await expect(page.getByTestId("message-47")).toBeAttached();
  expect(Math.abs((await page.getByTestId("message-56").boundingBox())!.y - before)).toBeLessThan(2);
});

test("automatic older pages after a quote retain the reader on failure and retry the same cursor", async ({ page }) => {
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...envelope, messages: [reply], hasMore: false, nextCursor: null,
  } } });
  await timeline(page);
  const calls: string[] = [];
  await page.route("**/api/weibo/quote-record?*", route => route.fulfill({ json: {
    ...envelope, ok: true, messages: [msg(80, "original")],
  } }));
  await page.route("**/api/weibo/timeline?*", route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("direction") !== "older") return route.fallback();
    calls.push(params.get("messageId")!);
    if (calls.length === 1) return route.fulfill({ status: 503, json: { ok: false } });
    return route.fallback();
  });
  await page.goto("/");
  await page.getByTestId("message-501").getByRole("button", { name: "original" }).click();
  await expect(page.getByTestId("message-80")).toBeInViewport();
  const up = () => page.getByRole("log").evaluate(el => {
    el.scrollTop = 0;
    el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -200 }));
  });
  await up();
  const retry = page.getByRole("button", { name: "重试", exact: true });
  await expect(retry).toBeVisible();
  await up();
  await expect(page.getByTestId("message-56")).toBeInViewport();
  expect(calls).toEqual(["56"]);
  await retry.click();
  await expect(page.getByTestId("message-55")).toBeAttached();
  expect(calls).toEqual(["56", "56"]);
  await expect(retry).toHaveCount(0);
  await page.getByRole("button", { name: "返回引用处" }).click();
  await expect(page.getByTestId("message-501")).toBeInViewport();
});

test("returning to latest keeps an exact source between two already loaded messages searchable", async ({ page }) => {
  const source = msg(80, "restored source");
  const older = Array.from({ length: 21 }, (_, i) => msg(70 + i, "older")).filter(m => m.id !== source.id);
  const latest = Array.from({ length: 19 }, (_, i) => msg(91 + i, "latest"));
  const { saveMessages } = await setupDeterministicMocks(page, {
    messagesMap: { "101": { ...envelope, messages: [...latest, reply], hasMore: true, nextCursor: "91" } },
    historyMessagesMap: { "101": { ...envelope, messages: older, hasMore: false, nextCursor: "70" } },
  });
  await timeline(page, source);
  await page.route("**/api/weibo/quote-record?*", route => {
    const messages = new URL(route.request().url()).searchParams.get("upstream") === "true" ? [source] : [];
    saveMessages(envelope.conversationKey, messages);
    return route.fulfill({ json: { ...envelope, ok: true, messages } });
  });
  await page.goto("/");
  const target = page.getByTestId("message-80");
  await expect(page.getByTestId("message-501")).toBeInViewport();
  await page.getByRole("log").evaluate(element => { element.scrollTop = 0; });
  await expect(page.getByTestId("message-79")).toHaveCount(1);
  await expect(page.getByTestId("message-81")).toHaveCount(1);
  await expect(target).toHaveCount(0);
  await page.getByTestId("message-501").getByTitle("定位原消息").click();
  await expect(target).toBeInViewport();
  await page.getByRole("button", { name: "回到最新" }).click();
  await expect(page.getByTestId("message-501")).toBeInViewport();
  await expect(target).toHaveCount(1);
  await expect(page.getByTestId("message-56")).toHaveCount(0);
  await page.getByTestId("message-search-toggle").click();
  await page.getByTestId("message-search-input").fill(source.content);
  await expect(page.getByTestId("message-search-result")).toHaveCount(1);
});

test("a protocol reference loads the exact source past identical messages and scrolls it into view", async ({ page }) => {
  const messages = Array.from({ length: 245 }, (_, index) => msg(200 + index, "filler"));
  await setupDeterministicMocks(page, {
    messagesMap: { "101": { ...envelope, messages: [...messages, msg(490, "original"), reply], hasMore: true, nextCursor: "200" } },
    historyMessagesMap: { "101": { ...envelope, messages: [msg(80, "original")], hasMore: false, nextCursor: "80" } },
  });
  await timeline(page);
  await page.route("**/api/weibo/quote-record?*", route => {
    const params = new URL(route.request().url()).searchParams;
    const found = params.get("messageId") === "80" && params.get("upstream") === "true";
    return route.fulfill({ json: { ok: true, ...envelope, messages: found ? [msg(80, "original")] : [] } });
  });
  await page.goto("/");
  await page.getByTestId("message-501").getByRole("button", { name: "original" }).click();
  const target = page.getByTestId("message-80");
  await expect(target).toBeInViewport();
  await expect(target.locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
  await expect(page.getByTestId("message-79")).toBeInViewport();
  await expect(page.getByTestId("message-81")).toBeInViewport();
  await expect(page.getByTestId("message-501")).toHaveCount(0);
  await page.getByRole("button", { name: "回到最新" }).click();
  await expect(page.getByTestId("message-501")).toBeInViewport();
  await page.getByTestId("message-490").evaluate(row => { row.style.paddingTop = "180px"; });
  await expect.poll(() => page.getByRole("log").evaluate(e => e.scrollHeight - e.scrollTop - e.clientHeight)).toBeLessThan(2);
  await expect(page.getByTestId("message-80")).toHaveCount(0);
});

test("an unresolved excerpt does not auto-select a local match", async ({ page }) => {
  const unlinked = { ...reply, quote: { text: "original", sender: "Alex" } };
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...envelope, messages: [msg(80, "original", "Bob"), msg(92, "original", "Alex"), unlinked],
    hasMore: false, nextCursor: null,
  } } });
  const probes: string[] = [];
  await page.route("**/api/weibo/quote-record?*", route => {
    const params = new URL(route.request().url()).searchParams;
    probes.push(params.get("messageId") + ":" + params.get("upstream"));
    return route.fulfill({ json: { ok: true, ...envelope, messages: [msg(92, "original", "Alex"), unlinked] } });
  });
  await page.goto("/");
  await expect(page.getByTestId("message-92")).toBeInViewport();
  await page.getByTestId("message-501").getByRole("button", { name: /original/ }).click();
  await expect(page.getByText("无法定位原消息")).toBeVisible();
  expect(probes).toEqual(["501:false", "501:true"]);
  await expect(page.getByText("查看原因")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator('[data-slot="message-bubble"].ring-highlight')).toHaveCount(0);
});

test("missing relation can be recovered after a retry and a cancelled request cannot jump", async ({ page }) => {
  const old = { ...reply, quote: { text: "original", sender: "" } };
  await setupDeterministicMocks(page, { messagesMap: { "101": { ...envelope,
    messages: [msg(80, "original"), msg(92, "original"), old], hasMore: false, nextCursor: null } } });
  let attempt = 0;
  let resume!: () => void;
  const delayed = new Promise<void>(resolve => { resume = resolve; });
  await page.route("**/api/weibo/quote-record?*", async route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("messageId")).toBe("501");
    if (params.get("upstream") === "false") {
      return route.fulfill({ json: { ...envelope, ok: true, messages: [old] } });
    }
    attempt++;
    if (attempt === 1) await delayed;
    if (attempt === 2) return route.fulfill({ status: 503, json: { error: { message: "temporary" } } });
    return route.fulfill({ json: { ...envelope, ok: true, messages: [reply] } });
  });
  await page.goto("/");
  const bubble = page.getByTestId("message-501");
  const button = bubble.getByRole("button", { name: "original" });
  await button.click();
  await expect(bubble.getByText("正在查找更早的聊天记录…")).toBeVisible();
  await bubble.getByRole("button", { name: "取消", exact: true }).click();
  resume();
  await expect(page.locator(".ring-highlight")).toHaveCount(0);
  await button.click();
  await expect(bubble.getByText("聊天记录加载失败")).toBeVisible();
  await expect(page.getByText("查看原因")).toHaveCount(0);
  await bubble.getByRole("button", { name: "重试" }).click();
  await expect(page.getByTestId("message-80").locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
  await expect(page.getByTestId("message-92").locator('[data-slot="message-bubble"]')).not.toHaveClass(/ring-highlight/);
  await expect(page.getByText("查看原因")).toHaveCount(0);
});

test("keyboard navigation to the latest notice skips its copy error", async ({ page }) => {
  const messages = Array.from({ length: 40 }, (_, i) => msg(i + 1, "Earlier " + i));
  const notice = { ...msg(41, "Notice"), sub_type: 101 };
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...envelope, messages: [...messages, notice], hasMore: false, nextCursor: null,
  } } });
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: () => Promise.reject(new Error("unavailable")) },
  }));
  await page.goto("/");
  const last = page.getByTestId("message-41");
  await last.click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制消息文字" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "复制失败" })).toBeVisible();
  await page.getByRole("log").evaluate(el => { el.scrollTop = 0; });
  await page.getByRole("button", { name: "回到最新" }).press("Enter");
  await expect(last).toBeInViewport();
  await expect.poll(() => last.evaluate(el => el.parentElement === document.activeElement)).toBe(true);
});

test("keyboard retry into an unloaded interval and return restore the correct controls", async ({ page }) => {
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...envelope, messages: [reply], hasMore: false, nextCursor: null,
  } } });
  await timeline(page);
  let failed = false;
  await page.route("**/api/weibo/quote-record?*", route => {
    if (!failed) {
      failed = true;
      return route.fulfill({ status: 503, json: { error: { message: "temporary" } } });
    }
    return route.fulfill({ json: { ...envelope, ok: true, messages: [msg(80, "original")] } });
  });
  await page.goto("/");
  const trigger = page.getByTestId("message-501").getByTitle("定位原消息");
  await trigger.press("Enter");
  const retry = page.getByRole("button", { name: "重试", exact: true });
  await expect(retry).toBeVisible();
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(retry).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("message-80").locator('[data-slot="message-bubble"]')).toBeFocused();
  await page.getByRole("button", { name: "返回引用处" }).press("Enter");
  await expect(trigger).toBeFocused();
});

for (const action of ["move focus", "cancel", "switch conversations"] as const) {
  test(`a delayed keyboard lookup cannot steal focus after ${action}`, async ({ page }) => {
    const old = { ...reply, quote: { text: "original", sender: "" } };
    await setupDeterministicMocks(page, { messagesMap: { "101": {
      ...envelope, messages: [msg(80, "original"), old], hasMore: false, nextCursor: null,
    } } });
    let resume!: () => void;
    const pending = new Promise<void>(resolve => { resume = resolve; });
    let finished!: () => void;
    const settled = new Promise<void>(resolve => { finished = resolve; });
    await page.route("**/api/weibo/quote-record?*", async route => {
      if (new URL(route.request().url()).searchParams.get("upstream") === "false") {
        return route.fulfill({ json: { ...envelope, ok: true, messages: [old] } });
      }
      await pending;
      try {
        await route.fulfill({ json: { ...envelope, ok: true,
          ...(action === "move focus" ? { messages: [reply] } : { messages: [old], ...explanation, rawText: "「original」\n- - - - - - - - - - - - - - -\nreply" }) } });
      } finally {
        finished();
      }
    });
    await page.goto("/");
    const trigger = page.getByTestId("message-501").getByTitle("定位原消息");
    await trigger.press("Enter");
    const cancel = page.getByRole("button", { name: "取消", exact: true });
    await expect(cancel).toBeVisible();
    if (action === "cancel") {
      await cancel.press("Enter");
      await expect(trigger).toBeFocused();
    }
    if (action === "switch conversations") {
      await page.getByTestId("conversation-group-202").click();
      await expect(trigger).toHaveCount(0);
    }
    const search = page.getByTestId("message-search-toggle");
    await search.focus();
    resume();
    await settled;
    await expect(page.getByText("查看原因")).toHaveCount(0);
    if (action === "move focus") {
      await expect(page.getByTestId("message-80").locator(".ring-highlight")).toBeVisible();
    } else {
      await expect(page.locator(".ring-highlight")).toHaveCount(0);
    }
    await expect(search).toBeFocused();
  });
}

test("a unique long excerpt jumps once without making the inferred relationship permanent", async ({ page }) => {
  const text = "The mountain railway reopens next Thursday";
  const parent = msg(80, text);
  const old = { ...reply, quote: { sender: "Alex", text } };
  const messages = Array.from({ length: 240 }, (_, i) => msg(200 + i, "filler"));
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...envelope, messages: [...messages, old], hasMore: false, nextCursor: null,
  } } });
  await timeline(page, parent);
  let lookups = 0;
  await page.route("**/api/weibo/quote-record?*", route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("messageId")).toBe("501");
    expect(params.get("resolveReply")).toBe("true");
    const unique = params.get("upstream") === "true" && ++lookups === 1;
    return route.fulfill({ json: { ...envelope, ok: true, messages: [old, parent],
      ...(unique ? { inferredSourceId: parent.id } : {}) } });
  });
  await page.goto("/");
  const button = page.getByTestId("message-501").getByRole("button", { name: /mountain railway/ });
  const previousTop = (await page.getByTestId("message-501").boundingBox())!.y;
  await button.click();
  const target = page.getByTestId("message-80");
  await expect(target).toBeInViewport();
  await expect(target.locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
  await expect(page.getByTestId("message-79")).toBeVisible();
  await expect(page.getByTestId("message-81")).toBeVisible();
  await expect(page.getByTestId("message-200")).toHaveCount(0);
  await expect(page.getByText("查看原因")).toHaveCount(0);
  await page.getByRole("log").evaluate(el => {
    el.scrollTop = 0;
    el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -240 }));
  });
  await expect(page.getByTestId("message-55")).toBeVisible();
  await page.getByTestId("load-newer").click();
  await expect(page.getByTestId("message-105")).toBeVisible();
  await page.getByRole("button", { name: "返回引用处" }).click();
  await expect(button).toBeInViewport();
  await page.getByTestId("message-439").evaluate(row => { row.style.paddingTop = "110px"; });
  await expect.poll(async () => Math.abs((await page.getByTestId("message-501").boundingBox())!.y - previousTop)).toBeLessThan(3);
  await button.click();
  await expect(page.getByText("无法定位原消息")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(lookups).toBe(2);
});

test("an unattributed quote jumps to a distant loaded parent while conversation search stays open", async ({ page }) => {
  const text = "The wooden bridge reopened after the winter floods and the path now reaches the abandoned railway station.";
  const parent = { ...msg(80, text), time: reply.time - 15 * 86400, from_uid: 45 };
  const old = { ...reply, from_uid: 45, quote: { sender: "", text } };
  const messages = Array.from({ length: 1020 }, (_, i) => msg(100 + i, "filler"));
  const recent = { ...old, id: "1201", time: old.time + 1020 };
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...envelope, messages: [parent, ...messages, recent], hasMore: false, nextCursor: null,
  } } });
  await page.route("**/api/weibo/quote-record?*", route => {
    const remote = new URL(route.request().url()).searchParams.get("upstream") === "true";
    return route.fulfill({ json: { ...envelope, ok: true, messages: [recent, parent],
      ...(remote ? { inferredSourceId: parent.id } : {}) } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "搜索本会话消息", exact: true }).click();
  const search = page.getByRole("textbox", { name: "搜索本会话消息", exact: true });
  await search.fill("wooden bridge");
  await expect(page.getByTestId("message-search-count")).toContainText("1 条匹配");
  await page.getByTestId("message-1201").getByRole("button", { name: /wooden bridge/ }).click();
  const target = page.getByTestId("message-80");
  await expect(target).toBeInViewport();
  await expect(target.locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
  await expect(search).toHaveValue("wooden bridge");
});

test("a quote inside a visited interval returns through each reading position", async ({ page }) => {
  const middle = { ...msg(80, "original"), quote: { id: "78", sender: "Alex", text: "neighbor 78" } };
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...envelope, messages: [msg(490, "latest"), reply], hasMore: true, nextCursor: "490",
  } } });
  await page.route("**/api/weibo/quote-record?*", route =>
    route.fulfill({ json: { ...envelope, ok: true, messages: [middle] } }));
  await timeline(page, middle);
  await page.goto("/");
  await page.getByTestId("message-501").getByRole("button", { name: "original" }).click();
  await page.getByTestId("message-80").getByRole("button", { name: /neighbor 78/ }).click();
  await expect(page.getByTestId("message-78").locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
  const back = page.getByRole("button", { name: "返回引用处" });
  await back.click();
  await expect(page.getByTestId("message-80")).toBeInViewport();
  await back.click();
  await expect(page.getByTestId("message-501")).toBeInViewport();
  await expect(back).toHaveCount(0);
});

test("a chained quote stays in expanded history after latest, polling and re-entry", async ({ page }) => {
  const rows = Array.from({ length: 24 }, (_, i) => ({
    ...msg(i + 1, `row [${i + 1}]`),
    quote: i > 0 && i < 4 ? { id: String(i), text: `row [${i}]`, sender: "Alex" } : undefined,
  }));
  const [first, target, middle, fourth] = rows;
  const { saveMessages } = await setupDeterministicMocks(page, {
    messagesMap: { "101": { ...envelope, messages: rows.slice(4), hasMore: true, nextCursor: "5" } },
    historyMessagesMap: { "101": { ...envelope, messages: [first, middle, fourth], hasMore: false, nextCursor: "1" } },
  });
  const probes: string[] = [];
  await page.route("**/api/weibo/quote-record?*", route => {
    const params = new URL(route.request().url()).searchParams;
    probes.push(params.get("messageId") + ":" + params.get("upstream"));
    const messages = params.get("upstream") === "true" ? [target] : [];
    saveMessages(envelope.conversationKey, messages);
    return route.fulfill({ json: { ...envelope, ok: true, messages } });
  });
  await page.route("**/api/weibo/timeline?*", route => route.fulfill({ json: {
    ...envelope, ok: true, page: { messages: rows, older: null, newer: null },
  } }));

  const top = () => page.getByRole("log").evaluate(element => { element.scrollTop = 0; });
  const follow = async (id: number) => {
    await page.getByTestId("message-" + id).getByTitle("定位原消息").click();
    const source = page.getByTestId("message-" + (id - 1));
    await expect(source).toBeInViewport();
    await expect(source.locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
  };
  const checkHistory = async () => {
    await top();
    await expect(page.getByTestId("message-1")).toBeInViewport();
    await expect.poll(() => page.getByTestId(/^message-\d+$/).evaluateAll(elements =>
      elements.map(element => element.getAttribute("data-testid")))).toEqual(rows.map(row => "message-" + row.id));
  };
  await page.goto("/");
  await expect(page.getByTestId("message-24")).toBeInViewport();
  await top();
  await expect(page.getByTestId("message-1")).toBeAttached();
  await expect(page.getByTestId("message-2")).toHaveCount(0);
  await follow(4);
  await follow(3);
  await page.getByRole("button", { name: "回到最新" }).click();
  await expect(page.getByTestId("message-24")).toBeInViewport();
  await checkHistory();
  await page.waitForResponse("**/api/weibo/poll?*");
  await checkHistory();
  await page.getByTestId("conversation-group-202").click();
  await expect(page.getByTestId("message-24")).toHaveCount(0);
  await page.getByTestId("conversation-group-101").click();
  await expect(page.getByTestId("message-24")).toBeInViewport();
  await checkHistory();
  await follow(3);
  expect(probes).toEqual(["2:false", "2:true"]);
  await page.getByTestId("message-search-toggle").click();
  await page.getByTestId("message-search-input").fill(target.content);
  await expect(page.getByTestId("message-search-result")).toHaveAttribute("data-message-id", target.id);
});

const excerpt = "original\n\n    " + "x".repeat(3000) + "  ";
const plain = { ...reply, quote: { sender: "Alex", text: excerpt } };
const rawText = "「@Alex:" + excerpt + "」\n- - - - - - - - - - - - - - -\nreply";
const explanation = { reason: "plain_text_without_id", rawText };

async function setupPlainQuote(page: Page, scale: number) {
  await page.setViewportSize({ width: 840, height: 560 });
  await page.addInitScript(percent => {
    localStorage.setItem("weibo-im.display-scale", String(percent));
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (text: string) => sessionStorage.setItem("copied", text),
    } });
  }, scale);
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...envelope, hasMore: false, nextCursor: null,
    messages: [...Array.from({ length: 16 }, (_, i) => msg(450 + i, "Earlier " + i)), plain, msg(502, "Next")],
  } } });
  await page.route("**/api/weibo/quote-record?*", route => route.fulfill({ json: {
    ...envelope, ok: true, messages: [plain],
    ...(new URL(route.request().url()).searchParams.get("upstream") === "true" ? explanation : {}),
  } }));
  await page.goto("/");
  const row = page.getByTestId("message-501");
  const quote = row.getByTitle("定位原消息");
  await expect(quote).toBeVisible();
  await expect(row.getByText("无法定位原消息")).toHaveCount(0);
  await expect(row.getByText("查看原因")).toHaveCount(0);
  await quote.click();
  await expect(row.getByText("无法定位原消息")).toBeVisible();
  return row;
}

for (const scale of [90, 100, 115, 140]) {
  test(`plain quote reason preserves position and raw text at ${scale}%`, async ({ page }) => {
    const row = await setupPlainQuote(page, scale);
    expect(await page.evaluate(() => document.documentElement.style.fontSize)).toBe(scale + "%");
    const trigger = row.getByRole("button", { name: "查看原因" });
    await trigger.scrollIntoViewIfNeeded();
    const position = () => row.evaluate(el => [el.getBoundingClientRect().top, el.closest('[role="log"]')!.scrollTop]);
    const start = await position();
    const dialog = page.getByRole("dialog", { name: "为什么无法定位原消息" });
    const close = dialog.getByRole("button", { name: "关闭", exact: true });
    for (const action of ["Escape", "button", "cross", "backdrop"]) {
      await trigger.press(action === "Escape" ? "Enter" : "Space");
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText("这条回复的引用内容只是普通文字，没有附上原消息的编号。桌面端可以还原引用样式，但无法确定它对应哪条消息。");
      await expect(dialog).toBeInViewport({ ratio: 1 });
      await expect(close).toBeInViewport({ ratio: 1 });
      const block = dialog.locator("pre");
      expect(await block.textContent()).toBe(rawText);
      expect(await block.evaluate(el => el.clientWidth >= el.scrollWidth && el.clientHeight > 0 &&
        el.clientHeight < el.scrollHeight)).toBe(true);
      if (action === "Escape") {
        const copy = dialog.getByRole("button", { name: "复制" });
        await copy.focus();
        await page.keyboard.press("Shift+Tab");
        await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(copy).toBeFocused();
        await copy.click();
        await expect(dialog.getByText("已复制")).toBeVisible();
        expect(await page.evaluate(() => sessionStorage.getItem("copied"))).toBe(rawText);
        const rect = (await block.boundingBox())!;
        await page.mouse.move(rect.x + 24, rect.y + 20);
        await page.mouse.down();
        await page.mouse.move(10, rect.y + 30, { steps: 4 });
        await page.mouse.up();
        await expect(dialog).toBeVisible();
        await block.press("End");
        await expect.poll(() => block.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
        await page.keyboard.press("Escape");
      } else if (action === "button") await close.click();
      else if (action === "cross") await dialog.getByRole("button", { name: "Close" }).click();
      else await page.mouse.click(10, 10);
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(await position()).toEqual(start);
    }
    await row.getByRole("button", { name: "关闭" }).click();
    await expect(trigger).toHaveCount(0);
    await expect(row.getByText("无法定位原消息")).toHaveCount(0);
  });
}

for (const change of ["relation", "recall", "edit"]) {
  test(`plain quote reason closes on poll ${change}`, async ({ page }) => {
    const row = await setupPlainQuote(page, 100);
    await row.getByText("查看原因").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const updated = change === "relation" ? { ...plain, quote: { ...plain.quote, id: "80" } }
      : change === "recall" ? { ...plain, isRecalled: true, kind: "recalled" }
      : { ...plain, content: "changed", text: "changed" };
    let messages: unknown[] = [msg(503, "Arrival")];
    await page.route("**/api/weibo/poll*", route => route.fulfill({ json: {
      ...envelope, ok: true, upstream: SYNTHETIC_CONTACTS_RESPONSE.upstream, newMessages: messages,
    } }));
    const start = (await row.boundingBox())!.y;
    await expect(page.getByTestId("message-503")).toBeAttached({ timeout: 15000 });
    await expect(dialog).toBeVisible();
    expect((await row.boundingBox())!.y).toBe(start);
    messages = [updated, ...messages];
    await expect(dialog).toHaveCount(0, { timeout: 15000 });
    await expect(row.getByText("查看原因")).toHaveCount(0);
    await expect(row.getByText("无法定位原消息")).toHaveCount(0);
  });
}

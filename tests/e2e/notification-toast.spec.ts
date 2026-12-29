import { expect, test, type Page } from "@playwright/test";
import { SYNTHETIC_ACCOUNT_ID, SYNTHETIC_CONTACT_GROUP_101 } from "../fixtures/synthetic-data";
import { setupDeterministicMocks } from "./helpers/mock-network";

test("a pending first sound leaves the latest body, reminders, reads and next poll independent", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    const calls = { contexts: 0, sounds: 0, banners: 0 };
    class ColdContext {
      constructor() { calls.contexts++; throw new Error("synchronous device lookup"); }
    }
    class Audio {
      play() { calls.sounds++; return new Promise<void>(() => {}); }
    }
    class Notification {
      static permission = "granted";
      constructor() { calls.banners++; }
    }
    Object.assign(window, { soundProbe: calls, Audio, Notification, AudioContext: ColdContext, webkitAudioContext: ColdContext });
  });
  const calls = () => page.evaluate(() => Reflect.get(window, "soundProbe"));
  const first = { ...SYNTHETIC_CONTACT_GROUP_101.message, id: "1004", mid: "1004",
    time: 1700000101, text: "First arrival", content: "First arrival" };
  const poll = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101", newMessages: [first] };
  const { getRecordedReads } = await setupDeterministicMocks(page, {
    contactsResponse: { accountId: SYNTHETIC_ACCOUNT_ID, contacts: [{ ...SYNTHETIC_CONTACT_GROUP_101, unread_count: 0 }] },
    pollResponseMap: { "101": poll },
  });
  await page.goto("/");
  await expect(page.getByTestId("message-1003")).toBeInViewport();
  await page.getByRole("button", { name: "通知与系统偏好设置" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.clock.runFor(4100);
  const body = page.getByTestId("message-1004").locator('[data-slot="message-text"]');
  await expect(body).toContainText("First arrival");
  const hit = () => body.evaluate(element => {
    const box = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  await expect(body).toBeInViewport();
  expect(await hit()).toBe(false);
  await expect(page.getByRole("status", { includeHidden: true }).filter({ hasText: "First arrival" })).toBeAttached();
  expect(await calls()).toEqual({ contexts: 0, sounds: 1, banners: 1 });
  const replay = page.waitForResponse("**/api/weibo/poll*");
  await page.clock.runFor(4100);
  await replay;
  expect(getRecordedReads()).toHaveLength(0);
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(hit).toBe(true);
  await expect.poll(() => getRecordedReads()).toMatchObject([{ id: "101", isGroup: true }]);
  expect(await calls()).toEqual({ contexts: 0, sounds: 1, banners: 1 });
  poll.newMessages.push({ ...first, id: "1005", mid: "1005", time: first.time + 1,
    text: "Next arrival", content: "Next arrival" });
  await page.clock.runFor(4100);
  await expect(page.getByTestId("message-1005")).toBeInViewport();
  await expect.poll(() => getRecordedReads()).toHaveLength(2);
  expect(await calls()).toEqual({ contexts: 0, sounds: 2, banners: 2 });
});

async function prepareReminders(page: Page, baseURL: string | undefined, count: number, wrap = false) {
  await page.clock.install();
  await page.context().route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === baseURL && !url.pathname.startsWith("/api/") ? route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden" });
    for (const name of ["Notification", "Audio", "AudioContext", "webkitAudioContext"]) {
      Reflect.deleteProperty(window, name);
    }
  });
  const suffix = wrap ? " with enough text to fill both lines of the notification card" : "";
  const newMessages = Array.from({ length: count }, (_, index) => ({
    ...SYNTHETIC_CONTACT_GROUP_101.message,
    id: String(5001 + index), mid: String(5001 + index), time: 1700000501 + index,
    text: `Reminder ${index + 1}${suffix}`, content: `Reminder ${index + 1}${suffix}`,
  }));
  const { getRecordedReads } = await setupDeterministicMocks(page, {
    pollResponseMap: { "101": { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101", newMessages } },
  });
  await page.goto("/");
  await expect(page.getByTestId("message-1003")).toBeVisible();
  return { getRecordedReads };
}

for (const [width, height, count, wrap] of [
  [840, 560, 8, false],
  [1080, 720, 10, false],
  [1080, 720, 10, true],
] as const) {
  test(`latest reminder stays clickable at ${width}x${height}${wrap ? " with wrapped text" : ""}`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height });
    const { getRecordedReads } = await prepareReminders(page, baseURL, count, wrap);
    await page.getByRole("log").focus();
    await page.clock.fastForward(30_000);

    const cards = page.getByRole("status").filter({ hasText: "Reminder" });
    await expect(cards).toHaveCount(count);
    await expect(page.getByRole("log")).toBeFocused();
    for (let remaining = count; remaining > count - 2; remaining--) {
      await expect(cards.last()).toContainText(`Reminder ${remaining}`);
      await expect(cards.last()).toBeInViewport({ ratio: 1 });
      // Click by coordinates so Playwright cannot scroll an unreachable button into view.
      const box = await cards.last().getByRole("button").boundingBox();
      if (!box) throw new Error("Missing dismiss button");
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(cards).toHaveCount(remaining - 1);
    }
    // A running entrance transform can suppress scroll anchoring and mask a resize regression.
    await cards.last().evaluate(async card => {
      await Promise.all(card.getAnimations().map(animation => animation.finished));
    });
    await page.setViewportSize({ width: 840, height: 560 });
    await page.evaluate(() => { document.documentElement.style.zoom = "1.5"; });
    await expect(cards.last()).toBeInViewport({ ratio: 1 });
    await cards.first().getByRole("button").focus();
    await page.keyboard.press("Tab");
    const second = cards.nth(1).getByRole("button");
    await expect(second).toBeFocused();
    await expect(second).toBeInViewport({ ratio: 1 });
    // Returning to the latest card must leave the current Enter target visible, too.
    const bounds = await second.boundingBox();
    if (!bounds) throw new Error("Missing keyboard target");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.wheel(0, 1000);
    await expect(cards.last()).toBeInViewport({ ratio: 1 });
    // At high zoom the two cards can overlap. Both dismiss targets must still win hit testing.
    await page.setViewportSize({ width: 420, height: 210 });
    await expect.poll(() => cards.evaluateAll(reminders => {
      function dismissTarget(card: Element | undefined) {
        const button = card?.querySelector("button");
        if (!button) return "missing";
        const box = button.getBoundingClientRect();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        return button.contains(document.elementFromPoint(x, y)) ? "hit" : { x, y };
      }
      return { keyboard: dismissTarget(reminders[1]), latest: dismissTarget(reminders.at(-1)) };
    })).toEqual({ keyboard: "hit", latest: "hit" });
    await expect(cards.last()).toBeInViewport({ ratio: 1 });
    await expect(second).toBeFocused();
    await expect(second).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Enter");
    await expect(cards).toHaveCount(count - 3);
    await expect(cards.nth(1)).toContainText("Reminder 3");
    await page.clock.fastForward(4000);
    await expect(cards).toHaveCount(0);
    expect(getRecordedReads()).toEqual([]);
  });
}

for (const [width, height, count, scale = 100] of [
  [840, 560, 8, 140],
  [1280, 900, 1, 140],
  [1280, 900, 1],
  [1000, 720, 1],
  [840, 560, 8],
  [1024, 720, 8], // CSS viewport of a 1280x900 window at 125% browser zoom.
]) {
  test(`search stays clickable during notifications at ${width}x${height} (${scale}%)`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(percent => localStorage.setItem("weibo-im.display-scale", String(percent)), scale);
    await prepareReminders(page, baseURL, count);
    const toggle = page.getByTestId("message-search-toggle");
    await toggle.click();
    const input = page.getByTestId("message-search-input");
    await input.fill("第一条消息");
    await expect(page.getByTestId("message-search-result")).toHaveCount(1);
    await input.press("Enter");
    await page.getByRole("button", { name: "返回原位置" }).click();
    await page.clock.fastForward(30_000);

    const cards = page.getByRole("status").filter({ hasText: "Reminder" });
    await expect(cards).toHaveCount(count);
    await expect(cards.last()).toBeInViewport({ ratio: 1 });
    await cards.last().evaluate(async card => {
      await Promise.all(card.getAnimations().map(animation => animation.finished));
    });
    const close = page.getByRole("button", { name: "关闭搜索" });
    const point = await close.evaluate(button => {
      const box = button.getBoundingClientRect();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      return { x, y, hit: button.contains(document.elementFromPoint(x, y)) };
    });
    expect(await input.evaluate(element => {
      const box = element.getBoundingClientRect();
      return document.elementFromPoint(box.right - 8, box.y + box.height / 2) === element;
    })).toBe(true);
    expect(point.hit).toBe(true);
    await page.mouse.click(point.x, point.y);
    await expect(input).toHaveCount(0);
    await expect(cards).toHaveCount(count);
    await toggle.click();
    await input.press("Escape");
    await expect(input).toHaveCount(0);
    await cards.last().getByRole("button", { name: "关闭通知" }).click();
    await expect(cards).toHaveCount(count - 1);
  });
}

test("desktop clicks drain on startup, reveal the exact earlier message and leave test notifications untargeted", async ({ page }) => {
  await setupDeterministicMocks(page);
  await page.addInitScript(accountId => {
    type Target = { accountId: string; key: string; messageId: string };
    let pending: Target | null = { accountId, key: "dm:303", messageId: "3001" };
    let wake = () => {};
    const sent: unknown[] = [];
    Object.assign(window, {
      sent,
      clickNotification(target: Target) { pending = target; wake(); },
      __TAURI_INTERNALS__: {
        transformCallback(callback: () => void) { wake = callback; return 1; },
        async invoke(command: string, args: unknown) {
          if (command === "plugin:event|listen") return 1;
          if (command === "take_notification_click") {
            const target = pending;
            pending = null;
            return target;
          }
          if (command === "send_desktop_notification") sent.push(args);
          return null;
        },
      },
    });
  }, SYNTHETIC_ACCOUNT_ID);
  await page.goto("/");
  const bubble = (id: string) => page.getByTestId("message-" + id).locator('[data-slot="message-bubble"]');
  await expect(bubble("3001")).toHaveClass(/ring-highlight/);
  await page.getByRole("button", { name: "通知与系统偏好设置" }).click();
  await page.getByTestId("settings-test-notification").click();
  await expect(page.getByTestId("settings-test-notification-status")).toContainText("已调用系统通知接口");
  const sent = await page.evaluate(() => Reflect.get(window, "sent"));
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toHaveProperty("target");
  const click = (accountId: string, key: string, messageId: string) => page.evaluate(target =>
    Reflect.get(window, "clickNotification")(target), { accountId, key, messageId });
  await click("other", "group:202", "2001");
  await click(SYNTHETIC_ACCOUNT_ID, "group:101:202", "1001");
  await expect(page.getByRole("dialog")).toBeVisible();
  await click(SYNTHETIC_ACCOUNT_ID, "group:101", "1001");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(bubble("1001")).toHaveClass(/ring-highlight/);
  await expect(bubble("1001")).toBeInViewport();
  await expect(bubble("1003")).not.toHaveClass(/ring-highlight/);
  await click(SYNTHETIC_ACCOUNT_ID, "group:101", "1002");
  await expect(bubble("1002")).toHaveClass(/ring-highlight/);
});

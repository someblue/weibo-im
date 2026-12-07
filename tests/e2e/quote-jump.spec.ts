import { expect, test } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID } from "../fixtures/synthetic-data";

const msg = (id: number, text: string, sender = "Alex") => ({
  id: String(id), text, content: text, sender_screen_name: sender, time: 1700000000 + id,
});
const reply = { ...msg(501, "reply"), quote: { id: "80", text: "original", sender: "" } };
const envelope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };

test("a protocol reference loads the exact source past identical messages and scrolls it into view", async ({ page }) => {
  const messages = Array.from({ length: 245 }, (_, index) => msg(200 + index, "filler"));
  await setupDeterministicMocks(page, {
    messagesMap: { "101": { ...envelope, messages: [...messages, msg(490, "original"), reply], hasMore: true, nextCursor: "200" } },
    historyMessagesMap: { "101": { ...envelope, messages: [msg(80, "original")], hasMore: false, nextCursor: "80" } },
  });
  await page.goto("/");
  await page.getByTestId("message-501").getByRole("button", { name: "original" }).click();
  const target = page.getByTestId("message-80");
  await expect(target).toBeInViewport();
  await expect(target.locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
});

test("an excerpt without a protocol reference cannot resolve to any matching message", async ({ page }) => {
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...envelope, messages: [msg(80, "original", "Alex"), msg(92, "original", "Bob"),
      { ...reply, quote: { text: "original", sender: "" } }],
    hasMore: false, nextCursor: null,
  } } });
  await page.goto("/");
  await page.getByTestId("message-501").getByRole("button", { name: "original" }).click();
  await expect(page.getByText("这条引用缺少原消息 ID，无法定位。")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator('[data-slot="message-bubble"].ring-highlight')).toHaveCount(0);
});

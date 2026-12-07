import { expect, test } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID } from "../fixtures/synthetic-data";

const msg = (id: number, text: string, sender = "Alex") => ({
  id: String(id), text, content: text, sender_screen_name: sender, time: 1700000000 + id,
});
const reply = { ...msg(501, "reply"), quote: { text: "original", sender: "" } };
const envelope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };

test("clicking a mobile excerpt loads the source and scrolls it into the rendered window", async ({ page }) => {
  const messages = Array.from({ length: 245 }, (_, index) => msg(200 + index, "filler"));
  await setupDeterministicMocks(page, {
    messagesMap: { "101": { ...envelope, messages: [...messages, reply], hasMore: true, nextCursor: "200" } },
    historyMessagesMap: { "101": { ...envelope, messages: [msg(80, "original")], hasMore: false, nextCursor: "80" } },
  });
  await page.goto("/");
  await page.getByTestId("message-501").getByRole("button", { name: "original" }).click();
  const target = page.getByTestId("message-80");
  await expect(target).toBeInViewport();
  await expect(target.locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
});

test("identical earlier excerpts offer a choice and never select a later duplicate", async ({ page }) => {
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...envelope, messages: [msg(80, "original", "Alex"), msg(92, "original", "Bob"), reply, msg(502, "original", "Cal")],
    hasMore: false, nextCursor: null,
  } } });
  await page.goto("/");
  await page.getByTestId("message-501").getByRole("button", { name: "original" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Cal")).toHaveCount(0);
  await dialog.getByRole("button", { name: /Bob/ }).click();
  await expect(page.getByTestId("message-92").locator('[data-slot="message-bubble"]')).toHaveClass(/ring-highlight/);
});

import { expect, test } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID, SYNTHETIC_MESSAGES_GROUP_101 } from "../fixtures/synthetic-data";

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

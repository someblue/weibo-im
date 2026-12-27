import { expect, test } from "@playwright/test";
import { SYNTHETIC_ACCOUNT_ID } from "../fixtures/synthetic-data";
import { setupDeterministicMocks } from "./helpers/mock-network";

test("direct message composer posts text to the dm route", async ({ page }) => {
  await setupDeterministicMocks(page);
  const submissions: unknown[] = [];
  await page.route("**/api/weibo/send", async (route) => {
    submissions.push({ method: route.request().method(), body: route.request().postDataJSON() });
    await route.fulfill({
      json: { ok: true, accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "dm:303" },
    });
  });
  await page.goto("/");
  await page.getByTestId("conversation-dm-303").click();
  const composer = page.getByRole("form", { name: "撰写消息" });
  const text = "收到 [微笑]";
  const editor = composer.getByRole("textbox");
  await editor.fill(text);
  await expect(editor).toHaveText(text);
  await composer.locator("button[type=submit]").click();
  await expect(editor).toHaveText("");
  await expect(editor).toBeEditable();
  await expect(composer.locator("button[type=submit]")).toBeDisabled();
  expect(submissions).toEqual([{
    method: "POST", body: { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "dm:303", text },
  }]);
});

import { expect, test } from "@playwright/test";
import { SYNTHETIC_ACCOUNT_ID } from "../fixtures/synthetic-data";
import { setupDeterministicMocks } from "./helpers/mock-network";

test("finds and selects a group member beyond the visible page", async ({ page }) => {
  await setupDeterministicMocks(page);
  const members = Array.from({ length: 75 }, (_, i) => ({ id: String(i + 1), name: `Member ${i + 1}`, avatar: "" }));
  await page.route("**/api/weibo/group-notifications?*", route => route.fulfill({
    json: { id: "101", accountId: SYNTHETIC_ACCOUNT_ID, members, setting: "0", truncated: false },
  }));
  await page.goto("/");
  await page.getByRole("button", { name: "群通知", exact: true }).click();
  await page.getByRole("radio", { name: "自定义接收类型" }).check();
  const member = page.getByRole("checkbox", { name: /\bMember 75$/ });
  await expect(member).toHaveCount(0);
  await page.getByRole("textbox", { name: "搜索群成员" }).fill("member 75");
  await member.check();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("button", { name: "群通知", exact: true }).click();
  await expect(member).toBeChecked();
});

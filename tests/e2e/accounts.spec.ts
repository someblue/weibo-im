import { test, expect } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";

test("account picker switches only the selected desktop identity", async ({ page }) => {
  await setupDeterministicMocks(page);
  let current = "101";
  await page.route("**/api/desktop/accounts", (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({
        action: "switch",
        target: { uid: "202", revision: "r202" },
      });
      current = "202";
    }
    return route.fulfill({
      json: {
        accounts: ["101", "202"].map((uid) => ({
          uid,
          name: uid === "101" ? "观察号" : "值班号",
          profile: uid === "101" ? "a" : null,
          revision: "r" + uid,
          login: "signed_in",
          online: true,
          desktopCurrent: uid === current,
        })),
        operation: null,
      },
    });
  });
  await page.goto("/");
  const settings = page.getByRole("button", { name: /通知与系统偏好设置/ });
  await settings.click();
  const card = page.getByTestId("settings-account");
  await expect(card).toContainText("UID 101 · 已登录 · a");
  await expect(card.getByRole("button", { name: "添加账号" })).toBeVisible();
  await card.getByRole("button", { name: "切换" }).click();
  await expect(settings).toBeVisible();
  await settings.click();
  await expect(card).toContainText("值班号当前");
  expect(current).toBe("202");
});

test("Escape cancels a terminal confirmation without closing history search", async ({ page }) => {
  await setupDeterministicMocks(page);
  let pending = false;
  let cancelled = false;
  await page.route("**/api/desktop/accounts", (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ action: "cancel", id: "request" });
      pending = false;
      cancelled = true;
    }
    return route.fulfill({
      json: { accounts: [], operation: pending ? { id: "request", change: { action: "add" } } : null },
    });
  });
  await page.goto("/");
  await page.getByTestId("message-search-toggle").click();
  const search = page.getByTestId("message-search");
  await expect(search).toBeVisible();
  pending = true;
  const confirmation = page.getByRole("dialog").filter({ hasText: "终端请求添加账号" });
  await expect(confirmation).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeHidden({ timeout: 3000 });
  expect(cancelled).toBe(true);
  await expect(search).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);
});

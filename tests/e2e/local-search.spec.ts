import { expect, test } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID } from "../fixtures/synthetic-data";

test("the first search covers 115 saved messages with only 20 in the timeline", async ({ page }) => {
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const saved = Array.from({ length: 115 }, (_, i) => ({
    id: String(i + 1), time: 1700000000 + i, text: i === 40 ? "sample 41" : "sample",
  }));
  await setupDeterministicMocks(page, { savedMessages: { [scope.conversationKey]: saved }, messagesMap: { "101": {
    ...scope, messages: saved.slice(-20), hasMore: true, nextCursor: "96",
  } } });
  await page.route("**/api/weibo/timeline?*", route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("localOnly")).toBe("true");
    expect(params.get("messageId")).toBe("41");
    return route.fulfill({ json: { ok: true, ...scope, page: {
      messages: saved.slice(30, 51), older: "31", newer: "51",
    } } });
  });
  await page.goto("/");
  await expect(page.getByTestId("message-115")).toBeVisible();
  await page.getByTestId("message-search-toggle").click();
  await expect(page.getByTestId("message-search")).toContainText("115 条");
  const input = page.getByTestId("message-search-input");
  await input.fill("sample 41");
  await expect(page.getByTestId("message-search-count")).toHaveText("1 条匹配");
  await input.press("Enter");
  await expect(page.getByTestId("message-41")).toBeInViewport();
  await page.getByRole("button", { name: "返回原位置" }).click();
  await expect(page.getByTestId("message-115")).toBeVisible();
  await input.press("Escape");
  await page.getByTestId("message-search-toggle").click();
  await expect(input).toHaveValue("");
  await expect(page.getByTestId("message-search")).toContainText("115 条");
  await input.fill("sample");
  const hits = page.getByTestId("message-search-result");
  await expect(hits).toHaveCount(100);
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(hits).toHaveCount(15);
  await expect(hits.last()).toHaveAttribute("data-message-id", "1");
  await page.getByRole("button", { name: "上一页", exact: true }).click();
  await expect(hits.first()).toHaveAttribute("data-message-id", "115");
});

test("a late query cannot replace new hits or drift into a different conversation", async ({ page }) => {
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const row = { id: "501", time: 1700000000, text: "second" };
  await setupDeterministicMocks(page, { messagesMap: { "101": {
    ...scope, messages: [row], hasMore: false, nextCursor: null,
  } } });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let delayed = false;
  let returned = false;
  await page.route("**/api/weibo/search", async route => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    expect(new URL(request.url()).search).toBe("");
    const { query } = request.postDataJSON();
    if (query !== "first") return route.fallback();
    delayed = true;
    await gate;
    await route.fulfill({ json: { ok: true, ...scope, total: 1, earliest: row.time, matchCount: 1,
      hits: [{ messageId: "500", time: row.time, sender: "成员", text: "first" }], olderCursor: null } });
    returned = true;
  });
  await page.goto("/");
  await page.getByTestId("message-search-toggle").click();
  const input = page.getByTestId("message-search-input");
  await input.fill("first");
  await expect.poll(() => delayed).toBe(true);
  await input.fill("second");
  const result = page.getByTestId("message-search-result");
  await expect(result).toContainText("second");
  release();
  await expect.poll(() => returned).toBe(true);
  await expect(result).toContainText("second");
  await page.getByTestId("conversation-group-202").click();
  await page.getByTestId("message-search-toggle").click();
  await expect(input).toHaveValue("");
  await input.fill("second");
  await expect(page.getByTestId("message-search-count")).toHaveText("0 条匹配");
});

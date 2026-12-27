import { expect, test } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID, SYNTHETIC_CONTACTS_RESPONSE } from "../fixtures/synthetic-data";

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
    await route.fulfill({ json: { ok: true, ...scope, revision: "delayed", offset: 0, previous: null, next: null,
      total: 1, earliest: row.time, matchCount: 1,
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

test("backfill refreshes a stationary search, retries a failed check and does not rescan an unchanged tail", async ({ page }) => {
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const all = Array.from({ length: 115 }, (_, i) => ({
    id: String(i + 1), time: 1700000000 + i, text: "sample " + (i + 1),
  }));
  const tail = all.slice(-20);
  const saved = [...all.slice(0, 40), ...tail];
  await setupDeterministicMocks(page, { savedMessages: { [scope.conversationKey]: saved },
    messagesMap: { "101": { ...scope, messages: tail, hasMore: true, nextCursor: "96" } },
    pollResponseMap: { "101": { ...scope, newMessages: tail } } });
  let scans = 0, checks = 0;
  await page.route("**/api/weibo/search", route => {
    const body = route.request().postDataJSON();
    if (body.revisionOnly) {
      expect(body).toEqual({ ...scope, revisionOnly: true });
      if (++checks === 1) return route.fulfill({ status: 503 });
    } else if (body.query === "sample 41") scans++;
    return route.fallback();
  });
  await page.goto("/");
  await page.getByTestId("message-search-toggle").click();
  const panel = page.getByTestId("message-search");
  const input = page.getByTestId("message-search-input");
  await input.fill("sample 41");
  await expect(panel).toContainText("0 条匹配");
  await expect(panel).toContainText("60 条");
  saved.splice(40, 0, ...all.slice(40, 95));
  await expect(panel).toContainText("1 条匹配");
  await expect(panel).toContainText("115 条");
  await expect(input).toHaveValue("sample 41");
  await expect.poll(() => checks).toBeGreaterThanOrEqual(3);
  expect(scans).toBe(2);
  saved.splice(40, 1);
  await expect(panel).toContainText("0 条匹配");
  await expect(panel).toContainText("114 条");
  await input.fill("");
  await expect(panel).toContainText("114 条");
  saved.splice(40, 0, all[40]);
  await expect(panel).toContainText("115 条");
});

test("a local correction replaces a cached search target and its return frame, a deletion cannot be revisited", async ({ page }) => {
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const saved = Array.from({ length: 115 }, (_, i) => ({
    id: String(i + 1), time: 1700000000 + i, text: "sample " + (i + 1),
  }));
  await setupDeterministicMocks(page, { savedMessages: { [scope.conversationKey]: saved },
    messagesMap: { "101": { ...scope, messages: saved.slice(-20), hasMore: true, nextCursor: "96" } } });
  await page.goto("/");
  const id = (name: string) => page.getByTestId(name);
  await id("message-search-toggle").click();
  const input = id("message-search-input"), result = id("message-search-result");
  const back = page.getByRole("button", { name: "返回原位置" });
  await input.fill("sample 41");
  await result.click();
  await expect(id("message-41")).toBeInViewport();
  saved[40] = { ...saved[40], text: "corrected" };
  await input.fill("corrected");
  await result.click();
  await expect(id("message-41")).toContainText("corrected");
  await back.click();
  await expect(id("message-41")).toContainText("corrected");
  await back.click();
  await expect(id("message-115")).toBeVisible();
  saved[114] = { ...saved[114], text: "live correction" };
  await input.fill("live correction");
  await result.click();
  await expect(id("message-115")).toContainText("live correction");
  await back.click();
  await expect(id("message-115")).toContainText("live correction");
  await page.route("**/api/weibo/timeline?*", route => {
    saved.pop();
    return route.fallback();
  }, { times: 1 });
  await result.click();
  await expect(id("message-search-count")).toHaveText("0 条匹配");
  await expect(id("message-115")).toHaveCount(0);
  await expect(back).toHaveCount(0);
});

test("a fully hidden tail and target window still support return and latest after closing search", async ({ page }) => {
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const saved = Array.from({ length: 115 }, (_, i) => ({
    id: String(i + 1), time: 1700000000 + i, content: "成员" + (i + 1) + " 加入了群",
    kind: "join-notice" as const, type: 322, sub_type: 101,
    banner: { key: "known:join", kind: "known" as const, code: "322/101", label: "成员加入" },
  }));
  const contact = { ...SYNTHETIC_CONTACTS_RESPONSE.contacts[0], message: saved[114], unread_count: 0,
    bannerFilter: { enabled: true, keys: ["known:join"] } };
  await setupDeterministicMocks(page, { contactsResponse: { ...SYNTHETIC_CONTACTS_RESPONSE, contacts: [contact] },
    savedMessages: { [scope.conversationKey]: saved }, messagesMap: { "101": {
      ...scope, messages: saved.slice(-20), hasMore: false, nextCursor: null,
    } } });
  await page.goto("/");
  const back = page.getByRole("button", { name: "返回原位置" });
  const latest = page.getByTitle("回到最新消息");
  for (const button of [back, latest]) {
    await page.getByTestId("message-search-toggle").click();
    const input = page.getByTestId("message-search-input");
    await input.fill("成员41");
    await page.getByTestId("message-search-result").click();
    await expect(page.getByTestId("message-41")).toBeVisible();
    await input.press("Escape");
    await expect(page.getByTestId("message-41")).toHaveCount(0);
    await button.click();
    await expect(back).toHaveCount(0);
    await expect(latest).toHaveCount(0);
    await expect(page.getByTestId("message-115")).toHaveCount(0);
  }
});

test("a late search jump cannot reveal a result removed during navigation", async ({ page }) => {
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const earlier = { id: "41", time: 1700000041, text: "removed" };
  const tail = { id: "115", time: 1700000115, text: "head" };
  const saved = [earlier, tail];
  await setupDeterministicMocks(page, { savedMessages: { [scope.conversationKey]: saved }, messagesMap: {
    "101": { ...scope, messages: [tail], hasMore: false, nextCursor: null },
  } });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let requested = false, returned = false;
  await page.route("**/api/weibo/timeline?*", async route => {
    requested = true;
    await gate;
    await route.fulfill({ json: { ok: true, ...scope, page: { messages: [earlier], older: null, newer: null } } });
    returned = true;
  });
  await page.goto("/");
  await page.getByTestId("message-search-toggle").click();
  await page.getByTestId("message-search-input").fill("removed");
  await page.getByTestId("message-search-result").click();
  await expect.poll(() => requested).toBe(true);
  saved.shift();
  await expect(page.getByTestId("message-search-count")).toHaveText("0 条匹配");
  release();
  await expect.poll(() => returned).toBe(true);
  await expect(page.getByTestId("message-41")).toHaveCount(0);
  await expect(page.getByTestId("message-115")).toBeVisible();
  await expect(page.getByRole("button", { name: "返回原位置" })).toHaveCount(0);
});

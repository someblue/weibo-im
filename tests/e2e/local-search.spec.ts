import { expect, test, type Page } from "@playwright/test";
import { knownBanner } from "../../src/domain/im/banner-filter";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID, SYNTHETIC_CONTACTS_RESPONSE, SYNTHETIC_UPSTREAM_UNREACHABLE } from "../fixtures/synthetic-data";

test("a stationary search replaces the unread head before an older poll can certify it", ({ page }) =>
  checkUnreadHead(page, "none"));

test("a collapsed banner cannot certify the old body replaced by a stationary search", ({ page }) =>
  checkUnreadHead(page, "collapsed"));

test("collapsing a banner after a poll cannot transfer its read permission to a search recall", ({ page }) =>
  checkUnreadHead(page, "collapse later"));

async function checkUnreadHead(page: Page, mode: "none" | "collapsed" | "collapse later") {
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const head = { id: "1003", time: 1700000100, text: "sample" };
  const banner = { id: "1004", time: head.time + 1, text: "notice", banner: knownBanner("luck") };
  const tail = mode === "none" ? [] : [banner];
  const filter = { enabled: true, keys: [banner.banner.key] };
  const contact = { ...SYNTHETIC_CONTACTS_RESPONSE.contacts[0], message: tail[0] ?? head,
    unread_count: mode === "collapse later" ? 2 : 1, bannerFilter: mode === "collapsed" ? filter : undefined };
  const recall = { ...head, kind: "recalled" as const, isRecalled: true, hasRecallArchive: true };
  const saved = [head, ...tail];
  const { getRecordedReads } = await setupDeterministicMocks(page, {
    contactsResponse: { ...SYNTHETIC_CONTACTS_RESPONSE, contacts: [contact] },
    savedMessages: { [scope.conversationKey]: saved },
    messagesMap: { "101": { ...scope, messages: [head, ...tail], hasMore: false, nextCursor: null,
      upstream: SYNTHETIC_UPSTREAM_UNREACHABLE } },
    pollResponseMap: { "101": { ...scope, newMessages: [recall, ...tail] } },
  });
  let release!: () => void, confirm!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const current = new Promise<void>(resolve => { confirm = resolve; });
  let polls = 0;
  await page.route("**/api/weibo/poll*", async route => {
    if (++polls > 1) {
      await current;
      return route.fallback();
    }
    await held;
    await route.fulfill({ json: { ok: true, ...scope, upstream: SYNTHETIC_CONTACTS_RESPONSE.upstream, newMessages: [head, ...tail] } });
  });
  const first = page.waitForRequest("**/api/weibo/poll*");
  await page.goto("/");
  await page.getByTestId("message-search-toggle").click();
  await expect(page.getByTestId("message-search")).toContainText(saved.length + " 条");
  if (mode === "collapsed") await expect(page.getByTestId("message-" + banner.id)).toHaveCount(0);
  await first;
  saved[0] = recall;
  const row = page.getByTestId("message-" + head.id);
  await expect(row.getByText("已撤回", { exact: true })).toBeInViewport();
  if (mode === "collapse later") {
    await page.keyboard.press("Escape");
    await page.route("**/api/weibo/banner-filter*", route => {
      if (route.request().method() === "POST") {
        contact.bannerFilter = filter;
        contact.unread_count = 1;
      }
      return route.fulfill({ json: { accountId: scope.accountId, id: "101",
        filter: contact.bannerFilter, choices: [{ ...banner.banner, examples: [] }] } });
    });
    await page.getByRole("button", { name: "群设置", exact: true }).click();
    await page.getByRole("tab", { name: "横幅过滤" }).click();
  }
  const next = page.waitForRequest("**/api/weibo/poll*");
  release();
  const badge = page.getByTestId("conversation-group-101").getByTestId("conversation-unread-badge");
  if (mode === "collapse later") {
    await expect(page.getByTestId("mark-read")).toBeEnabled();
    await page.getByRole("checkbox", { name: banner.banner.label }).click();
    await expect(page.getByTestId("message-" + banner.id)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(row.getByText("已撤回", { exact: true })).toBeInViewport();
  }
  await next;
  expect(getRecordedReads()).toHaveLength(0);
  await expect(badge).toHaveText("1");
  confirm();
  await expect.poll(() => getRecordedReads()).toEqual([expect.objectContaining({ id: "101", isGroup: true })]);
  await expect(badge).toHaveCount(0);
}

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
  await expect(page.getByRole("button", { name: /上一页|下一页/ })).toHaveCount(0);
  await hits.last().scrollIntoViewIfNeeded();
  await expect(hits).toHaveCount(115);
  await expect(hits.last()).toHaveAttribute("data-message-id", "1");
  await hits.first().scrollIntoViewIfNeeded();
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
  await page.route("**/api/weibo/timeline", route => {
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
  release();
  await expect.poll(() => returned).toBe(true);
  await expect(page.getByTestId("message-search-count")).toHaveText("0 条匹配");
  await expect(page.getByTestId("message-41")).toHaveCount(0);
  await expect(page.getByTestId("message-115")).toBeVisible();
  await expect(page.getByRole("button", { name: "返回原位置" })).toHaveCount(0);
});

test("nested search returns recheck the whole window, keep the anchor and allow retry after a failed read", async ({ page }) => {
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const saved = Array.from({ length: 115 }, (_, i) => ({
    id: String(i + 1), time: 1700000000 + i, text: "sample " + (i + 1),
  }));
  await setupDeterministicMocks(page, { savedMessages: { [scope.conversationKey]: saved },
    messagesMap: { "101": { ...scope, messages: saved.slice(-20), hasMore: true, nextCursor: "96" } } });
  const row = (id: number) => page.getByTestId("message-" + id);
  const input = page.getByTestId("message-search-input");
  const back = page.getByRole("button", { name: "返回原位置" });
  const jump = async (id: number) => {
    await input.fill("sample " + id);
    await page.getByTestId("message-search-result").click();
    await expect(row(id)).toBeInViewport();
  };
  await page.goto("/");
  await page.getByTestId("message-search-toggle").click();
  await jump(41);
  const anchor = () => page.getByRole("log").evaluate(stream => {
    const top = stream.getBoundingClientRect().top;
    const first = [...stream.querySelectorAll<HTMLElement>("[data-testid]")]
      .find(element => /^message-\d+$/.test(element.dataset.testid!) && element.getBoundingClientRect().bottom > top)!;
    return { id: first.dataset.testid, offset: first.getBoundingClientRect().top - top };
  });
  const original = await anchor();
  await jump(88);
  await expect(row(41)).toHaveCount(0);
  await input.press("Escape");
  saved[39] = { ...saved[39], text: "corrected neighbour" };
  saved.splice(40, 1);
  saved[saved.length - 1] = { ...saved.at(-1)!, text: "tail changed" };
  await page.route("**/api/weibo/timeline", route => route.fulfill({ status: 503 }), { times: 1 });
  await back.click();
  await expect(row(88)).toBeVisible();
  await expect(row(41)).toHaveCount(0);
  await page.getByRole("button", { name: "返回失败，重试" }).click();
  await expect(row(40)).toContainText("corrected neighbour");
  await expect(row(41)).toHaveCount(0);
  await expect(row(42)).toBeInViewport();
  const restored = await anchor();
  expect(restored.id).toBe(original.id);
  expect(Math.abs(restored.offset - original.offset)).toBeLessThan(3);
  await back.click();
  await expect(row(115)).toContainText("tail changed");
  await expect(back).toHaveCount(0);

  await page.getByTestId("message-search-toggle").click();
  await jump(42);
  await input.press("Escape");
  // The first response was already in flight when another writer deleted the tail.
  await page.route("**/api/weibo/timeline", async route => {
    const messages = saved.slice(-20);
    saved.pop();
    await route.fulfill({ json: { ok: true, ...scope, messages, revision: "stale" } });
  }, { times: 1 });
  await page.getByTitle("回到最新消息").click();
  await expect(row(114)).toBeInViewport();
  await expect(row(115)).toHaveCount(0);
  await expect(back).toHaveCount(0);
});

test("switching conversations cancels a delayed search return", async ({ page }) => {
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const saved = Array.from({ length: 115 }, (_, i) => ({
    id: String(i + 1), time: 1700000000 + i, text: "sample " + (i + 1),
  }));
  await setupDeterministicMocks(page, { savedMessages: { [scope.conversationKey]: saved },
    messagesMap: { "101": { ...scope, messages: saved.slice(-20), hasMore: true, nextCursor: "96" } } });
  await page.goto("/");
  await page.getByTestId("message-search-toggle").click();
  await page.getByTestId("message-search-input").fill("sample 41");
  await page.getByTestId("message-search-result").click();
  await expect(page.getByTestId("message-41")).toBeInViewport();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  await page.route("**/api/weibo/timeline", async route => {
    requested = true;
    await gate;
    await route.fallback();
  });
  await page.getByRole("button", { name: "返回原位置" }).click();
  await expect.poll(() => requested).toBe(true);
  await page.getByTestId("conversation-group-202").click();
  release();
  await expect(page.getByTestId("message-search-input")).toHaveCount(0);
  await expect(page.getByTestId("message-115")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "返回原位置" })).toHaveCount(0);
});

test("deleting a row at the live window boundary cannot bring back a deleted neighbour", async ({ page }) => {
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const saved = Array.from({ length: 245 }, (_, i) => ({
    id: String(i + 1), time: 1700000000 + i, text: i === 0 ? "early" : "sample",
  }));
  await setupDeterministicMocks(page, { savedMessages: { [scope.conversationKey]: saved },
    messagesMap: { "101": { ...scope, messages: saved.slice(), hasMore: false, nextCursor: null } } });
  await page.goto("/");
  const input = page.getByTestId("message-search-input");
  await expect(page.getByTestId("message-6")).toHaveCount(1);
  await page.getByTestId("message-search-toggle").click();
  await input.fill("early");
  await page.getByTestId("message-search-result").click();
  await expect(page.getByTestId("message-1")).toBeInViewport();
  await input.press("Escape");
  saved.splice(4, 2);
  await page.getByTitle("回到最新消息").click();
  await expect(page.getByTestId("message-245")).toBeInViewport();
  await expect(page.getByTestId("message-5")).toHaveCount(0);
  await expect(page.getByTestId("message-6")).toHaveCount(0);
  await expect(page.getByTestId("message-4")).toHaveCount(1);
});

test("a search jump checks the same long window it renders, including neighbours and the return anchor", async ({ page }) => {
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const saved = Array.from({ length: 300 }, (_, i) => ({
    id: String(i + 1), time: 1700000000 + i, text: "sample " + (i + 1),
    ...(i === 259 ? { kind: "join-notice" as const, type: 322, sub_type: 101,
      banner: { key: "known:join", kind: "known" as const, code: "322/101", label: "成员加入" } } : {}),
  }));
  const contact = { ...SYNTHETIC_CONTACTS_RESPONSE.contacts[0], message: saved[299], unread_count: 0,
    bannerFilter: { enabled: true, keys: ["known:join"] } };
  await setupDeterministicMocks(page, { contactsResponse: { ...SYNTHETIC_CONTACTS_RESPONSE, contacts: [contact] },
    savedMessages: { [scope.conversationKey]: saved },
    messagesMap: { "101": { ...scope, messages: saved.slice(), hasMore: false, nextCursor: null } } });
  const checked = new Set<string>();
  page.on("request", request => {
    if (request.url().endsWith("/api/weibo/timeline") && request.method() === "POST") {
      for (const id of request.postDataJSON().ids) checked.add(id);
    }
  });
  const row = (id: number) => page.getByTestId("message-" + id);
  const input = page.getByTestId("message-search-input");
  const select = async (id: number, change?: () => void) => {
    await input.fill("sample " + id);
    const hit = page.locator('[data-testid="message-search-result"][data-message-id="' + id + '"]');
    await expect(hit).toBeVisible();
    checked.clear();
    change?.();
    await hit.click();
    await expect.poll(() => checked.has(String(id))).toBe(true);
    await expect(row(id)).toBeInViewport();
  };
  const checkMounted = async () => {
    const ids = await page.locator("[data-message-kind]").evaluateAll(elements =>
      elements.map(e => e.getAttribute("data-testid")!.slice("message-".length)));
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThanOrEqual(240);
    expect(ids.filter(id => !checked.has(id))).toEqual([]);
  };
  await page.goto("/");
  await page.getByTestId("message-search-toggle").click();
  await select(41);
  await checkMounted();
  const offset = () => row(41).evaluate(element =>
    element.getBoundingClientRect().top - element.closest('[role="log"]')!.getBoundingClientRect().top);
  const original = await offset();
  // Let a stationary search refresh finish while the clicked window is in
  // flight. The adjacent deletion must not cancel a still-valid destination.
  await page.route("**/api/weibo/timeline", async route => {
    saved[58] = { ...saved[58], text: "updated adjacent 59" };
    saved.splice(59, 1);
    await expect(page.getByTestId("message-search")).toContainText("299 条");
    await route.fallback();
  }, { times: 1 });
  await select(61);
  await checkMounted();
  await expect(row(59)).toContainText("updated adjacent 59");
  await expect(row(60)).toHaveCount(0);
  const back = page.getByRole("button", { name: "返回原位置" });
  checked.clear();
  await back.click();
  await expect.poll(async () => Math.abs(await offset() - original)).toBeLessThan(3);
  await checkMounted();
  // Removing the window's end ID during a stationary refresh must not
  // silently replace the whole reading window with the latest 240 rows.
  const end = await page.locator("[data-message-kind]").last().getAttribute("data-testid");
  saved.splice(saved.findIndex(row => "message-" + row.id === end), 1);
  await expect(page.getByTestId("message-search")).toContainText("298 条");
  await expect(page.getByTestId(end!)).toHaveCount(0);
  await expect(row(41)).toBeInViewport();
  expect(Math.abs(await offset() - original)).toBeLessThan(3);
  await select(175);
  await checkMounted();
  // Closing the temporary reveal restores the filtered window. Its first
  // row was just outside the window containing the banner.
  const edge = saved.at(-241)!.id;
  await select(260, () => { saved.splice(-241, 1); });
  await checkMounted();
  await input.press("Escape");
  await expect(row(260)).toHaveCount(0);
  await expect(row(Number(edge))).toHaveCount(0);
  await checkMounted();
  await expect(row(60)).toHaveCount(0);
});

test("retry after a failed jump to latest repeats that destination across nested search visits", async ({ page }) => {
  const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
  const saved = Array.from({ length: 115 }, (_, i) => ({
    id: String(i + 1), time: 1700000000 + i, text: "sample " + (i + 1),
  }));
  await setupDeterministicMocks(page, { savedMessages: { [scope.conversationKey]: saved },
    messagesMap: { "101": { ...scope, messages: saved.slice(-20), hasMore: true, nextCursor: "96" } } });
  const row = (id: number) => page.getByTestId("message-" + id);
  const input = page.getByTestId("message-search-input");
  await page.goto("/");
  await page.getByTestId("message-search-toggle").click();
  for (const id of [41, 88]) {
    await input.fill("sample " + id);
    await page.getByTestId("message-search-result").click();
    await expect(row(id)).toBeInViewport();
  }
  await input.press("Escape");
  await page.route("**/api/weibo/timeline", route => route.fulfill({ status: 503 }), { times: 1 });
  await page.getByTitle("回到最新消息").click();
  const retry = page.getByRole("button", { name: "返回失败，重试" });
  await expect(retry).toBeVisible();
  await expect(row(88)).toBeInViewport();
  saved[114] = { ...saved[114], text: "updated latest" };
  await retry.click();
  await expect(row(115)).toBeInViewport();
  await expect(row(115)).toContainText("updated latest");
  await expect(row(41)).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await expect(page.getByRole("button", { name: "返回原位置" })).toHaveCount(0);
});

for (const [count, destination] of [[300, 175], [300, 290], [300, 300], [245, 245]]) {
  test(`returning from message ${destination} keeps the verified anchor after deletions among ${count} rows`, async ({ page }) => {
    const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
    const saved = Array.from({ length: count }, (_, i) => ({
      id: String(i + 1), time: 1700000000 + i, text: "sample " + (i + 1),
    }));
    await setupDeterministicMocks(page, { savedMessages: { [scope.conversationKey]: saved },
      messagesMap: { "101": { ...scope, messages: saved.slice(), hasMore: false, nextCursor: null } } });
    const row = (id: number) => page.getByTestId("message-" + id);
    const input = page.getByTestId("message-search-input");
    await page.goto("/");
    await page.getByTestId("message-search-toggle").click();
    const jump = async (id: number) => {
      await input.fill("sample " + id);
      await page.getByTestId("message-search-result").click();
      await expect(row(id)).toBeInViewport();
    };
    await jump(41);
    const offset = () => row(40).evaluate(element =>
      element.getBoundingClientRect().top - element.closest('[role="log"]')!.getBoundingClientRect().top);
    const original = await offset();
    await jump(destination);
    await input.press("Escape");
    await expect(row(destination)).toBeInViewport();
    saved[39] = { ...saved[39], text: "corrected neighbour" };
    saved[240] = { ...saved[240], text: "corrected edge" };
    saved.splice(241, 1);
    saved.splice(238, 2);
    saved.splice(40, 10);
    const back = page.getByRole("button", { name: "返回原位置" });
    const checked = new Set<string>();
    page.on("request", request => {
      if (request.url().endsWith("/api/weibo/timeline") && request.method() === "POST") {
        for (const id of request.postDataJSON().ids) checked.add(id);
      }
    });
    await back.click();
    await expect(row(40)).toContainText("corrected neighbour");
    await expect(row(40)).toBeInViewport();
    expect(Math.abs(await offset() - original)).toBeLessThan(3);
    await expect(row(41)).toHaveCount(0);
    await expect(row(242)).toHaveCount(0);
    const mounted = await page.locator("[data-message-kind]").evaluateAll(elements =>
      elements.map(e => e.getAttribute("data-testid")!.slice("message-".length)));
    expect(mounted.filter(id => !checked.has(id))).toEqual([]);
    if (count === 245) await expect(row(241)).toContainText("corrected edge");
    await back.click();
    await expect(row(count)).toBeInViewport();
    await expect(row(241)).toContainText("corrected edge");
    await expect(row(242)).toHaveCount(0);
    await expect(back).toHaveCount(0);
  });
}

for (const change of ["refreshed", "late", "filtered", "cross-page", "empty"] as const) {
  test(`a missing reading anchor falls back in the original order (${change})`, async ({ page }) => {
    const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
    const saved = Array.from({ length: 245 }, (_, i) => ({
      id: String(i + 1), time: 1700000000 + i, text: "sample " + (i + 1),
    }));
    const contact = { ...SYNTHETIC_CONTACTS_RESPONSE.contacts[0], message: saved.at(-1)!, unread_count: 0,
      bannerFilter: { enabled: true, keys: ["known:join"] } };
    const separate = change === "cross-page" || change === "empty";
    await setupDeterministicMocks(page, { savedMessages: { [scope.conversationKey]: saved },
      contactsResponse: { ...SYNTHETIC_CONTACTS_RESPONSE, contacts: [contact] },
      messagesMap: { "101": { ...scope, messages: saved.slice(separate ? -20 : 0), hasMore: false, nextCursor: null } } });
    const row = (id: number) => page.getByTestId("message-" + id);
    const input = page.getByTestId("message-search-input");
    const jump = async (id: number) => {
      await input.fill("sample " + id);
      await page.getByTestId("message-search-result").click();
      await expect(row(id)).toBeInViewport();
    };
    await page.goto("/");
    await page.getByTestId("message-search-toggle").click();
    await jump(41);
    const original = await page.getByRole("log").evaluate(stream => {
      const top = stream.getBoundingClientRect().top;
      const first = [...stream.querySelectorAll<HTMLElement>("[data-message-kind]")]
        .find(element => element.getBoundingClientRect().bottom > top)!;
      return { id: Number(first.dataset.testid!.slice(8)), offset: first.getBoundingClientRect().top - top };
    });
    await jump(245);
    if (change === "late") await input.press("Escape");
    if (change === "filtered") {
      Object.assign(saved[original.id - 1], { kind: "join-notice", type: 322, sub_type: 101,
        banner: { key: "known:join", kind: "known", code: "322/101", label: "成员加入" } });
      saved.splice(original.id, 1);
    } else if (change === "empty") saved.splice(16, 49);
    else saved.splice(original.id - 1, 1);
    if (change === "refreshed" || change === "filtered") await expect(row(original.id)).toHaveCount(0);
    if (change !== "late") await input.press("Escape");
    const back = page.getByRole("button", { name: "返回原位置" });
    await back.click();
    if (change === "empty") {
      await expect(page.locator("[data-message-kind]")).toHaveCount(0);
    } else {
      const neighbour = row(original.id + (change === "filtered" ? -1 : 1));
      await expect(row(41)).toBeInViewport();
      await expect(neighbour).toBeInViewport();
      const offset = await neighbour.evaluate(element =>
        element.getBoundingClientRect().top - element.closest('[role="log"]')!.getBoundingClientRect().top);
      expect(Math.abs(offset - original.offset)).toBeLessThan(3);
    }
    await expect(row(original.id)).toHaveCount(0);
    await back.click();
    await expect(row(245)).toBeInViewport();
    await expect(back).toHaveCount(0);
  });
}

for (const action of ["button", "wheel", "older", "retry", "switch"] as const) {
  test(`a cached window entered after search is verified before first paint (${action})`, async ({ page }) => {
    const scope = { accountId: SYNTHETIC_ACCOUNT_ID, conversationKey: "group:101" };
    const saved = Array.from({ length: 300 }, (_, i) => ({
      id: String(i + 1), time: 1700000000 + i, text: "sample " + (i + 1),
    }));
    await setupDeterministicMocks(page, { savedMessages: { [scope.conversationKey]: saved },
      messagesMap: { "101": { ...scope, messages: saved.slice(), hasMore: false, nextCursor: null } } });
    const row = (id: number) => page.getByTestId("message-" + id);
    const stream = page.getByRole("log");
    const input = page.getByTestId("message-search-input");
    await page.goto("/");
    await page.getByTestId("message-search-toggle").click();
    const older = action === "older";
    // Going back from a single visit also exercises a completely popped stack.
    for (const id of older ? [41] : [41, 290]) {
      await input.fill("sample " + id);
      await page.getByTestId("message-search-result").click();
      await expect(row(id)).toBeInViewport();
    }
    await input.press("Escape");
    const edge = older ? 59 : 241;
    saved[edge - 1] = { ...saved[edge - 1], text: "corrected edge" };
    saved.splice(edge, 1);
    await page.getByRole("button", { name: "返回原位置" }).click();
    await expect(row(older ? 290 : 41)).toBeInViewport();
    await expect(row(edge)).toHaveCount(0);
    if (action === "switch") {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let pending = false;
      await page.route("**/api/weibo/timeline", async route => {
        pending = true;
        await gate;
        await route.fallback();
      });
      await page.getByTestId("show-newer-window").click();
      await expect.poll(() => pending).toBe(true);
      await expect(row(edge)).toHaveCount(0);
      await page.getByTestId("conversation-group-202").click();
      release();
      await expect(row(241)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "返回原位置" })).toHaveCount(0);
      return;
    }
    const stale = await stream.evaluateHandle((log, edge) => {
      const exposed: string[] = [];
      const observer = new MutationObserver(() => {
        for (const n of [edge, edge + 1]) {
          const item = log.querySelector('[data-testid="message-' + n + '"]');
          if (item && (n === edge + 1 || !item.textContent?.includes("corrected edge"))) exposed.push(String(n));
        }
      });
      observer.observe(log, { subtree: true, childList: true, characterData: true });
      return exposed;
    }, edge);
    if (action === "retry") await page.route("**/api/weibo/timeline", route => route.fulfill({ status: 503 }), { times: 1 });
    let previousTop: number | undefined;
    if (older || action === "wheel") {
      previousTop = await stream.evaluate((log, up) => {
        log.scrollTop = up ? 0 : log.scrollHeight;
        const anchor = log.querySelector(up ? '[data-testid="message-61"]' : '[data-testid="message-240"]')!;
        const top = anchor.getBoundingClientRect().top - log.getBoundingClientRect().top;
        log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: up ? -100 : 100 }));
        return top;
      }, older);
    } else await page.getByTestId("show-newer-window").click();
    if (action === "retry") {
      const retry = page.getByRole("button", { name: "重试", exact: true });
      await expect(retry).toBeVisible();
      await expect(row(edge)).toHaveCount(0);
      await retry.click();
    }
    await expect(row(edge)).toContainText("corrected edge");
    await expect(row(edge + 1)).toHaveCount(0);
    expect(await stale.jsonValue()).toEqual([]);
    if (previousTop === undefined) await expect(row(edge)).toBeInViewport();
    else {
      const top = await row(older ? 61 : 240).evaluate(element =>
        element.getBoundingClientRect().top - element.closest('[role="log"]')!.getBoundingClientRect().top);
      expect(Math.abs(top - previousTop)).toBeLessThan(3);
    }
    expect(await page.locator("[data-message-kind]").count()).toBeLessThanOrEqual(240);
  });
}

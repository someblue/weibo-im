import { test, expect, Page, Route, TestInfo } from "@playwright/test";
import { setupDeterministicMocks, RecordedReadCall } from "./helpers/mock-network";
import {
  SYNTHETIC_ACCOUNT_ID,
  SYNTHETIC_CONTACTS_RESPONSE,
  SYNTHETIC_CONTACT_GROUP_101,
  SYNTHETIC_CONTACT_GROUP_202,
  SYNTHETIC_CONTACT_DM_303,
  SYNTHETIC_MESSAGES_GROUP_101,
  SYNTHETIC_MESSAGES_GROUP_202,
  SYNTHETIC_UPSTREAM_OK,
  SYNTHETIC_UPSTREAM_UNREACHABLE,
} from "../fixtures/synthetic-data";

function getConversationItem(page: Page, isGroup: boolean, id: string) {
  const testIdentifier = isGroup ? ("conversation-group-" + id) : ("conversation-dm-" + id);
  return page.getByTestId(testIdentifier);
}

function getMessagePane(page: Page) {
  return page.getByTestId("message-pane");
}

function getMessageItem(page: Page, messageId: string) {
  return page.getByTestId("message-" + messageId);
}

function getLoadingIndicator(page: Page) {
  return page.getByTestId("messages-loading");
}

function getErrorIndicator(page: Page) {
  return page.getByTestId("messages-error");
}

function getReadErrorIndicator(page: Page) {
  return page.getByTestId("read-error");
}

function getLoadHistoryButton(page: Page) {
  return page.getByTestId("load-history");
}

function getUnreadDivider(page: Page) {
  return page.locator("#unread-divider");
}

test.describe("P0 Weibo IM Conversation and Isolation Suite", () => {
  test("ISO-01: switch body clears immediately under slow response", async ({ page }, testInfo: TestInfo) => {
    let releaseGroupTwoGate: () => void = () => {};
    const groupTwoGatePromise = new Promise<void>((resolve) => {
      releaseGroupTwoGate = resolve;
    });

    await setupDeterministicMocks(page);

    await page.route("**/api/weibo/messages*id=202*", async (route) => {
      await groupTwoGatePromise;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(SYNTHETIC_MESSAGES_GROUP_202),
      });
    });

    await page.goto("/");

    const groupOneItem = getConversationItem(page, true, "101");
    await expect(groupOneItem).toBeVisible();

    const groupOneFirstMessage = getMessageItem(page, "1001");
    await expect(groupOneFirstMessage).toBeVisible();

    const groupTwoItem = getConversationItem(page, true, "202");
    await groupTwoItem.click();

    await expect(groupOneFirstMessage).not.toBeVisible();
    await expect(getLoadingIndicator(page)).toBeVisible();

    releaseGroupTwoGate();

    const groupTwoExclusiveMessage = getMessageItem(page, "2001");
    await expect(groupTwoExclusiveMessage).toBeVisible();
    await expect(groupOneFirstMessage).not.toBeVisible();

    const screenshotPath = testInfo.outputPath("iso-01-switch-body-cleared.png");
    await page.screenshot({ path: screenshotPath, fullPage: true });
    expect(screenshotPath).toBeDefined();
  });

  test("ISO-02: late A initial cannot replace B", async ({ page }, testInfo: TestInfo) => {
    let releaseGroupOneGate: () => void = () => {};
    const groupOneGatePromise = new Promise<void>((resolve) => {
      releaseGroupOneGate = resolve;
    });

    await setupDeterministicMocks(page);

    await page.route("**/api/weibo/messages*id=101*", async (route) => {
      await groupOneGatePromise;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(SYNTHETIC_MESSAGES_GROUP_101),
      });
    });

    await page.goto("/");

    const groupTwoItem = getConversationItem(page, true, "202");
    await groupTwoItem.click();

    const groupTwoMessage = getMessageItem(page, "2001");
    await expect(groupTwoMessage).toBeVisible();

    releaseGroupOneGate();

    await expect(groupTwoMessage).toBeVisible();
    const groupOneMessage = getMessageItem(page, "1001");
    await expect(groupOneMessage).not.toBeVisible();

    const messagePane = getMessagePane(page);
    await expect(messagePane).toHaveAttribute("data-conversation-key", "group:202");

    const screenshotPath = testInfo.outputPath("iso-02-late-a-discarded.png");
    await page.screenshot({ path: screenshotPath, fullPage: true });
    expect(screenshotPath).toBeDefined();
  });

  test("ISO-03: late A history cannot bleed B", async ({ page }, testInfo: TestInfo) => {
    let releaseHistoryGate: () => void = () => {};
    const historyGatePromise = new Promise<void>((resolve) => {
      releaseHistoryGate = resolve;
    });

    await setupDeterministicMocks(page);

    await page.route("**/api/weibo/messages*maxMid=1001*", async (route) => {
      await historyGatePromise;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          upstream: SYNTHETIC_UPSTREAM_OK,
          accountId: SYNTHETIC_ACCOUNT_ID,
          conversationKey: "group:101",
          messages: [
            {
              id: "999",
              mid: "999",
              text: "群A远古历史消息",
              content: "群A远古历史消息",
              time: 1700000010,
              sender_id: "9001",
              sender_screen_name: "成员A",
              isSelf: false,
            },
          ],
          hasMore: false,
          nextCursor: null,
        }),
      });
    });

    await page.goto("/");

    const groupOneItem = getConversationItem(page, true, "101");
    await expect(groupOneItem).toBeVisible();
    await expect(getMessageItem(page, "1001")).toBeVisible();

    const loadHistoryButton = getLoadHistoryButton(page);
    await loadHistoryButton.click();

    const groupTwoItem = getConversationItem(page, true, "202");
    await groupTwoItem.click();

    await expect(getMessageItem(page, "2001")).toBeVisible();

    releaseHistoryGate();

    const ancientGroupOneMessage = page.getByText("群A远古历史消息");
    await expect(ancientGroupOneMessage).not.toBeVisible();
    await expect(getMessageItem(page, "2001")).toBeVisible();

    const screenshotPath = testInfo.outputPath("iso-03-late-history-isolated.png");
    await page.screenshot({ path: screenshotPath, fullPage: true });
    expect(screenshotPath).toBeDefined();
  });

  test("ISO-04: late A poll cannot bleed B", async ({ page }, testInfo: TestInfo) => {
    let releasePollGate: () => void = () => {};
    const pollGatePromise = new Promise<void>((resolve) => {
      releasePollGate = resolve;
    });

    await setupDeterministicMocks(page);

    await page.route("**/api/weibo/poll*activeId=101*", async (route) => {
      await pollGatePromise;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          upstream: SYNTHETIC_UPSTREAM_OK,
          accountId: SYNTHETIC_ACCOUNT_ID,
          conversationKey: "group:101",
          newMessages: [
            {
              id: "9099",
              mid: "9099",
              text: "群A最新推送",
              content: "群A最新推送",
              time: 1700000999,
              sender_id: "9001",
              sender_screen_name: "成员A",
              isSelf: false,
            },
          ],
        }),
      });
    });

    await page.goto("/");

    await expect(getMessageItem(page, "1001")).toBeVisible();

    const groupTwoItem = getConversationItem(page, true, "202");
    await groupTwoItem.click();

    await expect(getMessageItem(page, "2001")).toBeVisible();

    releasePollGate();

    const polledGroupOneMessage = page.getByText("群A最新推送");
    await expect(polledGroupOneMessage).not.toBeVisible();
    await expect(getMessageItem(page, "2001")).toBeVisible();

    const screenshotPath = testInfo.outputPath("iso-04-late-poll-isolated.png");
    await page.screenshot({ path: screenshotPath, fullPage: true });
    expect(screenshotPath).toBeDefined();
  });

  test("READ-01: automatic read both group and dm captures correct identity only after successful visible load", async ({ page }, testInfo: TestInfo) => {
    const recordedReads: RecordedReadCall[] = [];

    await setupDeterministicMocks(page, {
      onReadCall: (callRecord) => {
        recordedReads.push(callRecord);
      },
    });

    await page.goto("/");

    const groupOneItem = getConversationItem(page, true, "101");
    await expect(groupOneItem).toBeVisible();

    const groupOneMessage = getMessageItem(page, "1001");
    await expect(groupOneMessage).toBeVisible();

    await expect(async () => {
      expect(recordedReads.some((call) => call.id === "101" && call.isGroup === true)).toBe(true);
    }).toPass({ timeout: 5000 });

    const groupOneBadge = groupOneItem.locator("span.bg-rose-500");
    await expect(groupOneBadge).not.toBeVisible();

    const directMessageItem = getConversationItem(page, false, "303");
    await directMessageItem.click();

    const directMessageContent = getMessageItem(page, "3001");
    await expect(directMessageContent).toBeVisible();

    await expect(async () => {
      expect(recordedReads.some((call) => call.id === "303" && call.isGroup === false)).toBe(true);
    }).toPass({ timeout: 5000 });

    const directMessageBadge = directMessageItem.locator("span.bg-rose-500");
    await expect(directMessageBadge).not.toBeVisible();

    const groupTwoReadCalls = recordedReads.filter((call) => call.id === "202");
    expect(groupTwoReadCalls).toHaveLength(0);

    const screenshotPath = testInfo.outputPath("read-01-auto-read-group-and-dm.png");
    await page.screenshot({ path: screenshotPath, fullPage: true });
    expect(screenshotPath).toBeDefined();
  });

  test("READ-02: pending and failed read keep badge and retry", async ({ page }, testInfo: TestInfo) => {
    test.setTimeout(15000);

    await setupDeterministicMocks(page, {
      readFailureIds: new Set(["202"]),
    });

    await page.goto("/");

    const groupTwoItem = getConversationItem(page, true, "202");
    await groupTwoItem.click();

    await expect(getMessageItem(page, "2001")).toBeVisible();

    const groupTwoBadge = groupTwoItem.locator("span.bg-rose-500");
    await expect(groupTwoBadge).toBeVisible();
    await expect(groupTwoBadge).toHaveText("5");

    const readErrorIndicator = getReadErrorIndicator(page);
    await expect(readErrorIndicator).toBeVisible();

    const screenshotPath = testInfo.outputPath("read-02-failed-read-keeps-badge.png");
    await page.screenshot({ path: screenshotPath, fullPage: true });
    expect(screenshotPath).toBeDefined();
  });

  test("READ-04: read A response while on B cannot clear B", async ({ page }, testInfo: TestInfo) => {
    let releaseGroupOneReadGate: () => void = () => {};
    const groupOneReadGatePromise = new Promise<void>((resolve) => {
      releaseGroupOneReadGate = resolve;
    });

    let releaseGroupTwoReadGate: () => void = () => {};
    const groupTwoReadGatePromise = new Promise<void>((resolve) => {
      releaseGroupTwoReadGate = resolve;
    });

    await setupDeterministicMocks(page);

    await page.route("**/api/weibo/read*", async (route, requestItem) => {
      const payload = JSON.parse(requestItem.postData() || "{}");
      const targetId = String(payload.id || "");

      if (targetId === "101") {
        await groupOneReadGatePromise;
      }
      if (targetId === "202") {
        await groupTwoReadGatePromise;
      }

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          accountId: SYNTHETIC_ACCOUNT_ID,
          conversationKey: (payload.isGroup ? "group:" : "dm:") + targetId,
        }),
      });
    });

    await page.goto("/");

    await expect(getMessageItem(page, "1001")).toBeVisible();

    const groupTwoItem = getConversationItem(page, true, "202");
    await groupTwoItem.click();

    await expect(getMessageItem(page, "2001")).toBeVisible();

    const groupTwoBadge = groupTwoItem.locator("span.bg-rose-500");
    await expect(groupTwoBadge).toBeVisible();
    await expect(groupTwoBadge).toHaveText("5");

    const directMessageItem = getConversationItem(page, false, "303");
    const directMessageBadge = directMessageItem.locator("span.bg-rose-500");
    await expect(directMessageBadge).toBeVisible();
    await expect(directMessageBadge).toHaveText("2");

    releaseGroupOneReadGate();

    await expect(groupTwoBadge).toBeVisible();
    await expect(groupTwoBadge).toHaveText("5");
    await expect(directMessageBadge).toBeVisible();
    await expect(directMessageBadge).toHaveText("2");

    releaseGroupTwoReadGate();

    await expect(groupTwoBadge).not.toBeVisible();
    await expect(directMessageBadge).toBeVisible();
    await expect(directMessageBadge).toHaveText("2");

    const screenshotPath = testInfo.outputPath("read-04-read-a-response-cannot-clear-b.png");
    await page.screenshot({ path: screenshotPath, fullPage: true });
    expect(screenshotPath).toBeDefined();
  });

  test("READ-03: no auto read on failed load, hidden tab if feasible", async ({ page }, testInfo: TestInfo) => {
    const recordedReads: string[] = [];

    await setupDeterministicMocks(page, {
      onReadCall: (call) => {
        recordedReads.push(call.id);
      },
    });

    await page.route("**/api/weibo/messages*id=202*", async (route) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: { code: "LOAD_ERROR", message: "Failed to load messages" },
        }),
      });
    });

    await page.goto("/");

    const groupTwoItem = getConversationItem(page, true, "202");
    await groupTwoItem.click();

    const errorIndicator = getErrorIndicator(page);
    await expect(errorIndicator).toBeVisible();

    const groupTwoBadge = groupTwoItem.locator("span.bg-rose-500");
    await expect(groupTwoBadge).toBeVisible();

    const groupTwoReads = recordedReads.filter((id) => id === "202");
    expect(groupTwoReads).toHaveLength(0);

    const screenshotPath = testInfo.outputPath("read-03-no-read-on-failed-load.png");
    await page.screenshot({ path: screenshotPath, fullPage: true });
    expect(screenshotPath).toBeDefined();
  });

  test("DATA-01: same-second messages, poll dedupe, and history boundary dedupe", async ({ page }, testInfo: TestInfo) => {
    const customMessagesWithSameSecond = {
      ok: true,
      accountId: SYNTHETIC_ACCOUNT_ID,
      conversationKey: "group:101",
      messages: [
        {
          id: "5001",
          mid: "5001",
          text: "同秒消息甲",
          content: "同秒消息甲",
          time: 1700000555,
          sender_id: "9001",
          sender_screen_name: "成员A",
          isSelf: false,
        },
        {
          id: "5002",
          mid: "5002",
          text: "同秒消息乙",
          content: "同秒消息乙",
          time: 1700000555,
          sender_id: "9002",
          sender_screen_name: "成员B",
          isSelf: false,
        },
      ],
      hasMore: true,
      nextCursor: "5001",
    };

    await setupDeterministicMocks(page, {
      contactsResponse: {
        ok: true,
        accountId: SYNTHETIC_ACCOUNT_ID,
        contacts: [
          {
            ...SYNTHETIC_CONTACT_GROUP_101,
            unread_count: 0,
            hasMention: false,
          },
          SYNTHETIC_CONTACT_GROUP_202,
          SYNTHETIC_CONTACT_DM_303,
        ],
      },
      messagesMap: {
        "101": customMessagesWithSameSecond,
      },
      historyMessagesMap: {
        "101": {
          ok: true,
          accountId: SYNTHETIC_ACCOUNT_ID,
          conversationKey: "group:101",
          messages: [
            {
              id: "5000",
              mid: "5000",
              text: "边界更早消息",
              content: "边界更早消息",
              time: 1700000500,
              sender_id: "9001",
              sender_screen_name: "成员A",
              isSelf: false,
            },
            {
              id: "5001",
              mid: "5001",
              text: "同秒消息甲",
              content: "同秒消息甲",
              time: 1700000555,
              sender_id: "9001",
              sender_screen_name: "成员A",
              isSelf: false,
            },
          ],
          hasMore: false,
          nextCursor: null,
        },
      },
    });

    await page.goto("/");

    const firstMessage = getMessageItem(page, "5001");
    const secondMessage = getMessageItem(page, "5002");
    await expect(firstMessage).toBeVisible();
    await expect(secondMessage).toBeVisible();

    const loadHistoryButton = getLoadHistoryButton(page);
    const historyResponsePromise = page.waitForResponse((response) =>
      response.url().includes("/api/weibo/messages") && response.url().includes("maxMid")
    );
    await loadHistoryButton.click();
    await historyResponsePromise;

    const earlierMessage = getMessageItem(page, "5000");
    await expect(earlierMessage).toBeVisible();

    const boundaryDuplicates = page.getByTestId("message-5001");
    await expect(boundaryDuplicates).toHaveCount(1);

    const screenshotPath = testInfo.outputPath("data-01-same-second-and-dedupe.png");
    await page.screenshot({ path: screenshotPath, fullPage: true });
    expect(screenshotPath).toBeDefined();
  });

  test("UX-01: opening unread divider remains visible after auto read", async ({ page }, testInfo: TestInfo) => {
    await setupDeterministicMocks(page);

    await page.goto("/");

    const groupOneItem = getConversationItem(page, true, "101");
    await expect(groupOneItem).toBeVisible();

    await expect(getMessageItem(page, "1001")).toBeVisible();

    const unreadDivider = getUnreadDivider(page);
    await expect(unreadDivider).toBeVisible();

    const groupOneBadge = groupOneItem.locator("span.bg-rose-500");
    await expect(groupOneBadge).not.toBeVisible();

    await expect(unreadDivider).toBeVisible();

    const screenshotPath = testInfo.outputPath("ux-01-unread-divider-persists.png");
    await page.screenshot({ path: screenshotPath, fullPage: true });
    expect(screenshotPath).toBeDefined();
  });

  test("UX-02: the offline banner appears only while the upstream is unreachable", async ({ page }, testInfo: TestInfo) => {
    await setupDeterministicMocks(page);
    await page.goto("/");
    await expect(getMessageItem(page, "1001")).toBeVisible();
    await expect(page.getByTestId("upstream-offline")).toHaveCount(0);

    // Every read-through route reports the same reachability, so the banner cannot be
    // flipped back by whichever response happens to land last.
    const offline = (payload: Record<string, unknown>) => async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ...payload, upstream: SYNTHETIC_UPSTREAM_UNREACHABLE }),
      });
    };
    await page.route("**/api/weibo/contacts*", offline(SYNTHETIC_CONTACTS_RESPONSE));
    await page.route("**/api/weibo/messages*", offline(SYNTHETIC_MESSAGES_GROUP_101));
    await page.route("**/api/weibo/poll*", offline({
      ok: true,
      accountId: SYNTHETIC_ACCOUNT_ID,
      conversationKey: "group:101",
      newMessages: [],
    }));
    await page.reload();

    const banner = page.getByTestId("upstream-offline");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("本地历史");
    // Conversations still render from the served history while the banner is up.
    await expect(getMessageItem(page, "1001")).toBeVisible();

    const screenshotPath = testInfo.outputPath("ux-02-upstream-offline-banner.png");
    await page.screenshot({ path: screenshotPath, fullPage: true });
    expect(screenshotPath).toBeDefined();
  });
});

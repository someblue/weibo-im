import { expect, test } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";
import { SYNTHETIC_ACCOUNT_ID, SYNTHETIC_UPSTREAM_OK } from "../fixtures/synthetic-data";

const attachmentUrl =
  "https://upload.api.weibo.com/2/mss/msget?fid=synthetic_file_fid&source=209678993";

const FILE_MESSAGES = {
  ok: true,
  accountId: SYNTHETIC_ACCOUNT_ID,
  conversationKey: "group:101",
  messages: [
    {
      id: "9201",
      mid: "9201",
      type: 321,
      text: "文件消息",
      content: "文件消息",
      media_type: 5,
      fids: ["synthetic_file_fid"],
      time: 1700000600,
      sender_id: "9001",
      from_uid: "9001",
      sender_screen_name: "群主甲",
      recall_status: 0,
      isSelf: false,
    },
  ],
  upstream: SYNTHETIC_UPSTREAM_OK,
  hasMore: false,
  nextCursor: null,
};

test("typed file shows metadata and reports success only after the save API completes", async ({
  page,
}) => {
  await setupDeterministicMocks(page, { messagesMap: { "101": FILE_MESSAGES } });

  let savedUrl = "";
  await page.route("**/api/file*", async (route, request) => {
    if (request.method() === "POST") {
      savedUrl = (JSON.parse(request.postData() || "{}") as { url?: string }).url || "";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          file: { filename: "九月操作心得.docx", byteLength: 446669 },
        }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        file: {
          filename: "九月操作心得.docx",
          byteLength: 446669,
          contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        },
      }),
    });
  });

  await page.goto("/");

  const row = page.getByTestId("message-9201");
  const file = row.locator('[data-slot="message-file"]');
  await expect(file).toBeVisible();
  await expect(file).toContainText("九月操作心得.docx");
  await expect(file).toContainText("436.2 KB");
  await expect(row.locator('[data-slot="message-image"]')).toHaveCount(0);

  await file.locator('[data-slot="message-file-download"]').click();
  await expect(file).toContainText("已保存到下载文件夹 · 436.2 KB");
  expect(savedUrl).toBe(attachmentUrl);
});

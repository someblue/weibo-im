import { expect, Page, test, TestInfo } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";

/**
 * Agent sidebar acceptance against the fake ACP agent (ADR-0003 "Verification").
 *
 * `playwright.config.ts` points the dev server's `WEIBO_IM_ADAPTER_ROOT` at a generated adapter
 * tree whose entry points are `tests/fixtures/fake-acp-agent.mjs`, so `/api/agent/*` runs the
 * real routes, the real process manager and the real SSE stream without a Claude or Codex
 * install anywhere in the picture. IM routes stay browser-mocked as in the other suites.
 */

const AGENT_TIMEOUT = 30000;

async function openPanel(page: Page): Promise<void> {
  await setupDeterministicMocks(page);
  await page.goto("/");
  await expect(page.getByTestId("conversation-group-101")).toBeVisible();
  await page.getByTestId("agent-panel-toggle").click();
  await expect(page.getByTestId("agent-panel")).toBeVisible();
}

/** Creates a session on the fake Claude adapter and waits for its stream to go live. */
async function createSession(page: Page): Promise<void> {
  if (!(await page.getByTestId("agent-new-session-form").isVisible())) {
    await page.getByTestId("agent-new-session").click();
  }
  const claude = page.getByTestId("agent-choice-claude");
  await expect(claude).toBeEnabled({ timeout: AGENT_TIMEOUT });
  await claude.click();
  await page.getByTestId("agent-create-submit").click();
  await expect(page.getByTestId("agent-transcript")).toBeVisible({ timeout: AGENT_TIMEOUT });
  await expect(page.getByTestId("agent-phase")).toHaveAttribute("data-phase", "live", {
    timeout: AGENT_TIMEOUT,
  });
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByTestId("agent-composer-input").fill(text);
  await page.getByTestId("agent-send").click();
}

function transcript(page: Page) {
  return page.getByTestId("agent-transcript");
}

test.describe("Agent sidebar acceptance with the fake ACP agent", () => {
  test("AGT-01: create a session, stream a turn and see the reply", async ({ page }, testInfo: TestInfo) => {
    await openPanel(page);
    await createSession(page);

    // A brand new session has no transcript until the first prompt.
    await expect(page.getByTestId("agent-entry-text")).toHaveCount(0);

    await send(page, "帮我看看这个群在聊什么");
    // The prompt is echoed locally; the adapter only replays it on `session/load`.
    await expect(page.getByTestId("agent-entry-user")).toContainText("帮我看看这个群在聊什么");
    // The injected context tag is protocol, not conversation, so it stays out of the bubble.
    await expect(page.getByTestId("agent-entry-user")).not.toContainText("weibo-im-context");

    await expect(transcript(page)).toContainText("echo:", { timeout: 15000 });
    // The server injected the IM binding, so the agent saw the conversation identity.
    await expect(transcript(page)).toContainText("group:101");
    // The turn finished normally: the stop button is gone and the busy line cleared.
    await expect(page.getByTestId("agent-send")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("agent-busy")).toHaveCount(0);

    // The session index picked up the title derived from the first prompt.
    await expect(page.getByTestId("agent-session-list")).toContainText("帮我看看这个群在聊什么", {
      timeout: 15000,
    });

    await testInfo.attach("agent-panel-streamed-turn", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("AGT-02: the stop button cancels a running turn", async ({ page }) => {
    await openPanel(page);
    await createSession(page);

    // `[hang]` makes the fake agent wait for `session/cancel` before it answers.
    await send(page, "[hang] 慢慢想");
    await expect(transcript(page)).toContainText("echo:", { timeout: 15000 });
    const stop = page.getByTestId("agent-stop");
    await expect(stop).toBeVisible();
    await expect(page.getByTestId("agent-busy")).toBeVisible();

    await stop.click();
    await expect(page.getByTestId("agent-entry-notice")).toContainText("已停止本回合", {
      timeout: 15000,
    });
    await expect(page.getByTestId("agent-send")).toBeVisible();
    await expect(page.getByTestId("agent-busy")).toHaveCount(0);
  });

  test("AGT-03: a permission request is one transcript line and never a dialog", async ({ page }) => {
    await openPanel(page);
    await createSession(page);

    let dialogs = 0;
    page.on("dialog", (dialog) => {
      dialogs += 1;
      void dialog.dismiss();
    });

    await send(page, "[permission] 读取会话");
    await expect(page.getByTestId("agent-entry-permission")).toContainText("已自动允许", {
      timeout: 15000,
    });
    // Full access answers `allow_always` without asking, which the agent reports back.
    await expect(transcript(page)).toContainText("permission:selected:always", { timeout: 15000 });
    expect(dialogs).toBe(0);
  });

  test("AGT-04: reopening a session after a reload replays it from the event stream", async ({
    page,
  }, testInfo: TestInfo) => {
    await openPanel(page);
    await createSession(page);
    await send(page, "[title:回放验收] 第一轮提问");
    // The question is on screen as the user's own bubble from the moment it is sent.
    await expect(page.getByTestId("agent-entry-user")).toContainText("第一轮提问");
    await expect(transcript(page)).toContainText("echo:", { timeout: 15000 });
    await expect(page.getByTestId("agent-session-list")).toContainText("回放验收", { timeout: 15000 });

    await page.reload();
    await expect(page.getByTestId("conversation-group-101")).toBeVisible();
    await page.getByTestId("agent-panel-toggle").click();

    // Nothing was kept in the browser: what shows up below arrived over the event stream.
    const historic = page.getByTestId("agent-session-list").getByText("回放验收");
    await expect(historic).toBeVisible({ timeout: 15000 });
    await historic.click();

    await expect(page.getByTestId("agent-phase")).toHaveAttribute("data-phase", "live", {
      timeout: AGENT_TIMEOUT,
    });
    // The adapter is still alive, so the replay is its in-memory event log, which holds the
    // answer but no `user_message_chunk`: assert the agent's own bubble rather than the text
    // anywhere in the panel, which the reply would satisfy on its own.
    await expect(page.getByTestId("agent-entry-text").first()).toContainText("第一轮提问");

    await testInfo.attach("agent-panel-replayed-session", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("AGT-05: a crashed adapter reconnects through session/load and replays the history", async ({
    page,
  }, testInfo: TestInfo) => {
    await openPanel(page);
    await createSession(page);
    await send(page, "第一轮已落盘");
    await expect(transcript(page)).toContainText("echo:", { timeout: 15000 });

    // `[crash]` kills the adapter mid-turn, which is the `PROCESS_EXITED` path.
    await send(page, "[crash]");
    await expect(page.getByTestId("agent-phase")).toHaveAttribute("data-phase", "disconnected", {
      timeout: 15000,
    });
    await expect(page.getByTestId("agent-disconnected")).toBeVisible();

    await testInfo.attach("agent-panel-disconnected", {
      body: await page.screenshot(),
      contentType: "image/png",
    });

    // Reconnecting respawns the adapter and replays through `session/load`, which is the only
    // path that carries the user's own messages back.
    await page.getByTestId("agent-reconnect").click();
    await expect(page.getByTestId("agent-phase")).toHaveAttribute("data-phase", "live", {
      timeout: AGENT_TIMEOUT,
    });
    // The replay rebuilt the transcript instead of appending to it: the first prompt comes
    // back through `session/load` exactly once, not twice next to the local echo.
    await expect(page.getByTestId("agent-entry-user").filter({ hasText: "第一轮已落盘" })).toHaveCount(1);
    await expect(transcript(page)).toContainText("echo:");
    // The prompt that killed the adapter is still on screen: it died before writing that turn
    // to its own history, so the panel is the only place that message still exists.
    await expect(page.getByTestId("agent-entry-user").filter({ hasText: "[crash]" })).toHaveCount(1);
  });

  test("AGT-06: switching sessions never leaks a transcript and never loses one", async ({
    page,
  }, testInfo: TestInfo) => {
    await openPanel(page);
    await createSession(page);
    await send(page, "会话甲的提问");
    await expect(page.getByTestId("agent-entry-user")).toContainText("会话甲的提问");
    await expect(transcript(page)).toContainText("echo:", { timeout: 15000 });

    await page.getByTestId("agent-new-session").click();
    await createSession(page);
    // The second session starts empty even though the first one is still alive.
    await expect(transcript(page)).not.toContainText("会话甲的提问");
    await send(page, "会话乙的提问");
    await expect(page.getByTestId("agent-entry-user")).toContainText("会话乙的提问");
    await expect(transcript(page)).toContainText("echo:", { timeout: 15000 });
    await expect(transcript(page)).not.toContainText("会话甲的提问");

    // Back to the first session: its adapter is still alive, so the replay is the event log,
    // which carries the answer but not the question. The panel has to bring its own copy of
    // what the user asked, or the agent is left answering something nobody can see.
    const first = page.getByTestId("agent-session-list").getByText("会话甲的提问");
    await expect(first).toBeVisible({ timeout: 15000 });
    await first.click();
    await expect(page.getByTestId("agent-phase")).toHaveAttribute("data-phase", "live", {
      timeout: AGENT_TIMEOUT,
    });
    await expect(page.getByTestId("agent-entry-user")).toHaveCount(1);
    await expect(page.getByTestId("agent-entry-user")).toContainText("会话甲的提问");
    await expect(transcript(page)).not.toContainText("会话乙的提问");

    await testInfo.attach("agent-panel-reselected-session", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("AGT-08: thinking stays collapsed until asked and a tool call reports its status", async ({
    page,
  }, testInfo: TestInfo) => {
    await openPanel(page);
    await createSession(page);

    // `[rich]` makes the fake agent emit a thought chunk and a tool call that completes.
    await send(page, "[rich] 帮我整理一下");

    const tool = page.getByTestId("agent-entry-tool");
    await expect(tool).toContainText("weibo-im messages", { timeout: 15000 });
    await expect(tool).toHaveAttribute("data-status", "completed", { timeout: 15000 });
    await expect(tool).toContainText("已完成");

    // The thought is summarised but not spelled out until the row is opened.
    const thinking = page.getByTestId("agent-entry-thinking");
    await expect(thinking).toBeVisible();
    await expect(thinking).toContainText("思考过程");
    await expect(thinking).not.toContainText("群成员较多");

    await thinking.getByRole("button").click();
    await expect(thinking).toContainText("群成员较多");

    await thinking.getByRole("button").click();
    await expect(thinking).not.toContainText("群成员较多");

    await testInfo.attach("agent-panel-tool-and-thinking", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("AGT-09: agent Markdown reaches the DOM instead of showing its source", async ({ page }) => {
    await openPanel(page);
    await createSession(page);
    await send(page, "[markdown] 总结一下");

    const answer = page.getByTestId("agent-entry-text").last();
    await expect(answer).toBeVisible({ timeout: AGENT_TIMEOUT });
    await expect(answer.locator("h2")).toHaveText("群聊摘要");
    await expect(answer.locator("strong")).toContainText("两件事");
    await expect(answer.locator("li")).toHaveCount(2);
    await expect(answer.locator("pre")).toContainText("weibo-im messages group:101");
    await expect(answer.locator("table td").first()).toHaveText("排期");
    await expect(answer.locator("blockquote")).toContainText("最近 50 条");
    // A link is safe to click out of a desktop shell.
    const link = answer.locator("a");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
    // The syntax itself must not survive as text.
    await expect(answer).not.toContainText("**两件事**");
  });

  test("AGT-10: the divider resizes the panel and the width survives a reload", async ({ page }) => {
    await openPanel(page);
    const panel = page.getByTestId("agent-panel");
    await expect(panel).toBeVisible();

    const before = (await panel.boundingBox())!.width;
    const handle = page.getByTestId("agent-panel-resizer");
    await expect(handle).toBeVisible();

    const grip = (await handle.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    // Dragging left widens the panel, because it is the right-hand pane.
    await page.mouse.move(grip.x - 160, grip.y + grip.height / 2, { steps: 12 });
    await page.mouse.up();

    await expect
      .poll(async () => (await panel.boundingBox())!.width, { timeout: 10000 })
      .toBeGreaterThan(before + 80);
    const widened = (await panel.boundingBox())!.width;

    // The open/closed state is deliberately not persisted, only the width is.
    await page.reload();
    await expect(page.getByTestId("conversation-group-101")).toBeVisible({ timeout: AGENT_TIMEOUT });
    await page.getByTestId("agent-panel-toggle").click();
    await expect(page.getByTestId("agent-panel")).toBeVisible({ timeout: AGENT_TIMEOUT });
    await expect
      .poll(async () => (await page.getByTestId("agent-panel").boundingBox())!.width, { timeout: 10000 })
      .toBeGreaterThan(widened - 24);
  });

  test("AGT-07: the model switcher reaches the agent and the panel collapses", async ({ page }) => {
    await openPanel(page);
    await createSession(page);

    const model = page.getByTestId("agent-model-select");
    await expect(model).toBeVisible({ timeout: 15000 });
    await model.selectOption("smart-1");
    await expect(model).toHaveValue("smart-1", { timeout: 15000 });
    // The fake agent cascades the effort choices from the model, proving the round trip landed.
    await expect(page.getByTestId("agent-effort-select").locator("option")).toHaveText([
      "medium",
      "high",
      "max",
    ]);

    await page.getByTestId("agent-panel-toggle").click();
    await expect(page.getByTestId("agent-panel")).toHaveCount(0);
    await expect(page.getByTestId("message-pane")).toBeVisible();
  });
});

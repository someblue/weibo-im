import { closeDatabases } from "@/server/store/close";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { closeSearchWorker } from "@/server/store/search-worker";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/weibo/search/route";
import { toUpsert } from "@/server/im/history";
import { getDatabase, resetStoreForTests, upsertMessages } from "@/server/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXIT_SESSION_EXPIRED, EXIT_SUCCESS, EXIT_USAGE } from "@/cli/errors";
import { runCli } from "@/cli/run";
import {
  createTestContext,
  makeMessage,
  makeSearchResponse,
  startMockServer,
  type MockServer,
} from "./helpers";

describe("weibo-im search", () => {
  let server: MockServer | null = null;

  afterEach(async () => {
    if (server !== null) {
      await server.close();
      server = null;
    }
  });

  it("matches the displayed local body before and after an edit in both output formats", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-search-"));
    vi.stubEnv("WEIBO_IM_DB", path.join(dir, "history.sqlite"));
    vi.stubEnv("WEIBO_COOKIE", "synthetic");
    vi.stubEnv("WEIBO_ACCOUNT_ID", "5566");
    try {
      resetStoreForTests();
      server = await startMockServer({
        "/api/cli/v2/search": async ({ query }) => {
          const response = await GET(new NextRequest("http://localhost/api/cli/v2/search?" + new URLSearchParams(query)));
          const json=await response.json(); delete json.accountId; return {status:response.status,json:{...json,uid:"5566",profile:null}};
        },
      });
      const url = server.url;
      const save = (id: string, content: string, recalled = false) =>
        upsertMessages("uid:5566", "group:123", [toUpsert({
          id, content, time: 1700000000, ...(recalled && { type: 344, recall_status: 1 }),
        })], 1700000000);
      async function check(query: string, id?: string, recalled = false) {
        const args = ["search", query, "--server", url];
        const table = createTestContext({ isTty: true });
        const json = createTestContext({ isTty: true });
        expect(await runCli(args, table.context)).toBe(EXIT_SUCCESS);
        expect(await runCli([...args, "--json"], json.context)).toBe(EXIT_SUCCESS);
        const result = JSON.parse(json.stdout());
        if (id) {
          expect.soft(table.stdoutLines().slice(1)).toEqual([expect.stringContaining("KEY"), expect.stringContaining(query)]);
          expect.soft(result).toMatchObject({ count: 1, hits: [{ message: { id, text: query, recalled } }] });
        } else {
          expect.soft(table.stdout()).toContain("No matches");
          expect.soft(result).toMatchObject({ count: 0, hits: [] });
        }
      }
      save("1", "旧稿甲");
      save("2", "对照丙");
      save("3", "留存丁");
      save("3", "对方撤回了一条消息", true);
      await check("旧稿甲", "1");
      await check("更正乙");
      save("1", "更正乙");
      await closeSearchWorker();
      resetStoreForTests();
      const rows = () => getDatabase().prepare("select * from messages order by message_id").all();
      const before = rows();
      expect(before[0]).toMatchObject({ preserved_text: "旧稿甲" });
      await check("旧稿甲");
      await check("更正乙", "1");
      await check("对照丙", "2");
      await check("留存丁", "3", true);
      await check("对方撤回了一条消息");
      expect(rows()).toEqual(before);
      save("1", "对方撤回了一条消息", true);
      await check("更正乙", "1", true);
      await check("旧稿甲");
    } finally {
      await server?.close();
      server = null;
      await closeDatabases();
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("explains local edits, recall archives and table truncation without connecting", async () => {
    const captured = createTestContext();
    expect(await runCli(["search", "--help"], captured.context)).toBe(EXIT_SUCCESS);
    expect(captured.stdout()).toContain("current local message body");
    expect(captured.stdout()).toContain("only the updated text matches");
    expect(captured.stdout()).toContain("body saved before recall");
    expect(captured.stdout()).toContain("--json for the full text");
  });

  it("forwards q, key and count and projects the hits", async () => {
    server = await startMockServer({
      "/api/cli/v2/search": {
        json: makeSearchResponse([
          { conversationKey: "group:123", message: makeMessage({ id: "77", text: "budget draft" }) },
        ]),
      },
    });
    const captured = createTestContext();

    const exitCode = await runCli(
      ["search", "budget", "--key", "group:123", "--count", "5", "--server", server.url],
      captured.context
    );

    expect(exitCode).toBe(EXIT_SUCCESS);
    expect(server.requestsFor("/api/cli/v2/search")[0].query).toEqual({
      q: "budget",
      key: "group:123",
      count: "5",
    });
    const payload = JSON.parse(captured.stdout());
    expect(payload).toMatchObject({ query: "budget", key: "group:123", count: 1 });
    expect(payload.hits[0]).toMatchObject({
      key: "group:123",
      message: { id: "77", text: "budget draft" },
    });
  });

  it("omits key when no conversation is given", async () => {
    server = await startMockServer({ "/api/cli/v2/search": { json: makeSearchResponse([]) } });
    const captured = createTestContext();

    await runCli(["search", "hello", "--server", server.url], captured.context);

    expect(server.requestsFor("/api/cli/v2/search")[0].query).toEqual({ q: "hello", count: "20" });
    expect(JSON.parse(captured.stdout()).key).toBeNull();
  });

  it("rejects a missing query with exit code 2", async () => {
    const captured = createTestContext();
    expect(await runCli(["search"], captured.context)).toBe(EXIT_USAGE);
    expect(captured.stderr()).toContain("a search query is required");
    expect(captured.stderr()).toContain("Usage: weibo-im search");
  });

  it("rejects an invalid --key with exit code 2", async () => {
    const captured = createTestContext();
    expect(await runCli(["search", "hi", "--key", "group:abc"], captured.context)).toBe(EXIT_USAGE);
    expect(captured.stderr()).toContain("invalid conversation key");
  });

  it("rejects a second positional with exit code 2", async () => {
    const captured = createTestContext();
    expect(await runCli(["search", "hi", "there"], captured.context)).toBe(EXIT_USAGE);
    expect(captured.stderr()).toContain("unexpected argument 'there'");
  });

  it("maps HTTP 401 to exit code 4", async () => {
    server = await startMockServer({
      "/api/cli/v2/search": {
        status: 401,
        json: { ok: false, error: { code: "SESSION_EXPIRED", message: "expired" } },
      },
    });
    const captured = createTestContext();

    expect(await runCli(["search", "hi", "--server", server.url], captured.context)).toBe(
      EXIT_SESSION_EXPIRED
    );
  });

  it("renders a table on a TTY", async () => {
    server = await startMockServer({
      "/api/cli/v2/search": {
        json: makeSearchResponse([
          { conversationKey: "dm:9", message: makeMessage({ id: "77", text: "budget draft" }) },
        ]),
      },
    });
    const captured = createTestContext({ isTty: true });

    await runCli(["search", "budget", "--server", server.url], captured.context);

    const lines = captured.stdoutLines().slice(1);
    expect(lines[0]).toContain("KEY");
    expect(lines[1]).toContain("dm:9");
    expect(lines[1]).toContain("budget draft");
  });

  it("says so when nothing matched", async () => {
    server = await startMockServer({ "/api/cli/v2/search": { json: makeSearchResponse([]) } });
    const captured = createTestContext({ isTty: true });

    await runCli(["search", "nothing", "--server", server.url], captured.context);

    expect(captured.stdout()).toContain("No matches in locally stored history.");
  });
});

import { afterEach, describe, expect, it } from "vitest";
import {
  EXIT_SERVICE_UNAVAILABLE,
  EXIT_SESSION_EXPIRED,
  EXIT_SUCCESS,
} from "@/cli/errors";
import { runCli } from "@/cli/run";
import {
  createTestContext,
  makeContactsResponse,
  startMockServer,
  type MockServer,
} from "./helpers";

describe("weibo-im whoami", () => {
  let server: MockServer | null = null;

  afterEach(async () => {
    if (server !== null) {
      await server.close();
      server = null;
    }
  });

  it("reports a healthy, persistent account", async () => {
    server = await startMockServer({
      "/api/weibo/contacts": { json: makeContactsResponse([]) },
    });
    const captured = createTestContext();

    const exitCode = await runCli(["whoami", "--server", server.url], captured.context);

    expect(exitCode).toBe(EXIT_SUCCESS);
    const report = JSON.parse(captured.stdout());
    expect(report).toMatchObject({
      ok: true,
      server: server.url,
      service: "weibo-im-desktop",
      buildId: "test-build",
      accountId: "uid:5566",
      persistent: true,
      sessionValid: true,
      upstream: { status: "ok" },
    });
    expect(captured.stderr()).toBe("");
  });

  it("marks a cookie-hash account as non persistent", async () => {
    server = await startMockServer({
      "/api/weibo/contacts": { json: makeContactsResponse([], { accountId: "cookie:abcdef" }) },
    });
    const captured = createTestContext();

    const exitCode = await runCli(["whoami", "--server", server.url], captured.context);

    expect(exitCode).toBe(EXIT_SUCCESS);
    expect(JSON.parse(captured.stdout())).toMatchObject({
      accountId: "cookie:abcdef",
      persistent: false,
    });
  });

  it("still prints the report but exits 4 when contacts answers 401", async () => {
    server = await startMockServer({
      "/api/weibo/contacts": {
        status: 401,
        json: { ok: false, error: { code: "SESSION_EXPIRED", message: "session expired" } },
      },
    });
    const captured = createTestContext();

    const exitCode = await runCli(["whoami", "--server", server.url], captured.context);

    expect(exitCode).toBe(EXIT_SESSION_EXPIRED);
    const report = JSON.parse(captured.stdout());
    expect(report).toMatchObject({ sessionValid: false, accountId: null, persistent: false });
    expect(captured.stderr()).toContain("session");
  });

  it("exits 4 when the upstream block reports an expired session", async () => {
    server = await startMockServer({
      "/api/weibo/contacts": {
        json: makeContactsResponse([], {
          upstream: {
            status: "unreachable",
            fetchedAt: null,
            error: { code: "SESSION_EXPIRED", message: "expired" },
          },
        }),
      },
    });
    const captured = createTestContext();

    const exitCode = await runCli(["whoami", "--server", server.url], captured.context);

    expect(exitCode).toBe(EXIT_SESSION_EXPIRED);
    expect(JSON.parse(captured.stdout())).toMatchObject({ sessionValid: false });
  });

  it("exits 3 when nothing is listening", async () => {
    const captured = createTestContext();
    const exitCode = await runCli(["whoami", "--server", "http://127.0.0.1:1"], captured.context);
    expect(exitCode).toBe(EXIT_SERVICE_UNAVAILABLE);
    expect(captured.stderr()).toContain("not reachable");
    expect(captured.stdout()).toBe("");
  });

  it("exits 3 when the port belongs to some other service", async () => {
    server = await startMockServer({}, { health: { json: { service: "something-else" } } });
    const captured = createTestContext();

    const exitCode = await runCli(["whoami", "--server", server.url], captured.context);

    expect(exitCode).toBe(EXIT_SERVICE_UNAVAILABLE);
    expect(captured.stderr()).toContain("not the Weibo IM app");
  });

  it("exits 3 when the health probe fails", async () => {
    server = await startMockServer({}, { health: null });
    const captured = createTestContext();

    const exitCode = await runCli(["whoami", "--server", server.url], captured.context);

    expect(exitCode).toBe(EXIT_SERVICE_UNAVAILABLE);
  });

  it("renders a table when stdout is a TTY", async () => {
    server = await startMockServer({
      "/api/weibo/contacts": { json: makeContactsResponse([]) },
    });
    const captured = createTestContext({ isTty: true });

    await runCli(["whoami", "--server", server.url], captured.context);

    expect(captured.stdout()).toContain("accountId     uid:5566");
    expect(captured.stdout()).toContain("persistent    true");
  });
});

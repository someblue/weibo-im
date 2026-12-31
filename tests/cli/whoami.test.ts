import { afterEach, describe, expect, it } from "vitest";
import {
  EXIT_REQUEST_FAILED,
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

  it("reports a healthy account", async () => {
    server = await startMockServer({
      "/api/cli/v2/contacts": { json: makeContactsResponse([]) },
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
      uid:"5566",profile:null,
      sessionValid: true,
      upstream: { status: "ok" },
    });
    expect(captured.stderr()).toBe("");
  });

  it("leaves stdout empty and exits 4 when contacts answers 401", async () => {
    server = await startMockServer({
      "/api/cli/v2/contacts": {
        status: 401,
        json: { ok: false, error: { code: "SESSION_EXPIRED", message: "session expired" } },
      },
    });
    const captured = createTestContext();

    const exitCode = await runCli(["whoami", "--server", server.url], captured.context);

    expect(exitCode).toBe(EXIT_SESSION_EXPIRED);
    expect(captured.stdout()).toBe("");
    expect(captured.stderr()).toContain("SESSION_EXPIRED");
  });

  it("exits 4 when the upstream block reports an expired session", async () => {
    server = await startMockServer({
      "/api/cli/v2/contacts": {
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
    expect(captured.stdout()).toBe("");
  });

  it("leaves stdout empty and exits 1 when contacts fails with a server error", async () => {
    server = await startMockServer({
      "/api/cli/v2/contacts": {
        status: 502,
        json: { ok: false, error: { code: "UPSTREAM_ERROR", message: "bad gateway" } },
      },
    });
    const captured = createTestContext();

    const exitCode = await runCli(["whoami", "--server", server.url], captured.context);

    expect(exitCode).toBe(EXIT_REQUEST_FAILED);
    expect(captured.stdout()).toBe("");
    expect(captured.stderr()).toContain("UPSTREAM_ERROR");
  });

  it("reports the service error on stderr", async () => {
    server = await startMockServer({
      "/api/cli/v2/contacts": {
        status: 500,
        json: { ok: false, error: { code: "INTERNAL_ERROR", message: "boom" } },
      },
    });
    const captured = createTestContext({ isTty: true });

    const exitCode = await runCli(["whoami", "--server", server.url], captured.context);

    expect(exitCode).toBe(EXIT_REQUEST_FAILED);
    expect(captured.stdout()).toBe("");
    expect(captured.stderr()).toContain("INTERNAL_ERROR");
  });

  it("exits 3 when nothing is listening", async () => {
    const captured = createTestContext();
    const exitCode = await runCli(["whoami", "--server", "http://127.0.0.1:1"], captured.context);
    expect(exitCode).toBe(EXIT_SERVICE_UNAVAILABLE);
    expect(captured.stderr()).toContain("SERVICE_UNAVAILABLE");
    expect(captured.stdout()).toBe("");
  });

  it("exits 3 when the port belongs to some other service", async () => {
    server = await startMockServer({}, { health: { json: { service: "something-else" } } });
    const captured = createTestContext();

    const exitCode = await runCli(["whoami", "--server", server.url], captured.context);

    expect(exitCode).toBe(EXIT_SERVICE_UNAVAILABLE);
    expect(captured.stderr()).toContain("SERVICE_UNAVAILABLE");
  });

  it("exits 3 when the health probe fails", async () => {
    server = await startMockServer({}, { health: null });
    const captured = createTestContext();

    const exitCode = await runCli(["whoami", "--server", server.url], captured.context);

    expect(exitCode).toBe(EXIT_SERVICE_UNAVAILABLE);
  });

  it("renders a table when stdout is a TTY", async () => {
    server = await startMockServer({
      "/api/cli/v2/contacts": { json: makeContactsResponse([]) },
    });
    const captured = createTestContext({ isTty: true });

    await runCli(["whoami", "--server", server.url], captured.context);

    expect(captured.stdout()).toContain("UID 5566");
    expect(captured.stdout()).toContain("sessionValid  true");
  });
});

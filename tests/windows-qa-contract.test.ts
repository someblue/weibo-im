// Runs only in the isolated archive, as part of the unmodified Windows workflow's pnpm test.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, vi } from "vitest";

test("record only the official route's credential-free response for the QA host", async () => {
  mkdirSync("src-tauri/target", { recursive: true });
  const empty = mkdtempSync("src-tauri/target/qa-empty-");
  try {
    vi.stubEnv("WEIBO_COOKIE", "");
    vi.stubEnv("WEIBO_ACCOUNT_ID", "");
    vi.stubEnv("WEIBO_SESSION_FILE", join(empty, "absent"));
    vi.stubEnv("WEIBO_IM_DB", ":memory:");
    const { GET } = await import("@/app/api/weibo/contacts/route");
    const response = await GET();
    const bytes = Buffer.from(await response.arrayBuffer());
    const safe = JSON.stringify({ ok: false, error: {
      code: "SESSION_MISSING", message: "Weibo session cookie is not configured",
    } });
    if (response.status !== 401 || response.headers.has("set-cookie") ||
        response.headers.get("cache-control") !== "private, no-store" ||
        response.headers.get("content-type") !== "application/json" ||
        !bytes.equals(Buffer.from(safe))) throw Error("Unexpected contacts contract");
    writeFileSync("src-tauri/target/qa-contacts.json", bytes, { flag: "wx" });
    console.log("QA GET contacts 401 SHA256", createHash("sha256").update(bytes).digest("hex"));
  } finally {
    vi.unstubAllEnvs();
    rmdirSync(empty);
  }
});

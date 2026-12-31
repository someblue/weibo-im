import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { recordUpstreamOutcome, resetUpstreamLogForTests } from "@/server/observability/upstream-log";
import { UpstreamBusinessError } from "@/server/weibo/errors";

it("keeps raw print and log-file access out of production modules", () => {
  const violations: string[] = [];
  for (const dir of ["src-tauri/src", "src", "scripts/desktop-launcher.cjs"]) {
    const files = dir.endsWith(".cjs") ? [dir] :
      readdirSync(dir, { recursive: true, encoding: "utf8" }).map(name => join(dir, name).replaceAll("\\", "/"));
    for (const file of files) {
      if (!/\.(rs|tsx?|cjs)$/.test(file) ||
        ["src-tauri/src/desktop_log.rs", "src/server/observability/diagnostic.ts", "src/cli/main.ts"].includes(file)) continue;
      const source = readFileSync(file, "utf8");
      if (/\b(?:e?println|dbg|e?print)!\s*\(|\bconsole\.(?:log|warn|info|debug|error)\s*\(|process\.std(?:out|err)\.write\s*\(|["']desktop(?:\.previous)?\.log["']/.test(source)) violations.push(file);
    }
  }
  expect(violations).toEqual([]);
});

it("never forwards even alphanumeric business error text as a diagnostic code", () => {
  resetUpstreamLogForTests();
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    recordUpstreamOutcome("uid:500", "contacts", new UpstreamBusinessError("中文私信", "UserSecret123"));
    expect(output.mock.calls[0][0]).toBe('IM1 {"event":"upstream_down","kind":"contacts","code":"OTHER"}\n');
  } finally {
    output.mockRestore();
    resetUpstreamLogForTests();
  }
});

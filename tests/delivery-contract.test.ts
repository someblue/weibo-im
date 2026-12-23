import { execFileSync } from "node:child_process";
import { test } from "vitest";

test.runIf(typeof process.getuid === "function")("单次研发管理与隔离交接", () => {
  execFileSync(process.execPath, ["--test", "tests/delivery*.test.mjs"], {
    env: { NODE_ENV: "test", PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    stdio: "inherit",
  });
}, 60_000);

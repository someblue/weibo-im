import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../.github/actions/download-mac/archive.sh", import.meta.url));
const sha = "a".repeat(40), archive = `backup-123-${sha}-macOS-2`;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "mac receipt "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = join(root, "output"), dest = join(root, "from-mac");
  const env = { PATH: root + ":" + process.env.PATH, GITHUB_OUTPUT: out, RUNNER_TEMP: root,
    GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "2", GITHUB_SHA: sha, ARCHIVE: archive, ARTIFACT_ID: "456" };
  writeFileSync(join(root, "sleep"), '#!/bin/sh\necho "wait=$1" >> "$GITHUB_OUTPUT"\n', { mode: 0o700 });
  mkdirSync(join(root, "outgoing"));
  for (const file of ["plain.zip", "encrypted.zip"]) writeFileSync(join(root, "outgoing", file), file);
  function check(command, success = true) {
    writeFileSync(out, "");
    const result = spawnSync("bash", [script, ...command.split(" ")], { env, encoding: "utf8" });
    assert.equal(result.status, success ? 0 : 1, command + " " + result.stderr);
    return readFileSync(out, "utf8").trim();
  }
  return { env, dest, check };
}

test("only the exact local Mac upload may be looked up in a fresh directory", t => {
  const { env, dest, check } = fixture(t);
  for (const name of ["", "*", archive + "*", archive.replace("123", "124"), archive.replace(sha, "b".repeat(40)),
    archive.replace("macOS", "Windows"), archive.replace(/2$/, "1")]) {
    env.ARCHIVE = name;
    check("prepare", false);
  }
  env.ARCHIVE = archive;
  env.ARTIFACT_ID = "";
  check("prepare", false);
  env.ARTIFACT_ID = "456";
  mkdirSync(dest);
  check("prepare", false);
});

test("an empty listing permits a bounded wait, downloaded bytes must match both exports", t => {
  const { dest, check } = fixture(t);
  check("prepare");
  assert.equal(check("wait 2"), "wait=2\nretry=true");
  mkdirSync(dest);
  assert.equal(check("wait 6"), "");
  check("verify", false);
  writeFileSync(join(dest, "plain.zip"), "plain.zip");
  check("verify", false);
  const encrypted = join(dest, "encrypted.zip");
  writeFileSync(encrypted, "corrupt");
  assert.equal(check("wait 6"), "");
  check("verify", false);
  writeFileSync(encrypted, "encrypted.zip");
  check("verify");
  rmSync(encrypted);
  symlinkSync("../outgoing/encrypted.zip", encrypted);
  check("verify", false);
});

test("permanent absence cannot fall back to the export directory", t => {
  const { check } = fixture(t);
  check("prepare");
  assert.equal(check("wait 2"), "wait=2\nretry=true");
  assert.equal(check("wait 6"), "wait=6\nretry=true");
  check("verify", false);
});

test("a cancelled job stops a still-successful composite between wait and download", t => {
  const { check } = fixture(t);
  const yaml = readFileSync(new URL("../../.github/actions/download-mac/action.yml", import.meta.url), "utf8");
  const guards = yaml.split(/^    - /m).slice(1).map(block => block.match(/^ *if: (.+)$/m)?.[1] ?? "success()");
  // In a composite main step success() reads action_status, cancelled() reads the job.
  const retry = {};
  function enabled(job, action) {
    const terms = { "success()": action === "success", "!cancelled()": job !== "cancelled",
      "steps.first.outputs.retry == 'true'": retry.first, "steps.second.outputs.retry == 'true'": retry.second };
    return guards.map(guard => guard.split(" && ").every(term => terms[term]));
  }
  const none = Array(7).fill(false);
  assert.deepEqual(enabled("success", "success"), [true, true, true, false, false, false, true]);
  retry.first = check("wait 2").includes("retry=true");
  assert.deepEqual(enabled("cancelled", "success"), none);
  assert.deepEqual(enabled("failure", "success"), [true, true, true, true, true, false, true]);
  retry.second = check("wait 6").includes("retry=true");
  assert.deepEqual(enabled("cancelled", "success"), none);
  assert.deepEqual(enabled("failure", "success"), Array(7).fill(true));
  assert.deepEqual(enabled("failure", "failure"), none);
});

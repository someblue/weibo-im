// Run on the producing host, after native packaging and before artifact upload.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const raw = readFileSync("src-tauri/runtime/manifest.json");
const { revision, dirty, platform, buildId } = JSON.parse(raw);
const { GITHUB_RUN_ATTEMPT, GITHUB_RUN_ID, SOURCE_SHA, RELEASE_TAG, PRODUCER_JOB, PLANNED_APPROVAL } = process.env;
if (![GITHUB_RUN_ATTEMPT, GITHUB_RUN_ID, PRODUCER_JOB].every(id => /^[1-9][0-9]*$/.test(id)) ||
    ![SOURCE_SHA, PLANNED_APPROVAL].every(sha => /^[a-f0-9]{40}$/.test(sha)) || !RELEASE_TAG) {
  throw new Error("Missing producer metadata");
}
if (dirty !== false || revision !== SOURCE_SHA || platform !== process.platform + "-" + process.arch ||
    typeof buildId !== "string" || !/^[A-Za-z0-9_-]{6,128}$/.test(buildId) ||
    buildId !== readFileSync(".next/BUILD_ID", "utf8").trim()) {
  throw new Error("Unexpected runtime identity");
}
writeFileSync("dist/release/identity.json", JSON.stringify({
  revision, platform, buildId, approval: PLANNED_APPROVAL, tag: RELEASE_TAG, run: Number(GITHUB_RUN_ID),
  job: Number(PRODUCER_JOB), attempt: Number(GITHUB_RUN_ATTEMPT),
  runtime: createHash("sha256").update(raw).digest("hex"),
}), { flag: "wx" });

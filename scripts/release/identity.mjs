// Check the producer runtime before use. Only the final invocation records an identity for upload.
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const args = process.argv.slice(2);
const checkOnly = args.length === 2 && args[0] === "--check-runtime";
if (args.length && !checkOnly) throw new Error("Unexpected producer arguments");
const path = checkOnly ? args[1] : "src-tauri/runtime/manifest.json";
if (!lstatSync(path).isFile()) throw new Error("Expected a regular runtime manifest");
const raw = readFileSync(path);
const manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
    !manifest.files || typeof manifest.files !== "object" || Array.isArray(manifest.files)) {
  throw new Error("Invalid runtime manifest");
}
if (Object.hasOwn(manifest, "qaSlot") || Object.hasOwn(manifest, "qaPort")) {
  throw new Error("QA runtime in production build");
}
const { revision, dirty, platform, buildId } = manifest;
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
if (!checkOnly) writeFileSync("dist/release/identity.json", JSON.stringify({
  revision, platform, buildId, approval: PLANNED_APPROVAL, tag: RELEASE_TAG, run: Number(GITHUB_RUN_ID),
  job: Number(PRODUCER_JOB), attempt: Number(GITHUB_RUN_ATTEMPT),
  runtime: createHash("sha256").update(raw).digest("hex"),
}), { flag: "wx" });

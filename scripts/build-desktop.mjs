import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const windows = process.platform === "win32";
const targets = { x64: "x86_64-pc-windows-msvc", arm64: "aarch64-pc-windows-msvc" };
const target = windows ? process.env.WEIBO_WINDOWS_ARCH || process.arch : undefined;
if (windows && !Object.hasOwn(targets, target)) throw new Error("Windows target must be x64 or arm64");
const targetArgs = windows && target !== process.arch ? ["--target", targets[target]] : [];
execFileSync(process.execPath, [require.resolve("@tauri-apps/cli/tauri.js"), "build", "--bundles", windows ? "nsis" : "app", ...targetArgs], { stdio: "inherit" });
// The native producer sets PRODUCER_JOB before building. Ordinary Windows builds also set OPERATION.
if (process.env.PRODUCER_JOB !== undefined ||
    process.env.GITHUB_WORKFLOW_REF === "someblue/weibo-im/.github/workflows/release.yml@refs/heads/main") {
  execFileSync(process.execPath, ["scripts/release/identity.mjs", "--check-runtime", "src-tauri/runtime/manifest.json"], { stdio: "inherit" });
}
if (!windows) execFileSync(process.execPath, ["scripts/sign-desktop.mjs"], { stdio: "inherit" });

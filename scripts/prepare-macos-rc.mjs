// Produce a local-only patch. The real index, worktree, refs and installed apps are never modified.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { overlay } from "./macos-rc/overlay.mjs";

const base = "d378eebaec0e0a524afdbb6d7f0276570d064bb5"; // v0.4.2
const [commit, ...extra] = process.argv.slice(2);
if (!/^[a-f0-9]{40}$/.test(commit) || extra.length) {
  throw Error("Usage: node scripts/prepare-macos-rc.mjs <full product commit SHA> > local.patch");
}
const dir = mkdtempSync(join(tmpdir(), "weibo-mac-rc-"));
const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
const git = (args, input) => execFileSync("git", args, { env, input, encoding: "utf8" });
const read = file => git(["show", commit + ":" + file]);
function checkVersions() {
  const version = JSON.parse(read("package.json")).version;
  if (!/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(version)) throw Error("Invalid product version");
  for (const [file, field] of [
    ["package.json", '"version": "'],
    ["src-tauri/Cargo.toml", 'version = "'],
    ["src-tauri/Cargo.lock", 'name = "weibo-im"\nversion = "'],
  ]) {
    const original = git(["show", base + ":" + file]);
    if (original.replace(field + '0.4.2"', field + version + '"') !== read(file)) {
      throw Error("Expected only the application version to change in " + file);
    }
  }
}
function replace(text, from, to) {
  if (!text.includes(from)) throw Error("Missing RC input: " + from);
  return text.replaceAll(from, to);
}
function edit(file, transform) {
  const source = read(file);
  const result = transform(source);
  if (result === source) throw Error("Unchanged RC input: " + file);
  const mode = git(["ls-tree", commit, "--", file]).split(" ")[0];
  if (mode !== "100644" && mode !== "100755") throw Error("Unexpected mode: " + file);
  put(file, result, mode);
}
function put(file, result, mode = "100644") {
  const blob = git(["hash-object", "-w", "--stdin"], result).trim();
  git(["update-index", "--add", "--cacheinfo", mode, blob, file]);
}
const port = text => replace(text, "43183", "43242");
const profile = text => replace(text, "com.someblue.weibo-im", "com.someblue.weibo-im.rc2.local");
const app = text => replace(text, "Weibo IM.app", "Weibo IM RC2.app");

try {
  if (git(["rev-parse", "--show-prefix"]).trim() || git(["cat-file", "-t", commit]).trim() !== "commit") {
    throw Error("Run from the repository root with a commit SHA.");
  }
  // These inputs must be re-audited when the desktop shell or CLI changes.
  if (![base, "463bfad0da3ecff9308122a999368a85f84596db"].includes(commit)) {
    throw Error("Unreviewed product commit");
  }
  checkVersions();
  const changed = git(["diff", "--name-only", base, commit, "--", "scripts", "src/cli", "src-tauri",
    "src/server/acp/env.ts", "src/server/weibo/session.ts", "src/client/agent/prompt.ts", "pnpm-lock.yaml",
    ":(exclude)src-tauri/Cargo.lock", ":(exclude)src-tauri/Cargo.toml",
    ":(exclude)scripts/prepare-macos-rc.mjs"]);
  if (changed) throw Error("Review isolation before using changed inputs:\n" + changed);
  git(["read-tree", commit]);
  edit("src-tauri/tauri.conf.json", text => {
    const config = JSON.parse(profile(text));
    config.productName = "Weibo IM RC2";
    delete config.build.beforeDevCommand;
    delete config.build.devUrl;
    config.plugins.updater.endpoints = [];
    return JSON.stringify(config, null, 2) + "\n";
  });
  overlay({commit, git, edit, put, replace});
  edit("scripts/desktop-launcher.cjs", text => replace(port(text), 'process.env.PORT = process.env.PORT || "43242";',
    `if (!process.env.PORT || !process.env.WEIBO_QA_GATE || !process.env.WEIBO_QA_INSTANCE ||
    !(Number(process.env.WEIBO_QA_DEADLINE) > Date.now()) || process.env.WEIBO_IM_DB !== ":memory:") throw Error("Missing native QA configuration");
// Only accept the listener inherited from the parent. Never release and rebind the port.
const Server = require("node:http").Server;
const listen = Server.prototype.listen;
Server.prototype.listen = function (port, hostname) {
  if (String(port) !== process.env.PORT || hostname !== "127.0.0.1") throw Error("Unexpected listener");
  return listen.call(this, { fd: 0 });
};`));
  edit("scripts/sign-desktop.mjs", text => replace(app(text),
    "const identity = process.env.APPLE_SIGNING_IDENTITY;", "const identity = null;"));
  edit("scripts/package-macos.sh", text => {
    const named = replace(app(port(text)), '-volname "Weibo IM"', '-volname "Weibo IM RC2"');
    const guarded = replace(named, "set -euo pipefail",
      'set -euo pipefail\n[[ "${1:-}" == candidate ]] || { echo "RC2 supports only candidate mode" >&2; exit 2; }');
    return replace(guarded, "Weibo-IM-macOS-", "Weibo-IM-RC2-macOS-");
  });
  git(["diff", "--cached", "--check", commit]);
  const tree = git(["write-tree"]).trim();
  const patch = git(["diff", "--cached", "--no-ext-diff", "--no-textconv", "--full-index", "--binary", "--no-color",
    "--src-prefix=a/", "--dst-prefix=b/", commit]);
  console.error("Product commit " + commit + "\nIsolated tree " + tree);
  process.stdout.write(patch);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

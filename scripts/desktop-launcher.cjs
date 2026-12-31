const fs = require("node:fs");
const path = require("node:path");

Object.defineProperty(process, "__imShellKey", { value: process.env.WEIBO_SHELL_KEY });
delete process.env.WEIBO_SHELL_KEY;
const parentPid = Number(process.env.WEIBO_DESKTOP_PARENT_PID);
if (!parentPid || !process.env.WEIBO_SESSION_FILE) {
  throw new Error("Desktop launcher requires an owning process and private session configuration");
}
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8"));
process.env.NODE_ENV = "production";
process.env.HOSTNAME = "127.0.0.1";
// The owning process (Rust runtime or the desktop test) decides the port; 43183 is the desktop default.
process.env.PORT = process.env.PORT || "43183";
// The Rust runtime injects the application data directory; a bare launcher run treats its cwd as that directory.
process.env.WEIBO_IM_DATA_DIR = process.env.WEIBO_IM_DATA_DIR || process.cwd();
process.env.WEIBO_IM_CLI_DIR = path.join(__dirname, "cli");
process.env.WEIBO_IM_BRIDGE_DIR = path.join(__dirname, "acp");
process.env.WEIBO_BUILD_ID = manifest.buildId;
process.env.WEIBO_BUILD_REVISION = manifest.revision;
process.env.WEIBO_BUILD_TIME = manifest.builtAt ?? "";
process.env.WEIBO_COMMIT_TIME = manifest.commitAt ?? "";
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  try {
    await process.__imShutdown?.();
    process.exit(0);
  } catch {
    process.exit(1);
  }
}
if (process.env.WEIBO_DESKTOP_CONTROL_PIPE === "1") {
  delete process.env.WEIBO_DESKTOP_CONTROL_PIPE;
  process.stdin.once("end", shutdown).resume();
}
setInterval(() => {
  try { process.kill(parentPid, 0); } catch { void shutdown(); }
}, 1000).unref();
require(path.join(__dirname, "server/server.js"));

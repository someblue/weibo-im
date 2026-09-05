const fs = require("node:fs");
const path = require("node:path");

const parentPid = Number(process.env.WEIBO_DESKTOP_PARENT_PID);
if (!parentPid || !process.env.WEIBO_DESKTOP_TOKEN || !process.env.WEIBO_SESSION_FILE) {
  throw new Error("Desktop launcher requires an owning process and private session configuration");
}
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8"));
process.env.NODE_ENV = "production";
process.env.HOSTNAME = "127.0.0.1";
process.env.PORT = process.env.WEIBO_DESKTOP_PORT || "43183";
process.env.WEIBO_BUILD_ID = manifest.buildId;
process.env.WEIBO_BUILD_REVISION = manifest.revision;
setInterval(() => {
  try { process.kill(parentPid, 0); } catch { process.exit(0); }
}, 1000).unref();
require(path.join(__dirname, "server/server.js"));

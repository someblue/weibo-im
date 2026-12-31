import { version } from "../../package.json";
import { execFileSync } from "node:child_process";
import { release, type } from "node:os";

function systemVersion() {
  if (process.platform === "darwin") {
    try {
      const product = execFileSync("/usr/bin/sw_vers", ["-productVersion"], {
        encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (/^\d+(\.\d+)+$/.test(product)) return `macOS ${product}`;
    } catch { /* The kernel release is still available. */ }
  }
  return `${process.platform === "win32" ? "Windows NT" : type()} ${release()}`;
}

export const system = systemVersion();
export function appVersion() {
  return process.env.WEIBO_APP_VERSION || version;
}

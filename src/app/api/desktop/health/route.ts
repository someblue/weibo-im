import { capabilities } from "@/domain/accounts";
import { instanceId } from "@/server/accounts/registry";
import { appVersion, system } from "@/server/desktop-version";
import { NextResponse } from "next/server";
import { execFileSync } from "node:child_process";
import { machine } from "node:os";

export const dynamic = "force-dynamic";

function hostArchitecture() {
  const arch = machine();
  if (process.platform === "win32" && process.env.WEIBO_NATIVE_ARCH) {
    const native = process.env.WEIBO_NATIVE_ARCH;
    return ["arm64", "x86_64"].includes(native) ? native : "未知";
  }
  if (process.platform === "darwin" && arch === "x86_64") {
    try {
      const translated = execFileSync("/usr/sbin/sysctl", ["-in", "sysctl.proc_translated"], {
        encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (translated === "1") return "arm64";
    } catch { return "未知"; }
  }
  return arch;
}

const architecture = hostArchitecture();

export function GET() {
  return NextResponse.json({
    cliProtocol: 2, capabilities: [...capabilities, "like"], instanceId,
    service: "weibo-im-desktop",
    version: appVersion(),
    buildId: process.env.WEIBO_BUILD_ID ?? "development",
    revision: process.env.WEIBO_BUILD_REVISION ?? "development",
    system,
    architecture,
    // Absent outside a packaged build; the UI renders that as 开发模式 rather than inventing a date.
    builtAt: process.env.WEIBO_BUILD_TIME || null,
    commitAt: process.env.WEIBO_COMMIT_TIME || null,
  }, { headers: { "Cache-Control": "no-store" } });
}

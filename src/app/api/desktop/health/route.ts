import { version } from "../../../../../package.json";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({
    service: "weibo-im-desktop",
    version: process.env.WEIBO_APP_VERSION || version,
    buildId: process.env.WEIBO_BUILD_ID ?? "development",
    revision: process.env.WEIBO_BUILD_REVISION ?? "development",
    // Absent outside a packaged build; the UI renders that as 开发模式 rather than inventing a date.
    builtAt: process.env.WEIBO_BUILD_TIME || null,
    commitAt: process.env.WEIBO_COMMIT_TIME || null,
  }, { headers: { "Cache-Control": "no-store" } });
}

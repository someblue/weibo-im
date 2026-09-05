import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({
    service: "weibo-im-desktop",
    buildId: process.env.WEIBO_BUILD_ID ?? "development",
    revision: process.env.WEIBO_BUILD_REVISION ?? "development",
  }, { headers: { "Cache-Control": "no-store" } });
}

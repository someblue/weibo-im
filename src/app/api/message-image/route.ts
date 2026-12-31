import { withDesktopView } from "@/server/accounts/desktop";
import type { NextRequest } from "next/server";
import { parseImageSource, proxyMessageImage } from "@/server/image-proxy/message-image";
import { toErrorResponse } from "@/server/weibo/http";

export const dynamic = "force-dynamic";

export const GET = withDesktopView(async function GET(request: NextRequest) {
  try {
    const query = request.nextUrl.searchParams;
    const source = parseImageSource(query.has("pid") ? { kind: "pid", pid: query.get("pid") } : { kind: "url", url: query.get("url") });
    return await proxyMessageImage(source, query.get("accountId"));
  } catch (error) {
    return toErrorResponse(error);
  }
});

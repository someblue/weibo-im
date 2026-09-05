import { NextRequest } from "next/server";
import { proxyImage } from "@/server/image-proxy/service";
import { getServerSession } from "@/server/weibo/session";
import { toErrorResponse, InvalidParamsError } from "@/server/weibo/errors";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const targetUrl = request.nextUrl.searchParams.get("url");
  if (!targetUrl) {
    return toErrorResponse(new InvalidParamsError("Missing url query parameter"));
  }

  const session = getServerSession();
  const sessionCookie = session ? session.cookie : null;

  try {
    return await proxyImage(targetUrl, sessionCookie);
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

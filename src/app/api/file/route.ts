import { NextRequest } from "next/server";
import { downloadFile, inspectFile, saveDownloadedFile } from "@/server/file-download/service";
import { getServerSession } from "@/server/weibo/session";
import { InvalidParamsError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";

export const dynamic = "force-dynamic";

/**
 * The packaged standalone server may construct `nextUrl` from its internal base URL even though
 * the WebView reached it at `127.0.0.1:43183`. `Host` is the actual request authority and is
 * already restricted to this server's exact loopback host/port by `src/proxy.ts`, so compare the
 * browser Origin against that authority rather than against the synthesized `nextUrl.origin`.
 */
function hasTrustedSaveOrigin(request: NextRequest): boolean {
  const rawOrigin = request.headers.get("origin");
  const requestHost = request.headers.get("host")?.trim().toLowerCase();
  if (!rawOrigin || !requestHost) return false;

  try {
    const origin = new URL(rawOrigin);
    return origin.protocol === request.nextUrl.protocol &&
      origin.host.toLowerCase() === requestHost &&
      !origin.username &&
      !origin.password &&
      origin.pathname === "/" &&
      !origin.search &&
      !origin.hash;
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest) {
  const targetUrl = request.nextUrl.searchParams.get("url");
  if (!targetUrl) return toErrorResponse(new InvalidParamsError("Missing url query parameter"));

  try {
    const file = await inspectFile(targetUrl, getServerSession()?.cookie);
    return jsonResponse({ ok: true, file });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  if (!hasTrustedSaveOrigin(request)) {
    return toErrorResponse(new InvalidParamsError("Cross-origin file saves are not permitted"));
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return toErrorResponse(new InvalidParamsError("File save body must be JSON"));
  }

  let targetUrl: unknown;
  try {
    targetUrl = (await request.json() as { url?: unknown }).url;
  } catch {
    return toErrorResponse(new InvalidParamsError("Invalid JSON body"));
  }
  if (typeof targetUrl !== "string" || targetUrl.length === 0) {
    return toErrorResponse(new InvalidParamsError("Missing url field"));
  }

  try {
    const file = await downloadFile(targetUrl, getServerSession()?.cookie);
    const saved = await saveDownloadedFile(file);
    return jsonResponse({ ok: true, file: saved });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

import { NextRequest, NextResponse } from "next/server";

/**
 * Host allow list (ADR-0003 D2). The host check exists to defeat DNS rebinding, where a hostile page
 * points its own domain at 127.0.0.1 and reads the loopback API as if it were same-origin.
 *
 * Next writes the port it actually bound into PORT before serving (`next dev -p`, automatic dev port fallback,
 * `next start`, and the standalone server all go through `startServer`), so the list follows the real port.
 */
function allowedHosts(): Set<string> {
  const port = process.env.PORT || "3000";
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
}

export function proxy(request: NextRequest) {
  const host = request.headers.get("host")?.trim().toLowerCase();
  if (!host || !allowedHosts().has(host)) {
    return new NextResponse("Forbidden host", { status: 403 });
  }
  const pathname = request.nextUrl.pathname;
  const shellRoutes = ["/api/desktop/health", "/api/desktop/support", "/api/desktop/credentials"];
  if (
    pathname.startsWith("/api/") &&
    !shellRoutes.includes(pathname) &&
    !pathname.startsWith("/api/cli/v2/")
  ) {
    const key = process.env.WEIBO_DESKTOP_KEY;
    const cookie = request.cookies.get("im_desktop_" + process.env.PORT)?.value;
    if (!key || cookie !== key || request.headers.get("sec-fetch-site") === "cross-site") {
      return NextResponse.json(
        { ok: false, error: { code: "CLI_INCOMPATIBLE", message: "请使用 CLI v2。" } },
        { status: 426 },
      );
    }
  }
  return NextResponse.next();
}

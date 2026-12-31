import { registry } from "@/server/accounts/registry";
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
  const viewName = "im_view_" + process.env.PORT;
  if (pathname === "/" && process.env.WEIBO_DESKTOP_KEY && request.method === "GET") {
    // Only a document navigation gets a fresh view. A late A request still
    // carries A's nonce, even if the desktop has switched A -> B -> A.
    const response = NextResponse.next();
    response.cookies.set(viewName, registry().viewToken(), {
      httpOnly: true,
      sameSite: "strict",
      path: "/api",
    });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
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
    if (pathname !== "/api/agent/cli") {
      const view = request.cookies.get(viewName)?.value;
      if (view !== registry().viewToken())
        return NextResponse.json(
          { ok: false, error: { code: "ACCOUNT_CHANGED", message: "窗口账号已变化，请刷新。" } },
          { status: 409 },
        );
      const headers = new Headers(request.headers);
      headers.set("x-im-desktop-view", view);
      return NextResponse.next({ request: { headers } });
    }
  }
  return NextResponse.next();
}

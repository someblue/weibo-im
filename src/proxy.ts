import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { desktopOrigin } from "@/server/desktop/origin";

function matches(candidate: string | null | undefined, secret: string): boolean {
  if (!candidate) return false;
  const received = Buffer.from(candidate);
  const expected = Buffer.from(secret);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function proxy(request: NextRequest) {
  const token = process.env.WEIBO_DESKTOP_TOKEN;
  if (!token) return NextResponse.next();
  const origin = desktopOrigin()!;
  if (request.headers.get("host") !== new URL(origin).host ||
      (request.headers.get("origin") && request.headers.get("origin") !== origin)) {
    return new NextResponse("Forbidden origin", { status: 403 });
  }
  if (request.nextUrl.pathname === "/desktop-start" &&
      request.method === "GET" && matches(request.nextUrl.searchParams.get("token"), token)) {
    const response = NextResponse.redirect(new URL("/", origin));
    response.cookies.set("weibo-desktop", token, { httpOnly: true, sameSite: "strict", path: "/" });
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }
  const healthProbe = request.nextUrl.pathname === "/api/desktop/health" &&
    matches(request.headers.get("x-weibo-desktop-token"), token);
  if (!healthProbe && !matches(request.cookies.get("weibo-desktop")?.value, token)) {
    return new NextResponse("Desktop authentication required", { status: 401 });
  }
  return NextResponse.next();
}

import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";

function getCookie(): string {
  try {
    const sessionPath = path.join(process.cwd(), "src/lib/weibo-session.json");
    if (fs.existsSync(sessionPath)) {
      const data = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
      return data.cookie || "";
    }
  } catch (e) {
    console.error("Failed to read weibo-session.json:", e);
  }
  return "";
}
// Simple in-memory cache to save bandwidth and improve latency
const avatarCache = new Map<string, { buffer: ArrayBuffer; contentType: string; time: number }>();
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const targetUrl = searchParams.get("url");

  if (!targetUrl) {
    return new NextResponse("Missing url query parameter", { status: 400 });
  }

  // Basic security check: only proxy http/https image URLs
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return new NextResponse("Invalid protocol", { status: 400 });
    }
  } catch {
    return new NextResponse("Invalid URL", { status: 400 });
  }

  // Check in-memory cache
  const cached = avatarCache.get(targetUrl);
  if (cached && Date.now() - cached.time < CACHE_TTL_MS) {
    return new Response(cached.buffer, {
      headers: {
        "Content-Type": cached.contentType,
        "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
        "X-Avatar-Cache": "HIT",
      },
    });
  }

  try {
    const res = await fetch(targetUrl, {
      headers: {
        Cookie: getCookie(),
        Referer: "https://api.weibo.com/chat",
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(6000),
    });

    if (!res.ok) {
      return new NextResponse(`Remote fetch failed: ${res.status} ${res.statusText}`, {
        status: res.status,
      });
    }

    const contentType = res.headers.get("content-type") || "image/jpeg";
    const buffer = await res.arrayBuffer();

    // Cache the image
    avatarCache.set(targetUrl, {
      buffer,
      contentType,
      time: Date.now(),
    });

    // Prune cache if it grows too large
    if (avatarCache.size > 200) {
      const oldestKey = avatarCache.keys().next().value;
      if (oldestKey) avatarCache.delete(oldestKey);
    }

    return new Response(buffer, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
        "X-Avatar-Cache": "MISS",
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return new NextResponse(`Proxy error: ${msg}`, { status: 502 });
  }
}

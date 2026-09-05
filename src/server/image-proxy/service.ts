import { validateImageUrl, ValidatedImageTarget } from "./validator";
import {
  SessionMissingError,
  UpstreamNetworkError,
  UpstreamProtocolError,
  UpstreamTimeoutError,
} from "../weibo/errors";

interface CachedImageEntry {
  buffer: ArrayBuffer;
  contentType: string;
  cachedAt: number;
}

const memoryAvatarCache = new Map<string, CachedImageEntry>();
const AVATAR_CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_AVATAR_CACHE_ITEMS = 200;

export async function proxyImage(
  rawUrlString: string,
  sessionCookie?: string | null
): Promise<Response> {
  const validatedTarget: ValidatedImageTarget = validateImageUrl(rawUrlString);
  const targetUrl = validatedTarget.url.toString();

  if (validatedTarget.category === "authenticated-media") {
    if (!sessionCookie || sessionCookie.trim().length === 0) {
      throw new SessionMissingError("Authentication required for private media");
    }
  }

  if (validatedTarget.category === "public-avatar") {
    const cachedEntry = memoryAvatarCache.get(targetUrl);
    if (cachedEntry && Date.now() - cachedEntry.cachedAt < AVATAR_CACHE_TTL_MS) {
      return new Response(cachedEntry.buffer, {
        headers: {
          "Content-Type": cachedEntry.contentType,
          "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
          "X-Image-Cache": "HIT",
        },
      });
    }
  }

  const requestHeaders: Record<string, string> = {
    Referer: "https://api.weibo.com/chat",
    "User-Agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
  };

  if (validatedTarget.category === "authenticated-media" && sessionCookie) {
    requestHeaders["Cookie"] = sessionCookie;
  }

  let remoteResponse: Response;
  try {
    remoteResponse = await fetch(targetUrl, {
      method: "GET",
      headers: requestHeaders,
      redirect: "manual",
      signal: AbortSignal.timeout(6000),
    });
  } catch (networkError: unknown) {
    if (networkError instanceof DOMException && networkError.name === "TimeoutError") {
      throw new UpstreamTimeoutError();
    }
    const message =
      networkError instanceof Error ? networkError.message : "Image fetch failed";
    throw new UpstreamNetworkError(message);
  }

  if (
    remoteResponse.status === 301 ||
    remoteResponse.status === 302 ||
    remoteResponse.status === 303 ||
    remoteResponse.status === 307 ||
    remoteResponse.status === 308
  ) {
    throw new UpstreamNetworkError("Redirects are not permitted for image proxy");
  }

  if (!remoteResponse.ok) {
    throw new UpstreamNetworkError(
      `Remote image fetch returned HTTP status ${remoteResponse.status}`
    );
  }

  const rawContentType = remoteResponse.headers.get("content-type") || "";
  const normalizedContentType = rawContentType.toLowerCase().split(";")[0].trim();

  if (!normalizedContentType.startsWith("image/")) {
    throw new UpstreamProtocolError(
      `Remote content-type ${normalizedContentType || "unknown"} is not an image`
    );
  }
  if (normalizedContentType === "image/svg+xml" || Number(remoteResponse.headers.get("content-length") || 0) > 20 * 1024 * 1024) {
    throw new UpstreamProtocolError("Unsupported image format or size");
  }

  const imageBuffer = await remoteResponse.arrayBuffer();
  if (imageBuffer.byteLength > 20 * 1024 * 1024) throw new UpstreamProtocolError("Image is too large");

  if (validatedTarget.category === "public-avatar") {
    memoryAvatarCache.set(targetUrl, {
      buffer: imageBuffer,
      contentType: normalizedContentType,
      cachedAt: Date.now(),
    });

    if (memoryAvatarCache.size > MAX_AVATAR_CACHE_ITEMS) {
      const oldestKey = memoryAvatarCache.keys().next().value;
      if (oldestKey) {
        memoryAvatarCache.delete(oldestKey);
      }
    }

    return new Response(imageBuffer, {
      headers: {
        "Content-Type": normalizedContentType,
        "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
        "X-Image-Cache": "MISS",
      },
    });
  }

  return new Response(imageBuffer, {
    headers: {
      "Content-Type": normalizedContentType,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Image-Cache": "BYPASS",
    },
  });
}

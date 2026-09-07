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

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECT_HOPS = 3;

/**
 * One hop. The cookie is decided from this hop's own category, never carried over from the
 * previous one — that is the invariant ADR-0001 states as "no session cookie to public hosts".
 */
async function fetchImage(
  target: ValidatedImageTarget,
  sessionCookie?: string | null
): Promise<Response> {
  const requestHeaders: Record<string, string> = {
    Referer: "https://api.weibo.com/chat",
    "User-Agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
  };

  if (target.category === "authenticated-media" && sessionCookie) {
    requestHeaders["Cookie"] = sessionCookie;
  }

  try {
    return await fetch(target.url.toString(), {
      method: "GET",
      headers: requestHeaders,
      redirect: "manual",
      signal: AbortSignal.timeout(6000),
    });
  } catch (networkError: unknown) {
    if (networkError instanceof DOMException && networkError.name === "TimeoutError") {
      throw new UpstreamTimeoutError();
    }
    const message = networkError instanceof Error ? networkError.message : "Image fetch failed";
    throw new UpstreamNetworkError(message);
  }
}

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

  /*
   * Shared images are fetched through `upload.api.weibo.com/2/mss/msget`, and upstream answers
   * that with a 302 to the `sinaimg.cn` CDN copy rather than with bytes. Refusing every redirect
   * therefore did not harden the proxy — it simply meant no shared image ever loaded (S-45).
   *
   * Each hop is re-validated with the same allowlist as the original target, so a redirect can
   * only ever move between hosts the proxy would have accepted from the caller in the first
   * place, and the session cookie is attached per hop from *that hop's* category: the moment a
   * redirect lands on the public CDN the cookie stops being sent. `redirect: "manual"` stays, so
   * following is this function's decision at every step rather than the platform's.
   */
  let currentTarget = validatedTarget;
  let remoteResponse: Response;
  let hopsLeft = MAX_REDIRECT_HOPS;

  for (;;) {
    remoteResponse = await fetchImage(currentTarget, sessionCookie);

    if (!REDIRECT_STATUSES.has(remoteResponse.status)) {
      break;
    }
    if (hopsLeft === 0) {
      throw new UpstreamNetworkError("Image proxy followed too many redirects");
    }
    hopsLeft -= 1;

    const location = remoteResponse.headers.get("location");
    if (!location) {
      throw new UpstreamProtocolError("Redirect without a location header");
    }
    // Resolved against the hop that issued it, so a relative `Location` is handled; the result
    // still has to satisfy the allowlist, which is what keeps this from becoming an open proxy.
    // A rejected hop is an upstream fault, not a bad request from our caller, so it surfaces as
    // 502 rather than as the 400 `validateImageUrl` raises for a caller-supplied URL.
    try {
      currentTarget = validateImageUrl(new URL(location, currentTarget.url).toString());
    } catch {
      throw new UpstreamNetworkError("Redirect target is not a permitted image host");
    }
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

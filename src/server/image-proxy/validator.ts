import { InvalidParamsError } from "../weibo/errors";

export type ImageTargetCategory = "public-avatar" | "authenticated-media";

export interface ValidatedImageTarget {
  category: ImageTargetCategory;
  url: URL;
}

const SINAIMG_HOST_PATTERN = /^([a-z0-9-]+\.)?sinaimg\.cn$/i;
const IPV4_PATTERN = /^\d+\.\d+\.\d+\.\d+$/;

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lowerHostname = hostname.toLowerCase();
  if (lowerHostname === "localhost" || lowerHostname.endsWith(".localhost")) {
    return true;
  }
  if (IPV4_PATTERN.test(lowerHostname)) {
    return true;
  }
  if (lowerHostname.includes(":") || lowerHostname.startsWith("[") || lowerHostname.endsWith("]")) {
    return true;
  }
  return false;
}

export function validateImageUrl(rawUrlString: string): ValidatedImageTarget {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrlString);
  } catch {
    throw new InvalidParamsError("Invalid image URL format");
  }

  if (parsedUrl.protocol !== "https:") {
    throw new InvalidParamsError("Only HTTPS protocol is permitted for image proxy");
  }

  if (parsedUrl.username || parsedUrl.password) {
    throw new InvalidParamsError("Userinfo in image URL is not permitted");
  }

  if (parsedUrl.port && parsedUrl.port !== "443") {
    throw new InvalidParamsError("Custom ports are not permitted for image proxy");
  }

  const hostname = parsedUrl.hostname.toLowerCase();
  if (isPrivateOrLoopbackHost(hostname)) {
    throw new InvalidParamsError("Private or loopback hosts are not permitted");
  }

  if (SINAIMG_HOST_PATTERN.test(hostname)) {
    return {
      category: "public-avatar",
      url: parsedUrl,
    };
  }

  if (hostname === "upload.api.weibo.com" || hostname === "api.weibo.com") {
    if (parsedUrl.pathname === "/2/mss/msget") {
      return {
        category: "authenticated-media",
        url: parsedUrl,
      };
    }
    throw new InvalidParamsError("Unsupported media path for Weibo API domain");
  }

  throw new InvalidParamsError("Host is not permitted for image proxy");
}

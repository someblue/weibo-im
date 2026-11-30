import { proxyImage } from "../image-proxy/service";
import { UpstreamProtocolError } from "../weibo/errors";
import { saveDownloadedFile } from "./service";

const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/apng": "png",
  "image/webp": "webp", "image/gif": "gif", "image/bmp": "bmp", "image/tiff": "tiff",
  "image/avif": "avif", "image/heic": "heic", "image/heif": "heif",
};

export async function saveOriginalImage(url: string, cookie?: string): Promise<string> {
  const response = await proxyImage(url, cookie);
  const contentType = response.headers.get("content-type") || "";
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length) throw new UpstreamProtocolError("Downloaded image is empty");
  const fid = new URL(url).searchParams.get("fid");
  const stem = fid && /^[a-zA-Z0-9_-]{1,100}$/.test(fid) ? `weibo-image-${fid}` : "weibo-image";
  const filename = `${stem}.${IMAGE_EXTENSIONS[contentType] || "img"}`;
  const saved = await saveDownloadedFile({ filename, contentType, bytes });
  return saved.filename;
}

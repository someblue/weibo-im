import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { GET as metadataRoute, POST as saveRoute } from "@/app/api/file/route";
import { MAX_FILE_BYTES, safeFilename } from "@/server/file-download/service";
import { validateFileRedirectUrl, validateFileUrl } from "@/server/file-download/validator";

const attachment = "https://upload.api.weibo.com/2/mss/msget?fid=known_file_42&source=209678993";
const temporaryDirectories: string[] = [];

function temporaryDownloadDirectory(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "weibo-im-file-test-"));
  temporaryDirectories.push(directory);
  vi.stubEnv("WEIBO_IM_DOWNLOAD_DIR", directory);
  return directory;
}

function saveRequest({
  host = "localhost",
  origin = "http://localhost",
  requestUrl = "http://localhost/api/file",
  url = attachment,
}: {
  host?: string;
  origin?: string | null;
  requestUrl?: string;
  url?: string;
} = {}): NextRequest {
  const headers: Record<string, string> = { "Content-Type": "application/json", Host: host };
  if (origin !== null) headers.Origin = origin;
  return new NextRequest(requestUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({ url }),
  });
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("file attachment download boundary", () => {
  it("accepts only the authenticated attachment endpoint and its public Sina CDN redirect", () => {
    expect(validateFileUrl(attachment).category).toBe("authenticated-file");
    expect(validateFileRedirectUrl("https://wx3.sinaimg.cn/large/archive.rar").category).toBe("public-file");
    expect(() => validateFileUrl("https://wx3.sinaimg.cn/large/archive.rar")).toThrow();
    expect(() => validateFileRedirectUrl("https://evil.example/archive.rar")).toThrow();
    expect(() => validateFileUrl("https://upload.api.weibo.com:8443/2/mss/msget?fid=x")).toThrow();
  });

  it("reads the trusted upstream filename and size while dropping the cookie at the CDN", async () => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, {
        status: 302,
        headers: {
          location: "https://wx3.sinaimg.cn/large/report.docx",
          "content-disposition": "attachment; filename*=UTF-8''%E4%B9%9D%E6%9C%88%E6%93%8D%E4%BD%9C%E5%BF%83%E5%BE%97.docx",
        },
      }))
      .mockResolvedValueOnce(new Response("metadata body is cancelled", {
        headers: {
          "content-length": "446669",
          "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        },
      }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await metadataRoute(new NextRequest("http://localhost/api/file?url=" + encodeURIComponent(attachment)));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      file: { byteLength: 446669, filename: "九月操作心得.docx" },
    });
    expect(fetchMock.mock.calls[0][1].headers.Cookie).toBe("SUB=synthetic-download-cookie");
    expect(fetchMock.mock.calls[1][1].headers.Cookie).toBeUndefined();
  });

  it("reports success only after bytes exist in Downloads and never overwrites a same-name file", async () => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    const directory = temporaryDownloadDirectory();
    const upstream = () => new Response("real file bytes", {
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "content-disposition": "attachment; filename*=UTF-8''%E4%B9%9D%E6%9C%88%E6%93%8D%E4%BD%9C%E5%BF%83%E5%BE%97.docx",
      },
    });
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(upstream())
      .mockResolvedValueOnce(upstream()));

    // Packaged Next may synthesize nextUrl from an internal localhost base while the real request
    // authority and WebView Origin are both the desktop address. This exact shape failed natively.
    const packagedRequest = () => saveRequest({
      host: "127.0.0.1:43183",
      origin: "http://127.0.0.1:43183",
      requestUrl: "http://localhost:3000/api/file",
    });
    const first = await saveRoute(packagedRequest());
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      ok: true,
      file: { byteLength: 15, filename: "九月操作心得.docx" },
    });
    expect(readFileSync(path.join(directory, "九月操作心得.docx"), "utf8")).toBe("real file bytes");

    const second = await saveRoute(packagedRequest());
    expect(await second.json()).toEqual({
      ok: true,
      file: { byteLength: 15, filename: "九月操作心得 (1).docx" },
    });
    expect(readdirSync(directory).sort()).toEqual(["九月操作心得 (1).docx", "九月操作心得.docx"]);
  });

  it("gives callers an explicit error for expired links, unsafe redirects, and empty bodies", async () => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("expired", { status: 403 })));
    const expired = await metadataRoute(new NextRequest("http://localhost/api/file?url=" + encodeURIComponent(attachment)));
    expect(expired.status).toBe(502);
    expect((await expired.json()).error.code).toBe("UPSTREAM_ERROR");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, {
      status: 302, headers: { location: "https://attacker.example/file" },
    })));
    const redirect = await metadataRoute(new NextRequest("http://localhost/api/file?url=" + encodeURIComponent(attachment)));
    expect(redirect.status).toBe(502);
    expect((await redirect.json()).error.message).toContain("Redirect target");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { headers: { "content-type": "application/octet-stream" } })));
    temporaryDownloadDirectory();
    const empty = await saveRoute(saveRequest());
    expect(empty.status).toBe(502);
    expect((await empty.json()).error.code).toBe("PROTOCOL_ERROR");
  });

  it("rejects a cross-origin save before fetching or writing", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await saveRoute(saveRequest({ origin: "https://attacker.example" }));
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("INVALID_PARAMS");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects missing, wrong-port, and wrong-scheme origins before fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const request of [
      saveRequest({ origin: null }),
      saveRequest({ host: "127.0.0.1:43183", origin: "http://127.0.0.1:43184" }),
      saveRequest({ host: "127.0.0.1:43183", origin: "https://127.0.0.1:43183" }),
    ]) {
      const response = await saveRoute(request);
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe("INVALID_PARAMS");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never trusts a path or control character from Content-Disposition", () => {
    expect(safeFilename(
      "attachment; filename*=UTF-8''9%E6%9C%88%E6%93%8D%E4%BD%9C%E5%BF%83%E5%BE%97.docx",
      "fallback.docx"
    )).toBe("9月操作心得.docx");
    expect(safeFilename(
      'attachment; filename="9%E6%9C%88%E6%93%8D%E4%BD%9C%E5%BF%83%E5%BE%97.docx"',
      "fallback.docx"
    )).toBe("9月操作心得.docx");
    expect(safeFilename(
      "attachment; filename*=UTF-8''9%25E6%259C%2588%25E6%2593%258D%25E4%25BD%259C.docx",
      "fallback.docx"
    )).toBe("9月操作.docx");
    expect(safeFilename('attachment; filename="../../unsafe\\name.rar"', "fallback.rar")).toBe("....unsafename.rar");
    expect(safeFilename('attachment; filename="\r\nInjected: x"', "fallback.rar")).toBe("Injected: x");
    expect(safeFilename(null, "fallback.rar")).toBe("fallback.rar");
    expect(MAX_FILE_BYTES).toBeGreaterThan(10 * 1024 * 1024);
  });
});

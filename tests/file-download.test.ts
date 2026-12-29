import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { linkSync } from "node:fs";
import { access, open } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from "node:zlib";
import { NextRequest } from "next/server";
import { GET as metadataRoute, POST as saveRoute } from "@/app/api/file/route";
import { offlineResource } from "@/server/backup/history";
import {
  revealRecordedAttachment,
  runFileManager,
} from "@/server/file-download/download-records";
import { MAX_FILE_BYTES, safeFilename, suggestedFilename } from "@/server/file-download/service";
import { decodeAttachment } from "@/server/file-download/raw-response";
import { validateFileRedirectUrl, validateFileUrl } from "@/server/file-download/validator";
import { fileIdentity } from "@/server/file-download/file-identity";
import * as store from "@/server/store";
import { revealInExplorer } from "@/server/file-download/windows-reveal";
import { saveDialog } from "@/server/file-download/save-dialog";

vi.mock("@/server/file-download/windows-reveal", () => ({ revealInExplorer: vi.fn() }));
vi.mock("@/server/file-download/save-dialog", () => ({ saveDialog: vi.fn() }));
const dialog = vi.mocked(saveDialog);

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock("@/server/file-download/raw-response", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/server/file-download/raw-response")>(),
  async requestAttachment(target: { url: URL }, options: object) {
    const response: Response = await requestMock(target.url, options);
    const body = response.body ? Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>) : Readable.from([]);
    return Object.assign(body, {
      statusCode: response.status, headers: Object.fromEntries(response.headers), complete: true,
    });
  },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open), access: vi.fn(fs.access) };
});
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, linkSync: vi.fn(fs.linkSync) };
});

const attachment = "https://upload.api.weibo.com/2/mss/msget?fid=known_file_42&source=209678993";
const temporaryDirectories: string[] = [];

function temporaryDownloadDirectory(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "weibo-im-file-test-"));
  temporaryDirectories.push(directory);
  vi.stubEnv("WEIBO_IM_DOWNLOAD_DIR", directory);
  return directory;
}

function saveRequest({
  accountId,
  host = "localhost",
  origin = "http://localhost",
  requestUrl = "http://localhost/api/file",
  action = "download",
  messageId = "9201",
  url = attachment,
}: {
  accountId?: string;
  host?: string;
  origin?: string | null;
  requestUrl?: string;
  action?: string;
  messageId?: string;
  url?: string;
} = {}): NextRequest {
  const headers: Record<string, string> = { "Content-Type": "application/json", Host: host };
  if (origin !== null) headers.Origin = origin;
  return new NextRequest(requestUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({ action, accountId, messageId, url }),
  });
}

afterEach(() => {
  vi.mocked(revealInExplorer).mockReset();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  store.resetStoreForTests();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  requestMock.mockReset();
  dialog.mockReset();
  vi.restoreAllMocks();
});

describe("desktop save as", () => {
  function setup() {
    vi.stubEnv("WEIBO_COOKIE", "SUB=fixture");
    vi.stubEnv("WEIBO_IM_DATA_DIR", temporaryDownloadDirectory());
    const selected = temporaryDownloadDirectory();
    const defaults = temporaryDownloadDirectory();
    const target = path.join(selected, "chosen (1) & \u4e00.mp4");
    return { target, selected, defaults };
  }
  const save = (messageId = "9201") => saveRoute(saveRequest({ action: "saveAs", messageId }));
  const inspect = () => metadataRoute(new NextRequest("http://localhost/api/file?url=" + encodeURIComponent(attachment)));

  it("shares only confirmed choices across accounts and restarts, falling back without forgetting", async () => {
    const { target, defaults, selected } = setup();
    const next = temporaryDownloadDirectory();
    vi.stubEnv("WEIBO_IM_DOWNLOAD_DIR", undefined);
    vi.stubEnv("WEIBO_DESKTOP_DOWNLOAD_DIR", defaults);
    const second = path.join(next, "next.txt");
    dialog.mockResolvedValueOnce(target);
    requestMock.mockResolvedValueOnce(new Response("video"));
    expect((await save()).ok).toBe(true);
    expect(dialog).toHaveBeenLastCalledWith("choose", "attachment", defaults);
    store.resetStoreForTests();
    vi.stubEnv("WEIBO_ACCOUNT_ID", "9002");
    dialog.mockResolvedValueOnce(null);
    await save("other");
    expect(dialog).toHaveBeenLastCalledWith("choose", "attachment", selected);
    writeFileSync(second, "keep");
    dialog.mockResolvedValueOnce(second).mockResolvedValueOnce(false);
    expect(await (await save("other")).json()).toMatchObject({ download: { status: "cancelled" } });
    expect(readFileSync(second, "utf8")).toBe("keep");
    dialog.mockResolvedValueOnce(second).mockResolvedValueOnce(true);
    requestMock.mockResolvedValueOnce(new Response("bad", { status: 502 }));
    expect((await save("other")).ok).toBe(false);
    dialog.mockResolvedValueOnce(path.join(next, "new.txt"));
    requestMock.mockResolvedValueOnce(new Response("document"));
    expect((await save("other")).ok).toBe(true);
    expect(dialog.mock.calls.filter(([mode]) => mode === "choose").map(call => call[2]))
      .toEqual([defaults, selected, selected, selected, selected]);
    vi.stubEnv("WEIBO_ACCOUNT_ID", "9001");
    dialog.mockResolvedValue(null);
    vi.mocked(access).mockRejectedValueOnce(Object.assign(new Error(), { code: "EACCES" }));
    await save();
    expect(dialog).toHaveBeenLastCalledWith("choose", "attachment", defaults);
    await save();
    expect(dialog).toHaveBeenLastCalledWith("choose", "attachment", next);
    rmSync(next, { recursive: true });
    await save();
    expect(dialog).toHaveBeenLastCalledWith("choose", "attachment", defaults);
  });

  it("does not remember a destination when download registration fails", async () => {
    const { target, defaults } = setup();
    dialog.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    requestMock.mockResolvedValueOnce(new Response("complete"));
    vi.spyOn(store, "confirmDownload").mockImplementationOnce(() => { throw new Error("busy"); });
    expect(await (await save()).json()).toMatchObject({ error: { code: "FILE_TARGET_RECORD_ERROR" } });
    expect(readFileSync(target, "utf8")).toBe("complete");
    await save();
    expect(dialog).toHaveBeenLastCalledWith("choose", "attachment", defaults);
  });

  it("never exposes partial new files and cleans up a failed stage", async () => {
    const { target, selected, defaults } = setup();
    dialog.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    requestMock.mockResolvedValueOnce(new Response("document"));
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    let visible: string[] = [];
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const handle = await fs.open(...args);
      handle.writeFile = async () => {
        await handle.write("half");
        visible = readdirSync(selected);
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      };
      return handle;
    });
    expect(await (await save()).json()).toMatchObject({ error: { code: "FILE_TARGET_FULL" } });
    expect(visible).toEqual([expect.stringMatching(/^Weibo-Recovery-/)]);
    expect(readdirSync(selected)).toEqual([]);
    await save();
    expect(dialog).toHaveBeenLastCalledWith("choose", "attachment", defaults);
  });

  it.each([null, 7])("reports received bytes only to this active attachment (length %s)", async total => {
    const { target } = setup();
    dialog.mockResolvedValueOnce(target);
    const stream = new TransformStream<Uint8Array, Uint8Array>();
    const writer = stream.writable.getWriter();
    requestMock.mockResolvedValueOnce(new Response(stream.readable, {
      headers: total ? { "content-length": String(total) } : {},
    }));
    const progress = async (messageId = "9201") => (await (await metadataRoute(new NextRequest(
      "http://localhost/api/file?" + new URLSearchParams({ url: attachment, messageId, progressOnly: "1" }),
    ))).json()).progress;
    const pending = save();
    await writer.write(Buffer.from("abc"));
    await vi.waitFor(async () => expect(await progress()).toEqual({ phase: "receiving", received: 3, total }));
    expect(await progress("elsewhere")).toBeNull();
    await writer.write(Buffer.from("defg"));
    await writer.close();
    expect((await pending).ok).toBe(true);
    expect(await progress()).toBeNull();
  });

  it.each([
    ["a.html", 'attachment; filename="a.html"', "text/html; charset=UTF-8", false],
    ["报告.HTM", "Attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.HTM", "text/html", true],
    ["b.html", "attachment; filename=b.html", "application/xhtml+xml", false],
  ] as const)("saves HTML attachment %s byte-for-byte without serving it inline", async (filename, disposition, type, redirect) => {
    const target = path.join(setup().selected, filename);
    dialog.mockResolvedValueOnce(target);
    const bytes = Buffer.from("<p>合成附件</p>\r\n");
    for (let i = 0; i < 2; i++) {
      if (redirect) requestMock.mockResolvedValueOnce(new Response(null, {
        status: 302, headers: { location: "https://wx3.sinaimg.cn/large/file" },
      }));
      requestMock.mockResolvedValueOnce(new Response(bytes, { headers: {
        "content-type": type, "content-disposition": disposition, "content-length": String(bytes.length),
      } }));
    }
    const metadata = await inspect();
    const saved = await save();
    expect([metadata.status, saved.status]).toEqual([200, 200]);
    for (const response of [metadata, saved]) {
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toMatchObject({ ok: true, file: { filename, byteLength: bytes.length } });
    }
    expect(readFileSync(target)).toEqual(bytes);
    expect(store.getDownloadedFile("9201", attachment)?.filename).toBe(filename);
  });

  it.each([
    ["login page", "", false],
    ["inline", "inline; filename=a.html", false],
    ["missing name", "attachment", false],
    ["other file", "attachment; filename=a.pdf", false],
    ["unrelated parameter", "attachment; x-filename=a.html", false],
    ["quoted parameter", 'attachment; note="fake; filename=a.html"; filename=a.pdf', false],
    ["preferred name", "attachment; filename=a.html; filename*=UTF-8''a.pdf", false],
    ["redirect to login page", "", true],
  ] as const)("rejects HTML responses for %s even when saving as HTML", async (_, disposition, redirect) => {
    const target = path.join(setup().selected, "chosen.html");
    writeFileSync(target, "keep");
    dialog.mockResolvedValueOnce(target).mockResolvedValueOnce(true);
    for (let i = 0; i < 2; i++) {
      if (redirect) requestMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: {
        location: "https://wx3.sinaimg.cn/large/a.html", "content-disposition": "attachment; filename=a.html",
      } }));
      const headers = new Headers({ "content-type": "text/html" });
      if (disposition) headers.set("content-disposition", disposition);
      requestMock.mockResolvedValueOnce(new Response("<p>Login required</p>", { headers }));
    }
    for (const response of [await inspect(), await save()]) {
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ error: { code: "PROTOCOL_ERROR" } });
    }
    expect(readFileSync(target, "utf8")).toBe("keep");
    expect(store.getDownloadedFile("9201", attachment)).toBeNull();
  });

  it("rejects stale account metadata, download and reveal before accessing a file", async () => {
    setup();
    vi.stubEnv("WEIBO_ACCOUNT_ID", "21");
    const query = new URLSearchParams({ accountId: "uid:22", messageId: "9201", url: attachment });
    expect((await metadataRoute(new NextRequest("http://localhost/api/file?" + query))).status).toBe(409);
    for (const action of ["saveAs", "download", "reveal"]) {
      expect((await saveRoute(saveRequest({ action, accountId: "uid:22" }))).status).toBe(409);
    }
    expect(dialog).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("cancels before transfer and ignores paths and replacement flags supplied over HTTP", async () => {
    const { target, defaults } = setup();
    vi.stubEnv("WEIBO_DESKTOP_PARENT_PID", "1");
    writeFileSync(target, "keep");
    dialog.mockResolvedValueOnce(null).mockResolvedValueOnce(target).mockResolvedValueOnce(false);
    const request = new NextRequest("http://localhost/api/file", {
      method: "POST",
      headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" },
      body: JSON.stringify({
        messageId: "9201", url: attachment, suggestedName: "../escape.txt", localPath: target, overwrite: true,
      }),
    });
    for (const attempt of [request, saveRequest()]) {
      expect(await (await saveRoute(attempt)).json()).toEqual({ ok: true, download: { status: "cancelled" } });
    }
    expect(dialog.mock.calls).toEqual([["choose", ".._escape.txt", defaults], ["choose", "attachment", defaults], ["replace", target]]);
    expect(requestMock).not.toHaveBeenCalled();
    expect(store.getDownloadedFile("9201", attachment)).toBeNull();
    expect(readFileSync(target, "utf8")).toBe("keep");
    expect(readdirSync(defaults)).toEqual([]);
  });

  it("prompts again after failure, persists the exact choice and reveals it without another dialog", async () => {
    const { target, selected, defaults } = setup();
    vi.stubEnv("WEIBO_IM_DB", path.join(defaults, "records.sqlite"));
    store.resetStoreForTests();
    const failed = path.join(selected, "first.txt");
    writeFileSync(failed, "old");
    dialog.mockResolvedValueOnce(failed).mockResolvedValueOnce(true).mockResolvedValueOnce(target);
    requestMock.mockResolvedValueOnce(new Response("partial", { status: 206 }))
      .mockResolvedValueOnce(new Response("video"));
    expect((await save()).ok).toBe(false);
    expect(readFileSync(failed, "utf8")).toBe("old");
    const result = await (await save()).json();
    expect(result.file).toMatchObject({ filename: path.basename(target), selected: true, byteLength: 5 });
    expect(JSON.stringify(result)).not.toContain(selected);
    expect(readFileSync(target, "utf8")).toBe("video");
    store.resetStoreForTests();
    for (const platform of ["darwin", "win32"] as const) {
      const run = vi.fn().mockResolvedValue(undefined);
      await revealRecordedAttachment({ messageId: "9201", attachmentUrl: attachment }, { run, platform });
      if (platform === "win32") {
        expect(revealInExplorer).toHaveBeenCalledWith(target);
        expect(run).not.toHaveBeenCalled();
      } else {
        expect(run).toHaveBeenCalledWith("open", ["-R", target]);
      }
    }
    expect(dialog).toHaveBeenCalledTimes(3);
  });

  it("requires Explorer selection and preserves a valid record after a failed reveal", async () => {
    const { target } = setup();
    dialog.mockResolvedValueOnce(target);
    requestMock.mockResolvedValueOnce(new Response("reveal bytes"));
    expect((await save()).ok).toBe(true);
    const identity = { messageId: "9201", attachmentUrl: attachment };
    const reveal = () => revealRecordedAttachment(identity, { platform: "win32" });
    vi.mocked(revealInExplorer).mockRejectedValueOnce(new Error("No selection"));
    await expect(reveal()).rejects.toMatchObject({ errorCode: "FILE_REVEAL_ERROR" });
    expect(store.getDownloadedFile("9201", attachment)?.localPath).toBe(target);
    await expect(reveal()).resolves.toMatchObject({ filename: path.basename(target) });
    expect(revealInExplorer).toHaveBeenCalledWith(target);
    expect(dialog).toHaveBeenCalledTimes(1);
  });

  it("retires an equal-length previous download and replaces a longer file", async () => {
    const { target, selected } = setup();
    writeFileSync(target, "old contents");
    dialog.mockResolvedValueOnce(target).mockResolvedValueOnce(true)
      .mockResolvedValueOnce(target).mockResolvedValueOnce(true);
    requestMock.mockResolvedValueOnce(new Response("aaaa")).mockResolvedValueOnce(new Response("bbbb"));
    expect((await save()).ok).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("aaaa");
    expect((await save("9202")).ok).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("bbbb");
    expect(readdirSync(selected)).toEqual([path.basename(target)]);
    expect(store.getDownloadedFile("9201", attachment)).toBeNull();
    expect(store.getDownloadedFile("9202", attachment)?.localPath).toBe(target);
  });

  it.each(["write", "publish", "interloper"])("preserves the previous bytes on %s failure", async fault => {
    const { target, selected } = setup();
    dialog.mockResolvedValueOnce(target);
    requestMock.mockResolvedValueOnce(new Response("previous same length"));
    expect((await save("original")).ok).toBe(true);
    const original = store.getDownloadedFile("original", attachment);
    expect(original?.localPath).toBe(target);
    dialog.mockResolvedValueOnce(target).mockResolvedValueOnce(true);
    requestMock.mockResolvedValueOnce(new Response("replacement"));
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    if (fault === "write") {
      vi.mocked(open).mockImplementationOnce(async (...args) => {
        const handle = await fs.open(...args);
        handle.writeFile = async () => {
          await handle.write("half");
          throw Object.assign(new Error("No space"), { code: "ENOSPC" });
        };
        return handle;
      });
    } else {
      const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
      vi.mocked(linkSync).mockImplementationOnce((from, to) => {
        if (fault === "publish") throw new Error("Cannot publish");
        writeFileSync(target, "foreign", { flag: "wx" });
        actual.linkSync(from, to);
      });
    }
    const result = await save();
    expect(result.ok).toBe(false);
    expect(store.getDownloadedFile("9201", attachment)).toBeNull();
    if (fault === "interloper") {
      expect(await result.json()).toMatchObject({ error: { code: "FILE_RECOVERY" } });
      const recovery = readdirSync(selected).find(name => name.startsWith("Weibo-Recovery-"))!;
      expect(readFileSync(target, "utf8")).toBe("foreign");
      expect(readFileSync(path.join(selected, recovery, "previous"), "utf8")).toBe("previous same length");
    } else {
      expect(readFileSync(target, "utf8")).toBe("previous same length");
      expect(readdirSync(selected)).toEqual([path.basename(target)]);
      expect(store.getDownloadedFile("original", attachment)).toEqual(original);
      const run = vi.fn().mockResolvedValue(undefined);
      await revealRecordedAttachment({ messageId: "original", attachmentUrl: attachment }, { run, platform: "darwin" });
      expect(run).toHaveBeenCalledWith("open", ["-R", target]);
      expect(store.getDatabase().prepare("select message_id from backup_download_owners").all())
        .toEqual([{ message_id: "original" }]);
    }
  });

  it("keeps the previous selection on cancel and uses the new choice on a repeated save", async () => {
    const { target } = setup();
    const second = target + ".new";
    dialog.mockResolvedValueOnce(target).mockResolvedValueOnce(null).mockResolvedValueOnce(second);
    requestMock.mockResolvedValueOnce(new Response("one")).mockResolvedValueOnce(new Response("two"));
    expect((await save()).ok).toBe(true);
    expect(await (await save()).json()).toMatchObject({ download: { status: "cancelled" } });
    expect(store.getDownloadedFile("9201", attachment)?.localPath).toBe(target);
    expect((await save()).ok).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("one");
    expect(readFileSync(second, "utf8")).toBe("two");
    expect(store.getDownloadedFile("9201", attachment)?.localPath).toBe(second);
  });

  it.each(["vacant", "existing", "commit"])("protects a replacement at a %s path", async phase => {
    const { target, defaults } = setup();
    dialog.mockResolvedValueOnce(target);
    if (phase === "existing") {
      writeFileSync(target, "old");
      dialog.mockResolvedValueOnce(true);
    }
    const swap = () => {
      if (phase !== "vacant") renameSync(target, target + ".held");
      writeFileSync(target, "other", { flag: "wx" });
    };
    if (phase === "commit") {
      const confirm = store.confirmDownload;
      vi.spyOn(store, "confirmDownload").mockImplementationOnce((...args) => {
        confirm(...args);
        swap();
      });
    }
    requestMock.mockImplementationOnce(async () => {
      if (phase !== "commit") swap();
      return new Response("video");
    });
    expect((await save()).ok).toBe(false);
    expect(store.getDownloadedFile("9201", attachment)).toBeNull();
    expect(readFileSync(target, "utf8")).toBe("other");
    expect(readdirSync(defaults)).toEqual([]);
    if (phase === "existing") expect(readFileSync(target + ".held", "utf8")).toBe("old");
  });
});

describe("file attachment download boundary", () => {
  it("serves offline HTML bytes only as a sandboxed binary attachment", () => {
    const digest = "a".repeat(64);
    store.getDatabase().prepare("insert into backup_blobs values(?,?,?)").run("uid:9001", digest, Buffer.from("<p>file</p>"));
    const { headers } = offlineResource("uid:9001", digest);
    expect(headers.get("content-type")).toBe("application/octet-stream");
    expect(headers.get("content-disposition")).toBe("attachment");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("content-security-policy")).toContain("sandbox");
  });

  it("accepts only the authenticated attachment endpoint and its public Sina CDN redirect", () => {
    expect(validateFileUrl(attachment).category).toBe("authenticated-file");
    expect(validateFileRedirectUrl("https://wx3.sinaimg.cn/large/archive.rar").category).toBe("public-file");
    expect(() => validateFileUrl("https://wx3.sinaimg.cn/large/archive.rar")).toThrow();
    expect(() => validateFileRedirectUrl("https://evil.example/archive.rar")).toThrow();
    expect(() => validateFileUrl("https://upload.api.weibo.com:8443/2/mss/msget?fid=x")).toThrow();
  });

  it("reads the trusted upstream filename and size while dropping the cookie at the CDN", async () => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    requestMock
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

    const response = await metadataRoute(new NextRequest("http://localhost/api/file?url=" + encodeURIComponent(attachment)));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      file: { byteLength: 446669, filename: "九月操作心得.docx" },
    });
    expect(requestMock.mock.calls[0][1].headers.Cookie).toBe("SUB=synthetic-download-cookie");
    expect(requestMock.mock.calls[1][1].headers.Cookie).toBeUndefined();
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
    requestMock
      .mockResolvedValueOnce(upstream())
      .mockResolvedValueOnce(upstream());

    // Packaged Next may synthesize nextUrl from an internal localhost base while the real request
    // authority and WebView Origin are both the desktop address. This exact shape failed natively.
    const packagedRequest = (messageId: string) => saveRequest({
      host: "127.0.0.1:43183",
      origin: "http://127.0.0.1:43183",
      requestUrl: "http://localhost:3000/api/file",
      messageId,
    });
    const first = await saveRoute(packagedRequest("9201"));
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      ok: true,
      file: { byteLength: 15, filename: "九月操作心得.docx" },
      download: { status: "saved" },
    });
    expect(readFileSync(path.join(directory, "九月操作心得.docx"), "utf8")).toBe("real file bytes");

    const second = await saveRoute(packagedRequest("9202"));
    expect(await second.json()).toMatchObject({
      ok: true,
      file: { byteLength: 15, filename: "九月操作心得 (1).docx" },
      download: { status: "saved" },
    });
    expect(readdirSync(directory).sort()).toEqual(["九月操作心得 (1).docx", "九月操作心得.docx"]);
  });

  it.each([
    ["north.txt", "application/octet-stream", 65536],
    ["sea.mp4", "video/mp4", 352676],
  ] as const)("rejects an unsolicited quarter of %s and retries the whole file", async (filename, type, size) => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    const directory = temporaryDownloadDirectory();
    const original = Buffer.alloc(size, "fixture");
    const part = original.subarray(0, size / 4);
    const headers = { "content-type": type, "content-disposition": "attachment; filename=" + filename };
    requestMock
      .mockResolvedValueOnce(new Response(null, {
        status: 302, headers: { location: "https://wx3.sinaimg.cn/large/" + filename },
      }))
      .mockResolvedValueOnce(new Response(part, {
        status: 206,
        headers: {
          ...headers,
          "content-length": String(part.length),
          "content-range": `bytes 0-${part.length - 1}/${size}`,
        },
      }))
      .mockResolvedValueOnce(new Response(original, { headers }));

    const failed = await saveRoute(saveRequest());
    expect(failed.status).toBe(502);
    expect((await failed.json()).error.code).toBe("PROTOCOL_ERROR");
    expect(readdirSync(directory)).toEqual([]);
    expect(store.getDownloadedFile("9201", attachment)).toBeNull();

    const retry = await saveRoute(saveRequest());
    expect(await retry.json()).toMatchObject({ download: { status: "saved" }, file: { byteLength: size } });
    expect(readFileSync(path.join(directory, filename)).equals(original)).toBe(true);
    expect(store.getDownloadedFile("9201", attachment)?.byteLength).toBe(size);
    expect(requestMock).toHaveBeenCalledTimes(3);
    for (const [, init] of requestMock.mock.calls) expect(new Headers(init.headers).has("range")).toBe(false);
  });

  it.each<[number, Record<string, string>]>([
    [206, {}],
    [206, { "content-range": "bytes 0-3/4" }],
    [200, { "content-range": "bytes 0-3/16" }],
    [200, { "content-range": "invalid" }],
    [200, { "content-range": "" }],
    [200, { "content-type": "multipart/byteranges; boundary=test" }],
    [200, { "content-length": "16" }],
    [200, { "content-length": "3" }],
    [200, { "content-length": "4e0" }],
    [200, { "content-length": String(MAX_FILE_BYTES + 1) }],
  ])("does not save a suspect HTTP %i body with headers %j", async (status, headers) => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    const directory = temporaryDownloadDirectory();
    requestMock.mockResolvedValue(new Response("part", { status, headers }));
    const result = await saveRoute(saveRequest());
    expect(result.status).toBe(502);
    expect(readdirSync(directory)).toEqual([]);
    expect(store.getDownloadedFile("9201", attachment)).toBeNull();
  });

  const original = Buffer.alloc(65536, "fixture");
  const gzip = gzipSync(original);
  const badChecksum = Buffer.from(gzip);
  badChecksum[badChecksum.length - 8] ^= 1;

  it("limits decoded bytes independently of the wire size", async () => {
    expect(gzip.length).toBeLessThan(original.length);
    await expect(decodeAttachment(gzip, "gzip", original.length - 1))
      .rejects.toMatchObject({ code: "ERR_BUFFER_TOO_LARGE" });
    expect((await decodeAttachment(gzip, "gzip", original.length)).equals(original)).toBe(true);
  });

  it.each([
    ["truncated", gzip.subarray(0, gzip.length / 2)],
    ["missing trailer", gzip.subarray(0, -8)],
    ["bad checksum", badChecksum],
  ] as const)("rejects gzip with %s even when the wire length matches, then retries", async (_, body) => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    const directory = temporaryDownloadDirectory();
    const encoded = (data: Uint8Array) => new Response(Buffer.from(data), {
      headers: { "content-encoding": "gzip", "content-length": String(data.length) },
    });
    requestMock.mockResolvedValueOnce(encoded(body)).mockResolvedValueOnce(encoded(gzip));
    expect((await saveRoute(saveRequest())).status).toBe(502);
    expect(readdirSync(directory)).toEqual([]);
    expect(store.getDownloadedFile("9201", attachment)).toBeNull();
    const retry = await saveRoute(saveRequest());
    const { file } = await retry.json();
    expect(file.byteLength).toBe(original.length);
    expect(readFileSync(path.join(directory, file.filename)).equals(original)).toBe(true);
    expect(requestMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["x-gzip", gzip],
    ["br", brotliCompressSync(original)],
    ["deflate", deflateSync(original)],
    ["deflate", deflateRawSync(original)],
    ["gzip, br", brotliCompressSync(gzip)],
  ] as const)("decodes %s before saving", async (encoding, body) => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    const directory = temporaryDownloadDirectory();
    requestMock.mockResolvedValueOnce(new Response(body, { headers: { "content-encoding": encoding } }));
    const { file } = await (await saveRoute(saveRequest())).json();
    expect(readFileSync(path.join(directory, file.filename)).equals(original)).toBe(true);
  });

  it("does not save bytes read before a stream error", async () => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    const directory = temporaryDownloadDirectory();
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(4)); },
      pull(controller) { controller.error(new Error("stream interrupted")); },
    });
    requestMock.mockResolvedValue(new Response(stream));
    expect((await saveRoute(saveRequest())).status).toBe(502);
    expect(readdirSync(directory)).toEqual([]);
    expect(store.getDownloadedFile("9201", attachment)).toBeNull();
  });

  it("coalesces duplicate clicks for one attachment before writing a second file", async () => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    const directory = temporaryDownloadDirectory();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    requestMock.mockImplementation(async () => {
      await gate;
      return new Response("one saved body", {
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": "attachment; filename=duplicate.bin",
        },
      });
    });

    const first = saveRoute(saveRequest());
    const second = saveRoute(saveRequest());
    release();
    const responses = await Promise.all([first, second]);
    const payloads = await Promise.all(responses.map((response) => response.clone().json()));

    expect(payloads).toEqual([
      expect.objectContaining({ ok: true }),
      expect.objectContaining({ ok: true }),
    ]);
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(readdirSync(directory)).toEqual(["duplicate.bin"]);
    expect(await responses[0].json()).toEqual(await responses[1].json());
  });

  it.each([
    ["record", "txt", "alternate", "FILE_RECORD_ERROR"],
    ["record", "mp4", "other video", "FILE_RECORD_ERROR"],
    ["swap", "txt", "alternate", "FILE_RECORD_ERROR"],
    ["commit", "txt", "alternate", "FILE_RECORD_ERROR"],
    ["commit", "mp4", "other video", "FILE_RECORD_ERROR"],
    ["locked rollback", "txt", "alternate", "FILE_RECORD_ERROR"],
    ["locked rollback", "mp4", "other video", "FILE_RECORD_ERROR"],
    ["publish", "txt", "alternate", "FILE_RECORD_ERROR"],
    ["publish", "mp4", "other video", "FILE_RECORD_ERROR"],
    ["locked publish", "txt", "alternate", "FILE_RECORD_ERROR"],
    ["locked publish", "mp4", "other video", "FILE_RECORD_ERROR"],
    ["write", "mp4", "other video", "FILE_SAVE_ERROR"],
    ["short", "txt", null, "FILE_SAVE_ERROR"],
    ["sync", "txt", "alternate", "FILE_SAVE_ERROR"],
    ["close", "txt", "alternate", "FILE_SAVE_ERROR"],
  ])("protects local files during %s for %s and retries separately", async (fault, ext, replacement, code) => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=fixture");
    const directory = temporaryDownloadDirectory();
    const target = path.join(directory, `sample.${ext}`);
    const held = path.join(directory, "held");
    const replace = () => {
      if (replacement === null) throw new Error("Unexpected replacement");
      renameSync(target, held);
      writeFileSync(target, replacement, { flag: "wx" });
    };
    const source = "original!";
    requestMock.mockImplementation(async () => new Response(source, {
      headers: {
        "content-type": ext === "mp4" ? "video/mp4" : "text/plain",
        "content-disposition": `attachment; filename=sample.${ext}`,
      },
    }));

    let blocker: DatabaseSync | undefined;
    if (fault.startsWith("locked")) {
      const database = path.join(directory, "records.sqlite");
      vi.stubEnv("WEIBO_IM_DB", database);
      store.resetStoreForTests();
      store.getDatabase().exec("pragma busy_timeout = 0");
      blocker = new DatabaseSync(database);
    }
    if (fault === "commit" || fault === "publish" || blocker) {
      let commits = fault.endsWith("publish") ? 2 : 1;
      const db = store.getDatabase();
      const exec = db.exec.bind(db);
      const spy = vi.spyOn(db, "exec").mockImplementation((sql) => {
        if (sql.toLowerCase() === "commit" && --commits === 0) {
          spy.mockRestore();
          replace();
          exec(sql);
          blocker?.exec("begin immediate");
          return;
        }
        exec(sql);
      });
    } else if (fault === "record" || fault === "swap") {
      const stage = store.stageDownload;
      vi.spyOn(store, "stageDownload").mockImplementationOnce((record) => {
        stage(record);
        replace();
        if (fault === "record") throw new Error("Registration failed");
      });
    } else {
      const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      vi.mocked(open).mockImplementationOnce(async (...args) => {
        const handle = await fs.open(...args);
        const close = handle.close.bind(handle);
        const fail = async () => {
          if (fault === "write") await handle.write("part");
          if (fault === "close") await close();
          replace();
          throw new Error(`Synthetic ${fault} failure`);
        };
        if (fault === "write") handle.writeFile = fail;
        if (fault === "short") handle.writeFile = async () => { await handle.write("part"); };
        if (fault === "sync") handle.sync = fail;
        if (fault === "close") handle.close = fail;
        return handle;
      });
    }

    const failed = await Promise.all([saveRoute(saveRequest()), saveRoute(saveRequest())])
      .finally(() => blocker?.close());
    for (const response of failed) {
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ ok: false, error: { code } });
    }
    expect(requestMock).toHaveBeenCalledTimes(1);
    if (replacement !== null) {
      expect(readFileSync(held, "utf8")).toBe(fault === "write" ? "part" : source);
    }
    expect(readFileSync(target, "utf8")).toBe(replacement ?? "part");
    const statusUrl = "http://localhost/api/file?statusOnly=1&messageId=9201&url=" + encodeURIComponent(attachment);
    const status = await metadataRoute(new NextRequest(statusUrl));
    expect(await status.json()).toEqual({ ok: true, file: null, download: null });
    expect(store.getDownloadedFile("9201", attachment)).toBeNull();
    expect(store.getDatabase().prepare("select account_id from backup_download_owners").all()).toEqual([]);
    if (fault === "locked publish") {
      // The first unlocked observation retires this operation even if the
      // original inode is subsequently put back in place.
      renameSync(target, path.join(directory, "alternate"));
      renameSync(held, target);
      store.resetStoreForTests();
      expect(store.getDownloadedFile("9201", attachment)).toBeNull();
    }

    const retry = await saveRoute(saveRequest());
    const filename = `sample (1).${ext}`;
    expect(await retry.json()).toMatchObject({ ok: true, file: { filename }, download: { status: "saved" } });
    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(readFileSync(target, "utf8")).toBe(fault === "locked publish" ? source : replacement ?? "part");
    expect(readFileSync(path.join(directory, filename), "utf8")).toBe(source);
    expect(store.getDownloadedFile("9201", attachment)?.filename).toBe(filename);
    expect(store.getDatabase().prepare("select account_id from backup_download_owners").all())
      .toEqual([{ account_id: "uid:9001" }]);
    expect(store.getDatabase().prepare("select * from pending_downloads").all()).toEqual([]);
  });

  it("remembers an observed swap until the writer lock clears, even after an early return", () => {
    const directory = temporaryDownloadDirectory();
    const database = path.join(directory, "records.sqlite");
    vi.stubEnv("WEIBO_IM_DB", database);
    store.resetStoreForTests();
    const db = store.getDatabase();
    db.exec("pragma busy_timeout = 0");
    const target = path.join(directory, "sample.txt");
    const held = path.join(directory, "held");
    writeFileSync(target, "saved", { flag: "wx" });
    const record = {
      localPath: target, filename: "sample.txt", attachmentUrl: attachment, messageId: "9201",
      contentType: "text/plain", savedAt: 123, byteLength: 5, operationId: "blocked",
      fileIdentity: fileIdentity(statSync(target, { bigint: true }))!,
    };
    store.stageDownload(record);
    store.confirmDownload(record, "uid:1");
    const lock = new DatabaseSync(database);
    try {
      lock.exec("begin immediate");
      renameSync(target, held);
      writeFileSync(target, "other", { flag: "wx" });
      expect(store.getDownloadedFile("9201", attachment)).toBeNull();
      renameSync(target, path.join(directory, "other"));
      renameSync(held, target);
      expect(store.getDownloadedFile("9201", attachment)).toBeNull();
      expect(db.prepare("select * from downloaded_files").all()).toHaveLength(1);
    } finally {
      lock.close();
    }
    expect(store.getDownloadedFile("9201", attachment)).toBeNull();
    expect(db.prepare("select * from downloaded_files").all()).toEqual([]);
    expect(db.prepare("select * from backup_download_owners").all()).toEqual([]);
    expect(readFileSync(target, "utf8")).toBe("saved");
    expect(readFileSync(path.join(directory, "other"), "utf8")).toBe("other");
  });

  it("isolates superseded confirmations and late rollbacks even for identical paths and times", async () => {
    const localPath = path.join(temporaryDownloadDirectory(), "sample.txt");
    writeFileSync(localPath, "saved", { flag: "wx" });
    const first = {
      localPath, filename: "sample.txt", attachmentUrl: attachment, messageId: "9201",
      contentType: "text/plain", savedAt: 123, byteLength: 5, operationId: "one",
      fileIdentity: fileIdentity(statSync(localPath, { bigint: true }))!,
    };
    const second = { ...first, operationId: "two" };
    store.stageDownload(first);
    store.stageDownload(second);
    expect(() => store.confirmDownload(first, "uid:1")).toThrow();
    expect(store.getDownloadedFile("9201", attachment)).toBeNull();
    store.confirmDownload(second, "uid:2");
    vi.stubEnv("WEIBO_COOKIE", "SUB=fixture");
    vi.stubEnv("WEIBO_ACCOUNT_ID", "1");
    const query = new URLSearchParams({ messageId: "9201", url: attachment, statusOnly: "1", accountId: "uid:1" });
    const status = await metadataRoute(new NextRequest("http://localhost/api/file?" + query));
    expect(await status.json()).toMatchObject({ ok: true, download: null });
    expect(() => store.confirmDownload(first, "uid:1")).toThrow();
    expect(() => store.stageDownload(first)).toThrow();
    store.deleteDownloadedFile(first);
    expect(store.getDownloadedFile("9201", attachment)).toEqual(second);
    expect(store.getDatabase().prepare("select account_id from backup_download_owners").all())
      .toEqual([{ account_id: "uid:2" }]);
  });

  it("fails closed for incomplete identity and keeps path-only behavior for legacy rows", async () => {
    const directory = temporaryDownloadDirectory();
    const localPath = path.join(directory, "file.txt");
    writeFileSync(localPath, "different length", { flag: "wx" });
    const db = store.getDatabase();
    db.prepare(`insert into downloaded_files
      (message_id,attachment_url,filename,local_path,byte_length,content_type,saved_at)
      values ('9201',?,'file.txt',?,7,'text/plain',123)`).run(attachment, localPath);
    const status = async () => (await metadataRoute(new NextRequest(
      "http://localhost/api/file?statusOnly=1&messageId=9201&url=" + encodeURIComponent(attachment)
    ))).json();
    expect(await status()).toMatchObject({ download: { status: "saved" } });
    db.exec("update downloaded_files set operation_id='attempt'");
    expect(await status()).toMatchObject({ download: null });
    expect(readFileSync(localPath, "utf8")).toBe("different length");
  });

  it("restores the real collision path after restart, then forgets a moved file", async () => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    const directory = temporaryDownloadDirectory();
    vi.stubEnv("WEIBO_IM_DB", path.join(directory, "records.sqlite"));
    store.resetStoreForTests();
    requestMock.mockResolvedValue(new Response("saved bytes", {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": "attachment; filename*=UTF-8''%E4%B8%AD%E6%96%87%20%E6%8A%A5%E5%91%8A%20%28%E6%9C%80%E7%BB%88%29%231.bin",
      },
    }));

    const saved = await saveRoute(saveRequest());
    expect((await saved.json()).file.filename).toBe("中文 报告 (最终)#1.bin");
    store.resetStoreForTests();

    const statusUrl = "http://localhost/api/file?statusOnly=1&messageId=9201&url=" +
      encodeURIComponent(attachment);
    const restored = await metadataRoute(new NextRequest(statusUrl));
    expect(await restored.json()).toMatchObject({
      ok: true,
      file: { filename: "中文 报告 (最终)#1.bin", byteLength: 11 },
      download: { status: "saved" },
    });

    renameSync(
      path.join(directory, "中文 报告 (最终)#1.bin"),
      path.join(directory, "moved.bin")
    );
    const stale = await metadataRoute(new NextRequest(statusUrl));
    expect(await stale.json()).toEqual({ ok: true, file: null, download: null });
  });

  it("hands a long-lived Finder process off within a bounded startup window", async () => {
    vi.useFakeTimers();
    class FakeChild extends EventEmitter {
      kill = vi.fn(() => true);
      unref = vi.fn();
    }
    const child = new FakeChild();
    const start = vi.fn(() => child);
    const outcome = runFileManager(
      "open",
      ["-R", "/Users/test/Downloads/中文 report, & final (1).zip"],
      { handoffMs: 50, start: start as never }
    );
    child.emit("spawn");
    await vi.advanceTimersByTimeAsync(50);

    await expect(outcome).resolves.toBeUndefined();
    expect(start).toHaveBeenCalledWith(
      "open",
      ["-R", "/Users/test/Downloads/中文 report, & final (1).zip"],
      { shell: false, stdio: "ignore", windowsHide: true }
    );
    expect(child.unref).toHaveBeenCalledOnce();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("invalidates a deletion that races the file-manager launch", async () => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    const directory = temporaryDownloadDirectory();
    requestMock.mockResolvedValue(new Response("race bytes", {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": "attachment; filename=race.bin",
      },
    }));
    await saveRoute(saveRequest());

    const reveal = revealRecordedAttachment(
      { messageId: "9201", attachmentUrl: attachment },
      {
        directory,
        platform: "darwin",
        run: async () => {
          renameSync(path.join(directory, "race.bin"), path.join(directory, "race-moved.bin"));
        },
      }
    );
    await expect(reveal).rejects.toMatchObject({ errorCode: "FILE_NOT_FOUND" });
  });

  it("gives callers an explicit error for expired links, unsafe redirects, and empty bodies", async () => {
    vi.stubEnv("WEIBO_COOKIE", "SUB=synthetic-download-cookie");
    requestMock.mockResolvedValue(new Response("expired", { status: 403 }));
    const expired = await metadataRoute(new NextRequest("http://localhost/api/file?url=" + encodeURIComponent(attachment)));
    expect(expired.status).toBe(502);
    expect((await expired.json()).error.code).toBe("UPSTREAM_ERROR");

    requestMock.mockResolvedValue(new Response(null, {
      status: 302, headers: { location: "https://attacker.example/file" },
    }));
    const redirect = await metadataRoute(new NextRequest("http://localhost/api/file?url=" + encodeURIComponent(attachment)));
    expect(redirect.status).toBe(502);
    expect((await redirect.json()).error.message).toContain("Redirect target");

    requestMock.mockResolvedValue(new Response("", { headers: { "content-type": "application/octet-stream" } }));
    temporaryDownloadDirectory();
    const empty = await saveRoute(saveRequest());
    expect(empty.status).toBe(502);
    expect((await empty.json()).error.code).toBe("PROTOCOL_ERROR");
  });

  it("rejects a cross-origin save before fetching or writing", async () => {
    const response = await saveRoute(saveRequest({ origin: "https://attacker.example" }));
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("INVALID_PARAMS");
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("rejects missing, wrong-port, and wrong-scheme origins before fetching", async () => {
    for (const request of [
      saveRequest({ origin: null }),
      saveRequest({ host: "127.0.0.1:43183", origin: "http://127.0.0.1:43184" }),
      saveRequest({ host: "127.0.0.1:43183", origin: "https://127.0.0.1:43183" }),
    ]) {
      const response = await saveRoute(request);
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe("INVALID_PARAMS");
    }
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("keeps the extension on shortened names and avoids system names", () => {
    expect(suggestedFilename("山间:日落.mp4 ")).toBe("山间_日落.mp4");
    expect(suggestedFilename("con.txt")).toBe("附件.txt");
    const name = safeFilename('attachment; filename="' + "山".repeat(250) + '.pdf"', "fallback");
    expect(name.endsWith(".pdf")).toBe(true);
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(180);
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

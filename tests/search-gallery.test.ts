import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/weibo/search/preview/route";
import { getDatabase, resetStoreForTests } from "@/server/store/db";
import { upsertMessages } from "@/server/store/messages";
import { toUpsert } from "@/server/im/history";
import { closeDatabases } from "@/server/store/close";
import { resolveServerImage } from "@/server/image-proxy/message-image";
import { imageProxyStatsForTests, withDownloadSlot, resetImageProxyForTests } from "@/server/image-proxy/service";
import { appendSearchPage } from "@/client/im/useConversationSearch";
import type { ConversationSearchPage } from "@/types/api";
import { chineseDate } from "@/components/ui/calendar-popover";
import { priorMonth } from "@/domain/im/search-calendar";

const origin = "http://localhost:3107";
const upstream = vi.fn<typeof fetch>();
let dir: string;
let file: string;
function account(uid: string) {
  vi.stubEnv("WEIBO_COOKIE", "synthetic-" + uid);
  vi.stubEnv("WEIBO_ACCOUNT_ID", uid);
}
function seed(uid: string, key: string, video = false) {
  upsertMessages(
    "uid:" + uid,
    key,
    [
      toUpsert({
        id: "500",
        time: 1700000000,
        sender_id: "888",
        content: "",
        ...(video
          ? { media_type: 10, fids: ["520"], annotations: { video_pic_fid: "521" } }
          : { media_type: 1, fids: ["510"] }),
      }),
    ],
    1,
  );
}
function preview(uid: string, key = "group:101", signal?: AbortSignal) {
  return POST(
    new NextRequest(origin + "/api/weibo/search/preview", {
      method: "POST",
      headers: { host: "localhost:3107", origin },
      signal,
      body: JSON.stringify({
        accountId: "uid:" + uid,
        conversationKey: key,
        messageId: "500",
        url: "https://ignored.invalid",
      }),
    }),
  );
}
const picture = (n: number) =>
  new Response(new Uint8Array([255, 216, 255, n]), { headers: { "Content-Type": "image/jpeg" } });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "preview-"));
  file = join(dir, "local.sqlite");
  vi.stubEnv("WEIBO_IM_DB", file);
  account("901");
  resetStoreForTests();
  upstream.mockReset();
  vi.stubGlobal("fetch", upstream);
});
afterEach(async () => {
  await closeDatabases();
  resetImageProxyForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it("persists previews separately from originals and binds the same mid to its account, chat and poster", async () => {
  seed("901", "group:101");
  seed("902", "group:101");
  seed("901", "dm:101", true);
  upstream.mockImplementation(async () => picture(upstream.mock.calls.length));
  const first = await preview("901");
  expect(first.status).toBe(200);
  expect(first.headers.get("cache-control")).toContain("no-store");
  expect(upstream.mock.calls[0][0]).toContain("fid=510");
  expect(new Headers(upstream.mock.calls[0][1]?.headers).get("cookie")).toBe("synthetic-901");
  expect(existsSync(file + ".previews")).toBe(true);
  await closeDatabases();
  resetImageProxyForTests();
  expect(await (await preview("901")).arrayBuffer()).toEqual(await first.arrayBuffer());
  expect(upstream).toHaveBeenCalledTimes(1);
  expect((await preview("901", "dm:101")).status).toBe(200);
  expect(upstream.mock.calls[1][0]).toContain("fid=521");
  expect((await preview("902")).status).toBe(409);
  account("902");
  expect((await preview("902")).status).toBe(200);
  expect(new Headers(upstream.mock.calls[2][1]?.headers).get("cookie")).toBe("synthetic-902");
  expect((await preview("902", "dm:101")).status).toBe(404);
  expect(upstream).toHaveBeenCalledTimes(3);
  expect(getDatabase().prepare("select * from backup_attachments").all()).toHaveLength(0);
});
it("does not deliver or cache a reply after switching account or cancellation", async () => {
  seed("901", "group:101");
  upstream.mockImplementationOnce(async () => {
    account("902");
    return picture(1);
  });
  expect((await preview("901")).status).toBe(409);
  account("901");
  const stop = new AbortController();
  upstream.mockImplementationOnce(async () => {
    stop.abort();
    return picture(2);
  });
  expect((await preview("901", "group:101", stop.signal)).ok).toBe(false);
  upstream.mockResolvedValueOnce(picture(3));
  expect((await preview("901")).status).toBe(200);
  expect(upstream).toHaveBeenCalledTimes(3);
});
it("backs off after a 429 without blocking another account", async () => {
  account("903");
  seed("903", "group:101");
  seed("901", "group:101");
  upstream.mockResolvedValueOnce(new Response(null, { status: 429 })).mockResolvedValueOnce(picture(1));
  expect((await preview("903")).status).toBe(429);
  expect((await preview("903")).status).toBe(429);
  account("901");
  expect((await preview("901")).status).toBe(200);
  expect(upstream).toHaveBeenCalledTimes(2);
});
it("deduplicates overlapping batches and rejects stale and stuck cursors", () => {
  const batch = (ids: string[], last: string | null): ConversationSearchPage => ({
    offset: 0,
    revision: "r",
    previous: null,
    olderCursor: null,
    total: 5,
    matchCount: 5,
    earliest: 1,
    next: last ? { direction: "older", messageId: last, time: 1 } : null,
    hits: ids.map((messageId) => ({ messageId, time: 1, text: "", sender: "" })),
  });
  const first = batch(["5", "4"], "4");
  const next = batch(["4", "3", "3", "2"], "2");
  expect(appendSearchPage(first, next).hits.map((hit) => hit.messageId)).toEqual(["5", "4", "3", "2"]);
  expect(() => appendSearchPage(first, { ...next, revision: "changed" })).toThrow();
  expect(() => appendSearchPage(first, { ...next, next: first.next })).toThrow();
  expect(() => appendSearchPage(first, batch([], null))).toThrow();
});
it("uses Chinese calendar order and pads each field across leap years", () => {
  expect(chineseDate(priorMonth(new Date(2024, 2, 31)))).toBe("2024年02月29日");
  expect(chineseDate(priorMonth(new Date(2026, 0, 1)))).toBe("2025年12月01日");
});

it("aborts a slow upstream download and frees its slot when the gallery closes", async () => {
  seed("901", "group:101");
  const stop = new AbortController();
  const started = Promise.withResolvers<AbortSignal>();
  upstream.mockImplementationOnce((_url, init) => new Promise((_, reject) => {
    const signal = init!.signal!;
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    started.resolve(signal);
  }));
  const pending = preview("901", "group:101", stop.signal);
  const signal = await started.promise;
  stop.abort();
  expect(signal.aborted).toBe(true);
  expect((await pending).ok).toBe(false);
  expect(imageProxyStatsForTests().activeDownloads).toBe(0);
});

it("keeps a queued foreground PID lookup independent of a cancelled gallery lookup", async () => {
  vi.stubEnv("WEIBO_IM_IMAGE_MAX_CONCURRENCY", "1");
  const held = Promise.withResolvers<void>();
  const blocker = withDownloadSlot(() => held.promise);
  const stop = new AbortController();
  const source = { kind: "pid" as const, pid: "abc123" };
  upstream.mockResolvedValueOnce(Response.json({ abc123: "https://wx1.sinaimg.cn/large/resource.jpg" }));
  const background = resolveServerImage(source, "uid:901", {
    signal: stop.signal,
    beforeFetch: () => stop.signal.throwIfAborted(),
  });
  const foreground = resolveServerImage(source, "uid:901");
  stop.abort();
  held.resolve();
  await blocker;
  await expect(background).rejects.toMatchObject({ name: "AbortError" });
  await expect(foreground).resolves.toMatchObject({ url: "https://wx1.sinaimg.cn/large/resource.jpg" });
  expect(upstream).toHaveBeenCalledTimes(1);
});

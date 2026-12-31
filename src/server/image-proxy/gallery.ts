import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { rasterContentType } from "@/domain/im/image-format";
import { parseMessageContent } from "@/domain/im/message-content";
import { visibleMessage } from "@/server/im/history";
import { storedMessage } from "@/server/store/messages";
import { resolveDatabasePath } from "@/server/store/database-path";
import { WeiboApiError } from "@/server/weibo/errors";
import { sessionForAccount } from "@/server/weibo/mutation";
import { proxyMessageImage } from "./message-image";

const budget = 128 * 1024 * 1024;
const blockedUntil = new Map<string, number>();

// A disposable, bounded disk tier for the image proxy. Backup attachment writes would
// invalidate the search being scrolled and could replace an imported original.
function cache(key: string, bytes?: Uint8Array): Uint8Array | undefined {
  const file = resolveDatabasePath();
  if (file === ":memory:" || (bytes && bytes.length > budget / 16)) return;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file + ".previews");
    db.exec("create table if not exists previews(id text primary key, data blob not null)");
    if (!bytes) return db.prepare("select data from previews where id=?").get(key)?.data as Uint8Array | undefined;
    db.exec("begin immediate");
    db.prepare("insert or replace into previews values(?,?)").run(key, bytes);
    db.prepare(
      `delete from previews where rowid in (
      select rowid from (select rowid,sum(length(data)) over(order by rowid desc) as size from previews)
      where size>?
    )`,
    ).run(budget);
    db.exec("commit");
  } catch {
    // Read-only / full disk should not prevent showing a freshly fetched preview.
  } finally {
    db?.close();
  }
}

function sourceFor(account: string, key: string, id: string) {
  const row = storedMessage(account, key, id);
  const message = row && !row.summaryOnly && visibleMessage(row);
  if (!message || (message.isRecalled && !message.hasRecallArchive)) return;
  const media = parseMessageContent(message).find((s) => s.kind === "video" || s.kind === "image");
  if (media?.kind === "video") return media.posterUrl ? { kind: "url" as const, url: media.posterUrl } : undefined;
  if (media?.kind === "image") {
    const source = media.source;
    return source.kind === "url" ? { kind: "url" as const, url: source.previewUrl ?? source.url } : source;
  }
}

function rateLimited() {
  return new WeiboApiError("请稍后再试", 429, "RATE_LIMITED");
}

export async function galleryPreview(account: string, key: string, id: string, signal: AbortSignal) {
  function guard() {
    signal.throwIfAborted();
    sessionForAccount(account);
  }
  guard();
  const source = sourceFor(account, key, id);
  if (!source) throw new WeiboApiError("暂无预览", 404, "NO_PREVIEW");
  const identity = createHash("sha256")
    .update(JSON.stringify([account, key, id, source]))
    .digest("hex");
  let bytes = cache(identity);
  if (!bytes) {
    const beforeFetch = () => {
      guard();
      if ((blockedUntil.get(account) ?? 0) > Date.now()) throw rateLimited();
    };
    beforeFetch();
    try {
      const image = await proxyMessageImage(source, account, { beforeFetch, signal });
      bytes = new Uint8Array(await image.arrayBuffer());
    } catch (error) {
      if (
        error instanceof WeiboApiError &&
        /429|403|1002[234]|RATE_LIMITED/.test(error.errorCode + " " + error.message)
      ) {
        if (error.errorCode !== "RATE_LIMITED") blockedUntil.set(account, Date.now() + 30000);
        throw rateLimited();
      }
      throw error;
    }
    guard();
    if (JSON.stringify(sourceFor(account, key, id)) !== JSON.stringify(source))
      throw new WeiboApiError("消息已变化", 409, "HISTORY_CHANGED");
    if (rasterContentType(bytes)) cache(identity, bytes);
  }
  guard();
  const type = rasterContentType(bytes);
  if (!type) throw new WeiboApiError("预览不可用", 422, "INVALID_PREVIEW");
  return new Response(new Uint8Array(bytes), {
    headers: { "Content-Type": type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}

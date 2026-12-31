import { setImmediate } from "node:timers/promises";
import { getDatabase, runInTransaction } from "@/server/store/db";
import { SELECT_COLUMNS, toStoredRow, type RawSearchRecord } from "@/server/store/messages";
import { mediaSegments, storedMedia } from "@/server/backup/media";
import { readRecord, columns } from "@/server/backup/snapshot";
import { getMessageSenderId, getMessageSenderName, getMessageTimestamp } from "@/domain/im/message";
import { parseMessageContent } from "@/domain/im/message-content";
import { foldCase, getMessageSearchText } from "@/domain/im/search";
import { visibleMessage } from "./history";
import type { ServerSession } from "@/server/weibo/session";
import type { ConversationSearchCursor, SearchFilter } from "@/types/api";
import { messageOrdFromId } from "@/server/store/ord";
import { searchFileDatabase } from "@/server/store/search-worker";
import { SEARCH_RESULT_LIMIT } from "@/domain/im/search";

function attachmentReader(account: string, key: string) {
  const db = getDatabase();
  const where = "where account_id=? and conversation_key=? and message_id=?";
  const backup = db.prepare("select 1 from backup_attachments " + where);
  const download = db.prepare(`select filename,byte_length from downloaded_files join backup_download_owners
    using(message_id,attachment_url) where account_id=? and message_id=? and attachment_url=?`);
  return (id: string, message: NonNullable<ReturnType<typeof visibleMessage>>) => {
    if (message.summaryOnly || (message.isRecalled && !message.hasRecallArchive)) return;
    const segment = parseMessageContent(message).find(
      (s) => s.kind === "file" || s.kind === "image" || s.kind === "video",
    );
    if (!segment) return;
    const args = [account, key, id];
    let file;
    if (backup.get(...args)) {
      const row = db.prepare("select " + columns + " from messages " + where).get(...args);
      const record = row && readRecord(row);
      if (record) {
        const slot = mediaSegments(record).findIndex(
          (s) =>
            s.kind === segment.kind && (segment.kind !== "file" || (s.kind === "file" && s.url === segment.url)),
        );
        file = storedMedia(db, account, key, record).get(slot);
      }
    }
    if (segment.kind !== "file")
      return {
        kind: segment.kind,
        preview:
          file?.digest && (segment.kind === "image" || file.quality === "thumbnail")
            ? "/api/backup?" + new URLSearchParams({ account, resource: String(file.digest) })
            : undefined,
      };
    // Only the registered name and size are needed. Do not open paths or probe the network.
    const local = download.get(account, id, segment.url);
    const label = segment.label.trim();
    const name = local?.filename || file?.name || (/^[^/\\\r\n]+\.[a-z0-9]{1,12}$/i.test(label) ? label : null);
    const bytes =
      local?.byte_length ??
      (file?.digest
        ? db
            .prepare("select length(bytes) n from backup_blobs where account_id=? and digest=?")
            .get(account, file.digest)?.n
        : null);
    return {
      kind: segment.kind,
      filename: name ? String(name) : undefined,
      bytes: bytes == null ? undefined : Number(bytes),
    };
  };
}

/** Read, project and insert each chunk under the same SQLite snapshot.
 * A concurrent replacement either invalidates our row or forces a retry. */
export async function fillSearchIndex(session: ServerSession, key: string, signal: AbortSignal) {
  const db = getDatabase();
  const { accountId: account, ownUserId } = session;
  const missing = db.prepare(`select ${SELECT_COLUMNS} from messages
    where account_id=? and conversation_key=? and message_id>?
    and not exists (select 1 from search_index s where s.account_id=messages.account_id
      and s.conversation_key=messages.conversation_key and s.message_id=messages.message_id)
    order by message_id limit 128`);
  missing.setReadBigInts(true);
  const insert = db.prepare("insert into search_index values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const attachment = attachmentReader(account, key);
  let after = "";
  for (;;) {
    signal.throwIfAborted();
    const count = runInTransaction(() => {
      const rows = missing.all(account, key, after) as unknown as RawSearchRecord[];
      for (const raw of rows) {
        const row = toStoredRow(raw);
        after = row.messageId;
        const m = visibleMessage(row, ownUserId);
        const media = m && attachment(after, m);
        const text = m ? getMessageSearchText(m) : "";
        const uid = m && (m.isSelf ? ownUserId : getMessageSenderId(m));
        const visibility = !m ? 0 : m.summaryOnly && !m.isRecalled && m.type !== 344 ? 1 : 2;
        insert.run(
          account,
          key,
          after,
          row.ord,
          m ? getMessageTimestamp(m) : row.time,
          visibility,
          uid,
          m && (m.isSelf ? "我" : getMessageSenderName(m) || uid || "群成员"),
          text,
          foldCase(text),
          media?.kind ?? null,
          media?.filename ?? null,
          media?.filename ? foldCase(media.filename) : null,
          media?.bytes ?? null,
          media?.preview ?? null,
        );
      }
      return rows.length;
    });
    if (count < 128) return;
    await setImmediate();
  }
}

type HitRow = {
  message_id: string | null;
  sent: bigint;
  body: string;
  sender: string;
  bytes: bigint | null;
  kind: "image" | "video" | "file" | null;
  filename: string | null;
  preview: string | null;
  total: bigint;
  earliest: bigint;
  matches: bigint;
  skipped: bigint;
  unknown_files: bigint;
};

export async function readIndex(
  account: string,
  key: string,
  query: string,
  cursor: ConversationSearchCursor | null,
  hideSummaries: boolean,
  filter?: SearchFilter,
) {
  const db = getDatabase();
  const scope = "account_id=? and conversation_key=? and visibility>=?";
  const args = [account, key, hideSummaries ? 2 : 1];
  const conditions = [scope];
  const params = [...args];
  if (filter?.kind === "file") conditions.push("kind='file'");
  if (filter?.kind === "media") conditions.push("kind in ('image','video')");
  if (filter?.kind === "sender") {
    conditions.push("sender_uid=?");
    params.push(filter.uid || "");
  }
  if (filter?.kind === "date") {
    conditions.push("sent>=? and sent<?");
    params.push(filter.start ?? 0, filter.end ?? 0);
  }
  if (filter?.kind !== "media" && (query || !filter)) {
    conditions.push(query ? `instr(${filter?.kind === "file" ? "folded_name" : "folded"},?)>0` : "0");
    if (query) params.push(foldCase(query));
  }
  const backwards = cursor?.direction === "newer";
  const order = backwards ? "asc" : "desc";
  const seek = cursor
    ? `where (sent,message_ord,message_id) ${backwards ? ">" : "<"} (?,cast(? as integer),?)`
    : "";
  const bounds = cursor ? [cursor.time, String(messageOrdFromId(cursor.messageId)), cursor.messageId] : [];
  const sql = `with hits as not materialized (select * from search_index where ${conditions.join(" and ")}),
    stats as (select count(*) total, min(sent) earliest,
      sum(kind='file' and filename is null) unknown_files,
      (select count(*) from hits) matches, (select count(*) from hits ${seek}) skipped
      from search_index where ${scope}),
    page as (select * from hits ${seek} order by sent ${order}, message_ord ${order}, message_id ${order} limit ${SEARCH_RESULT_LIMIT})
    select * from stats left join page on true order by sent desc,message_ord desc,message_id desc`;
  const bindings = [...params, ...bounds, ...args, ...bounds];
  const task = searchFileDatabase({ sql, bindings });
  const sync = () => {
    const s = db.prepare(sql);
    s.setReadBigInts(true);
    return s.all(...bindings);
  };
  const rows = (await (task ?? sync())) as unknown as HitRow[];
  const stats = rows[0];
  const hits = rows.flatMap((r) =>
    r.message_id
      ? [
          {
            messageId: r.message_id,
            time: Number(r.sent),
            sender: r.sender,
            text: r.body,
            filename: r.filename ?? undefined,
            bytes: r.bytes == null ? undefined : Number(r.bytes),
            media: r.kind === "file" ? undefined : (r.kind ?? undefined),
            preview: r.preview ?? undefined,
          },
        ]
      : [],
  );
  const offset = backwards ? Number(stats.skipped) - hits.length : Number(stats.matches) - Number(stats.skipped);
  const people =
    filter?.kind === "sender"
      ? db.prepare(`select sender_uid uid,sender name,max(message_ord) as latest
    from search_index where ${scope} and sender_uid is not null group by sender_uid order by latest desc`)
      : null;
  people?.setReadBigInts(true);
  const day =
    filter?.days && db.prepare(`select 1 from search_index where ${scope} and sent>=? and sent<? limit 1`);
  return {
    total: Number(stats.total),
    earliest: Number(stats.earliest),
    matchCount: Number(stats.matches),
    hits,
    offset,
    unknownFiles: Number(stats.unknown_files),
    people: people?.all(...args).map((r) => ({ uid: String(r.uid), name: String(r.name) })),
    days: filter?.days?.slice(1).flatMap((end, i) => (day?.get(...args, filter.days![i], end) ? [i + 1] : [])),
  };
}

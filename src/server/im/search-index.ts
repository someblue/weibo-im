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
    using(message_id,attachment_url) join search_download_scope using(account_id,message_id,attachment_url)
    where account_id=? and conversation_key=? and message_id=? and attachment_url=?`);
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
    const local = download.get(account, key, id, segment.url);
    const label = segment.label.trim();
    const original = (/^[^/\\\r\n]+\.[a-z0-9]{1,12}$/i.test(label) ? label : null) || file?.name;
    const name = local?.filename || file?.name || original;
    const bytes =
      local?.byte_length ??
      (file?.digest
        ? db
            .prepare("select length(bytes) n from backup_blobs where account_id=? and digest=?")
            .get(account, file.digest)?.n
        : null);
    return {
      kind: segment.kind,
      original: original && original !== name ? String(original) : undefined,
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
  const progress = db.prepare("select through_id from search_build where account_id=? and conversation_key=?");
  const advance = db.prepare(`insert into search_build values(?,?,?)
    on conflict(account_id,conversation_key) do update set through_id=excluded.through_id`);
  const scan = db.prepare(`select ${SELECT_COLUMNS} from messages where account_id=? and conversation_key=?
    and message_id>? order by message_id limit 128`);
  scan.setReadBigInts(true);
  const dirty = db.prepare(
    `select message_id from search_pending where account_id=? and conversation_key=? order by message_id limit 128`,
  );
  const lookup = db.prepare(
    `select ${SELECT_COLUMNS} from messages where account_id=? and conversation_key=? and message_id=?`,
  );
  lookup.setReadBigInts(true);
  const clear = db.prepare(
    "delete from search_pending where account_id=? and conversation_key=? and message_id=?",
  );
  const insert = db.prepare("insert or ignore into search_index values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const attachment = attachmentReader(account, key);
  for (;;) {
    signal.throwIfAborted();
    const more = runInTransaction(() => {
      const through = progress.get(account, key)?.through_id;
      const rows: RawSearchRecord[] = [];
      if (through !== null) {
        rows.push(...(scan.all(account, key, String(through ?? "")) as unknown as RawSearchRecord[]));
        advance.run(account, key, rows.length < 128 ? null : rows[127].message_id);
      } else {
        for (const { message_id: id } of dirty.all(account, key)) {
          const record = lookup.get(account, key, id);
          if (record) rows.push(record as unknown as RawSearchRecord);
          clear.run(account, key, id);
        }
      }
      for (const raw of rows) {
        const row = toStoredRow(raw);
        const after = row.messageId;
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
          media?.original ?? null,
          media?.original ? foldCase(media.original) : null,
        );
      }
      return through !== null || rows.length === 128 || !!dirty.get(account, key);
    });
    if (!more) return;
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
  original_name: string | null;
  folded_original: string | null;
  preview: string | null;
  total: bigint;
  earliest: bigint;
  matches: bigint;
  skipped: bigint;
  unknown_files: bigint;
};

const totals = new WeakMap<
  ReturnType<typeof getDatabase>,
  { scope: string; total: number; earliest: number; unknown: number }
>();
export async function readIndex(
  account: string,
  key: string,
  query: string,
  cursor: ConversationSearchCursor | null,
  hideSummaries: boolean,
  revision: string,
  signal: AbortSignal,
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
    conditions.push(
      !query
        ? "0"
        : filter?.kind === "file"
          ? "(instr(folded_name,?)>0 or instr(folded_original,?)>0)"
          : "instr(folded,?)>0",
    );
    if (query && filter?.kind === "file") params.push(foldCase(query));
    if (query) params.push(foldCase(query));
  }
  const backwards = cursor?.direction === "newer";
  const order = backwards ? "asc" : "desc";
  const seek = cursor
    ? `where (sent,message_ord,message_id) ${backwards ? ">" : "<"} (?,cast(? as integer),?)`
    : "";
  const bounds = cursor ? [cursor.time, String(messageOrdFromId(cursor.messageId)), cursor.messageId] : [];
  const identity = JSON.stringify([account, key, revision]);
  const cached = totals.get(db);
  const reuse = cached?.scope === identity;
  const statsSql = reuse
    ? "select ? total, ? earliest, ? unknown_files"
    : `select count(*) total,min(sent) earliest,sum(kind='file' and filename is null) unknown_files from search_index where ${scope}`;
  const sql = `with hits as not materialized (select * from search_index where ${conditions.join(" and ")}),
    stats as (${statsSql}),
    counts as (select (select count(*) from hits) matches, ${cursor ? "(select count(*) from hits " + seek + ")" : "0"} skipped),
    page as (select * from hits ${seek} order by sent ${order}, message_ord ${order}, message_id ${order} limit ${SEARCH_RESULT_LIMIT})
    select * from stats cross join counts left join page on true order by sent desc,message_ord desc,message_id desc`;
  const bindings = [
    ...params,
    ...(reuse ? [cached.total, cached.earliest, cached.unknown] : args),
    ...bounds,
    ...bounds,
  ];
  async function queryRows<T>(sql: string, bindings: (string | number)[]) {
    signal.throwIfAborted();
    const cancelled = new Int32Array(new SharedArrayBuffer(4));
    const task = searchFileDatabase({ sql, bindings, cancelled });
    if (!task) {
      const s = db.prepare(sql);
      s.setReadBigInts(true);
      return s.all(...bindings) as unknown as T[];
    }
    const aborted = new AbortController();
    try {
      return (await Promise.race([
        task,
        new Promise<never>((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              Atomics.store(cancelled, 0, 1);
              reject(signal.reason);
            },
            { once: true, signal: aborted.signal },
          );
        }),
      ])) as unknown as T[];
    } finally {
      aborted.abort();
    }
  }
  const rows = await queryRows<HitRow>(sql, bindings);
  const stats = rows[0];
  totals.set(db, {
    scope: identity,
    total: Number(stats.total),
    earliest: Number(stats.earliest),
    unknown: Number(stats.unknown_files),
  });
  const hits = rows.flatMap((r) =>
    r.message_id
      ? [
          {
            messageId: r.message_id,
            time: Number(r.sent),
            sender: r.sender,
            text: r.body,
            filename:
              r.original_name && query && r.folded_original?.includes(foldCase(query))
                ? r.original_name
                : (r.filename ?? undefined),
            alternate: r.original_name
              ? query && r.folded_original?.includes(foldCase(query))
                ? "另存为 " + r.filename
                : "原名 " + r.original_name
              : undefined,
            bytes: r.bytes == null ? undefined : Number(r.bytes),
            media: r.kind === "file" ? undefined : (r.kind ?? undefined),
            preview: r.preview ?? undefined,
          },
        ]
      : [],
  );
  const offset = !cursor
    ? 0
    : backwards
      ? Number(stats.skipped) - hits.length
      : Number(stats.matches) - Number(stats.skipped);
  const people =
    filter?.kind === "sender"
      ? await queryRows<{ uid: string; name: string }>(
          `select sender_uid uid,sender name,max(message_ord) as latest
    from search_index where ${scope} and sender_uid is not null group by sender_uid order by latest desc`,
          args,
        )
      : undefined;
  const day =
    filter?.days && db.prepare(`select 1 from search_index where ${scope} and sent>=? and sent<? limit 1`);
  return {
    total: Number(stats.total),
    earliest: Number(stats.earliest),
    matchCount: Number(stats.matches),
    hits,
    offset,
    unknownFiles: Number(stats.unknown_files),
    people: people?.map((r) => ({ uid: String(r.uid), name: String(r.name) })),
    days: filter?.days?.slice(1).flatMap((end, i) => (day?.get(...args, filter.days![i], end) ? [i + 1] : [])),
  };
}

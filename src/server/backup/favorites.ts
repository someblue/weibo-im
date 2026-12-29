import type { DatabaseSync } from "node:sqlite";
import type { FavoriteRecord, Manifest } from "./protocol";
import { getDatabase, runInTransaction } from "@/server/store/db";
import { columns, readRecord, recordQuote } from "./snapshot";
import { mediaSegments, storedMedia } from "./media";
import { getDownloadedFile } from "@/server/store/downloads";
import { classifyMessage } from "@/domain/im/message-kind";
import { splitGroupReply } from "@/domain/im/message-quote";

export function favoriteRecords(db: DatabaseSync, account: string, activeOnly = false): FavoriteRecord[] {
  const rows = db
    .prepare(
      `select conversation_key as key,message_id as id,changed,active,sender,sent,unavailable,hide_quote as hideQuote
    from favorites where account_id=? ${activeOnly ? "and active=1" : ""} order by changed desc, key,id`,
    )
    .all(account);
  return rows.map((row) => ({ ...row, hideQuote: !!row.hideQuote, active: !!row.active }) as FavoriteRecord);
}

const lookup = "where account_id=? and conversation_key=? and message_id=?";
const save = `insert into favorites(account_id,conversation_key,message_id,changed,active,sender,sent,unavailable)
  values(?,?,?,?,?,?,?,?) on conflict(account_id,conversation_key,message_id) do update set
  changed=excluded.changed,active=excluded.active,unavailable=coalesce(favorites.unavailable,excluded.unavailable)`;

// Called inside the same transaction as message merge. A cancellation survives even if the
// message was omitted. A live favorite must refer to an accepted record in this very package.
export function mergeFavorites(db: DatabaseSync, stage: DatabaseSync, manifest: Manifest, write: boolean) {
  const find = db.prepare("select changed,active from favorites " + lookup);
  const conflict = stage.prepare("select 1 from conflicts where thread=? and id=?");
  const message = stage.prepare("select 1 from records where thread=? and id=?");
  const put = db.prepare(save);
  const suppress = db.prepare(
    "update favorites set unavailable=coalesce(unavailable,?), hide_quote=max(hide_quote,?) " + lookup,
  );
  const limit = Math.min(Date.now(), Date.parse(manifest.exportedAt)) + 1000;
  let skipped = 0;
  for (const item of manifest.favorites ?? []) {
    const { key, id, changed, active, sender, sent, unavailable } = item;
    const args = [manifest.account, key, id];
    if (
      changed <= 0 ||
      changed > limit ||
      conflict.get(key, id) ||
      (active && !unavailable && !message.get(key, id))
    ) {
      skipped++;
      continue;
    }
    // Loss of a source is independent of the order in which stars were toggled.
    if (write && (unavailable || item.hideQuote)) suppress.run(unavailable, Number(item.hideQuote), ...args);
    const old = find.get(...args);
    if (old && (Number(old.changed) > changed || (old.changed === changed && (active || !old.active))))
      continue;
    if (write) {
      put.run(...args, changed, Number(active), sender, sent, unavailable);
      if (!old && item.hideQuote) suppress.run(unavailable, 1, ...args);
    }
  }
  return skipped;
}

export function setFavorite(account: string, key: string, id: string, active: boolean) {
  return runInTransaction(() => {
    const db = getDatabase();
    const args = [account, key, id];
    const old = db.prepare("select * from favorites " + lookup).get(...args);
    if (!!old?.active === active) return;
    const changed = Math.max(Date.now(), Number(old?.changed ?? 0) + 1);
    if (old) {
      db.prepare("update favorites set changed=?,active=? " + lookup).run(changed, Number(active), ...args);
      return;
    }
    const row = db.prepare("select " + columns + " from messages " + lookup).get(...args);
    const record = row && readRecord(row);
    if (!record || record.recalled) throw new Error("原消息不可用");
    const m = record.message;
    const sender =
      m.sender_screen_name ||
      m.from_user?.name ||
      m.sender?.name ||
      m.from_user?.screen_name ||
      m.sender?.screen_name ||
      m.from_uid ||
      m.sender_id ||
      m.sender?.id ||
      m.from_user?.id ||
      "未知发送者";
    db.prepare(save).run(...args, changed, 1, sender.slice(0, 4096), record.time, null);
  });
}

export function favoriteList(account: string) {
  const db = getDatabase();
  const find = db.prepare("select " + columns + " from messages " + lookup);
  const status = db.prepare("select unavailable from favorites " + lookup);
  const names = db.prepare(`select coalesce(
    (select case when json_valid(raw_json) then coalesce(json_extract(raw_json,'$.user.name'),json_extract(raw_json,'$.user.screen_name')) end
      from contacts where account_id=? and conversation_key=?),
    (select name from backup_conversations where account_id=? and conversation_key=?)) as name`);
  return favoriteRecords(db, account, true).map((item) => {
    const { key, id } = item;
    const name = String(names.get(account, key, account, key)?.name || key);
    const row = find.get(account, key, id);
    const base = { ...item, name };
    // Never project the recall archive into the favorites response, including search fields.
    if (item.unavailable || row?.is_recalled) return { ...base, unavailable: item.unavailable || "recalled" };
    const record = row && readRecord(row);
    if (!record) return base;
    const body = record.message;
    const raw = record.text || body.text || body.content || "";
    const reply = splitGroupReply(raw);
    const quote = recordQuote(record) || record.outgoingQuote || body.source_msg?.id || body.source_msg?.mid;
    const source = quote && find.get(account, key, quote);
    const hidden =
      item.hideQuote ||
      (body.source_msg && classifyMessage(body.source_msg) === "recalled") ||
      (quote && (status.get(account, key, quote)?.unavailable || (source && source.is_recalled)));
    const summary = hidden
      ? ""
      : reply?.quote.text ||
        body.source_msg?.text ||
        body.source_msg?.content ||
        (source && readRecord(source)?.text) ||
        "";
    const media = mediaSegments(record);
    const slot = media.findIndex((m) => m.kind !== "link-card");
    const first = media[slot];
    const file = first && storedMedia(db, account, key, record).get(slot);
    const local = first?.kind === "file" && getDownloadedFile(id, first.url, db, account);
    const size = local
      ? local.byteLength
      : file?.digest &&
        db
          .prepare("select length(bytes) n from backup_blobs where account_id=? and digest=?")
          .get(account, file.digest)?.n;
    return {
      ...base,
      kind:
        reply || quote || body.source_msg
          ? "引用"
          : first?.kind === "image"
            ? "图片"
            : first?.kind === "video"
              ? "视频"
              : first?.kind === "file"
                ? "文件"
                : "文本",
      text: reply?.reply ?? raw,
      summary,
      filename: local
        ? local.filename
        : String(file?.name || (first?.kind === "file" ? (reply?.reply ?? first.label) : "")),
      size: size == null ? undefined : Number(size),
      preview:
        file?.digest && (first.kind === "image" || file.quality === "thumbnail")
          ? "/api/backup?" + new URLSearchParams({ account, resource: String(file.digest) })
          : undefined,
    };
  });
}
export type Favorite = ReturnType<typeof favoriteList>[number];

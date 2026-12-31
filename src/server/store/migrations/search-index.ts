import type { DatabaseSync } from "node:sqlite";

/** v22. No eager scan on startup. A missing projection is always rebuilt
 * from the current message before the next search of that conversation. */
export function migrateSearchIndex(db: DatabaseSync) {
  db.exec(`
    create table if not exists search_index (
      account_id text not null, conversation_key text not null, message_id text not null,
      message_ord integer not null, sent integer not null, visibility integer not null,
      sender_uid text, sender text, body text, folded text, kind text,
      filename text, folded_name text, bytes integer, preview text,
      primary key(account_id,conversation_key,message_id)
    ) without rowid;
    create index if not exists search_date on search_index(account_id,conversation_key,sent,message_ord,message_id);
    create index if not exists search_sender on search_index(account_id,conversation_key,sender_uid,sent,message_ord);
    create index if not exists search_kind on search_index(account_id,conversation_key,kind,sent,message_ord);
    create index if not exists search_attachment on search_index(message_id) where kind='file';
  `);
  const columns = new Set(
    db
      .prepare("pragma table_info(messages)")
      .all()
      .map((row) => row.name),
  );
  if (!columns.has("message_id") || !columns.has("raw_json")) return;
  const changed = [
    "account_id",
    "conversation_key",
    "message_id",
    "message_ord",
    "time",
    "raw_json",
    "original_json",
    "is_recalled",
    "summary_only",
    "preserved_image",
    "preserved_text",
  ]
    .filter((name) => columns.has(name))
    .map((name) => `old.${name} is not new.${name}`)
    .join(" or ");
  for (const table of [
    "messages",
    "backup_attachments",
    "backup_media_identity",
    "downloaded_files",
    "backup_download_owners",
  ]) {
    if (!db.prepare("select 1 from sqlite_master where type='table' and name=?").get(table)) continue;
    for (const op of ["insert", "update", "delete"]) {
      const clear = (ref: string) => {
        const where = table.includes("download")
          ? `message_id=${ref}.message_id and kind='file' and account_id=${
              table === "backup_download_owners"
                ? ref + ".account_id"
                : `(select account_id from backup_download_owners where message_id=${ref}.message_id and attachment_url=${ref}.attachment_url)`
            }`
          : `account_id=${ref}.account_id and conversation_key=${ref}.conversation_key and message_id=${ref}.message_id`;
        const touch =
          table === "messages"
            ? ""
            : `
          insert into search_revisions select account_id,conversation_key,hex(randomblob(16))
            from search_index where ${where} and account_id not glob 'cookie:*'
            on conflict(account_id,conversation_key) do update set revision=excluded.revision;`;
        return `${touch} delete from search_index where ${where};`;
      };
      db.exec(`create trigger if not exists search_index_${table}_${op} after ${op} on ${table}
        ${table === "messages" && op === "update" ? "when " + changed : ""}
        begin ${op === "insert" ? "" : clear("old")} ${op === "delete" ? "" : clear("new")} end;`);
    }
  }
}

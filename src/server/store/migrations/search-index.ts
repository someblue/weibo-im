import type { DatabaseSync } from "node:sqlite";

/** v22. No message parsing on startup. A missing projection is always rebuilt
 * from the current message before the next search of that conversation. */
export function migrateSearchIndex(db: DatabaseSync) {
  db.exec(`
    create table if not exists search_build (
      account_id text not null, conversation_key text not null, through_id text,
      primary key(account_id,conversation_key)
    ) without rowid;
    create table if not exists search_pending (
      account_id text not null, conversation_key text not null, message_id text not null,
      primary key(account_id,conversation_key,message_id)
    ) without rowid;
    create table if not exists search_index (
      account_id text not null, conversation_key text not null, message_id text not null,
      message_ord integer not null, sent integer not null, visibility integer not null,
      sender_uid text, sender text, body text, folded text, kind text,
      filename text, folded_name text, bytes integer, preview text, original_name text, folded_original text,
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
  // Only insert a pending key for scopes that already started building.
  // Rows changed behind the backfill cursor must also be revisited.
  db.exec(`
    create trigger if not exists search_index_dirty after delete on search_index begin
      insert into search_pending values(old.account_id,old.conversation_key,old.message_id)
        on conflict do nothing;
    end;
    create index if not exists search_file_owners on messages(account_id,message_id,conversation_key);
  `);
  // Preserve the unique conversation at registration. Never reassign a
  // saved name just because a second conversation outlived the first.
  if (db.prepare("select 1 from sqlite_master where name='backup_download_owners'").get()) {
    const bind = `insert or ignore into search_download_scope
      select o.account_id,o.message_id,o.attachment_url,min(m.conversation_key)
      from backup_download_owners o join messages m using(account_id,message_id)`;
    const unique = "group by o.account_id,o.message_id,o.attachment_url having count(*)=1";
    const remove = `delete from search_download_scope where account_id=old.account_id
      and message_id=old.message_id and attachment_url=old.attachment_url;`;
    const add = `${bind} where o.account_id=new.account_id and o.message_id=new.message_id
      and o.attachment_url=new.attachment_url ${unique};`;
    db.exec(`
      create table if not exists search_download_scope(
        account_id text not null, message_id text not null, attachment_url text not null, conversation_key text not null,
        primary key(account_id,message_id,attachment_url)
      ) without rowid;
      ${bind} ${unique};
      create trigger if not exists search_index_owner_insert after insert on backup_download_owners begin ${add} end;
      create trigger if not exists search_index_owner_update after update on backup_download_owners begin ${remove} ${add} end;
      create trigger if not exists search_index_owner_delete after delete on backup_download_owners begin ${remove} end;
    `);
  }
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
    "quote_source_id",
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
        const pending =
          table !== "messages" || ref !== "new"
            ? ""
            : `
          insert into search_pending select new.account_id,new.conversation_key,new.message_id
            where exists (select 1 from search_build where account_id=new.account_id and conversation_key=new.conversation_key
              and (through_id is null or through_id>=new.message_id)) on conflict do nothing;`;
        return `${touch} delete from search_index where ${where}; ${pending}`;
      };
      db.exec(`create trigger if not exists search_index_${table}_${op} after ${op} on ${table}
        ${table === "messages" && op === "update" ? "when " + changed : ""}
        begin ${op === "insert" ? "" : clear("old")} ${op === "delete" ? "" : clear("new")} end;`);
    }
  }
}

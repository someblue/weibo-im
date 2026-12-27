import type { DatabaseSync } from "node:sqlite";

/** The writer may be a different connection, including an older client.
 * Store one opaque marker per changed scope in the message transaction.
 * Upgrading requires no scan or rewrite of existing messages. */
export function migrateSearchRevisions(db: DatabaseSync) {
  db.exec(`create table if not exists search_revisions (
    account_id text not null, conversation_key text not null, revision text not null,
    primary key(account_id, conversation_key)
  ) without rowid`);
  // Early sync_state-only installations lack some message columns.
  const columns = new Set(db.prepare("pragma table_info(messages)").all().map(row => row.name));
  if (!columns.has("account_id") || !columns.has("conversation_key")) return;
  const moved = "old.account_id is not new.account_id or old.conversation_key is not new.conversation_key";
  const changes = ["raw_json", "original_json", "summary_only", "is_recalled", "preserved_text",
    "preserved_image", "quote_source_id", "time", "message_ord", "message_id"]
    .filter(name => columns.has(name)).map(name => `old.${name} is not new.${name}`);
  // Do not retain obsolete credential namespaces after account adoption.
  const touch = (row: "old" | "new", condition = "1") => `
    insert into search_revisions
    select ${row}.account_id, ${row}.conversation_key, hex(randomblob(16))
    where ${row}.account_id not glob 'cookie:*' and (${condition})
    on conflict(account_id,conversation_key) do update set revision=excluded.revision;`;
  db.exec(`
    create trigger if not exists search_revision_insert after insert on messages begin ${touch("new")} end;
    create trigger if not exists search_revision_delete after delete on messages begin ${touch("old")} end;
    create trigger if not exists search_revision_update after update on messages
      when ${[moved, ...changes].join(" or ")}
      begin ${touch("new")} ${touch("old", moved)} end;
  `);
}

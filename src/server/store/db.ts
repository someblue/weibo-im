import { assertView, binding, registry } from "@/server/accounts/registry";
import { migrateSearchIndex } from "./migrations/search-index";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { storeGlobals } from "./globals";
import { reclassifyStoredRecalls } from "./migrations/reclassify-recalls";
import { migrateSearchRevisions } from "./migrations/search-revisions";
import { migrateQuoteSources } from "./migrations/quote-sources";
import { migrateOutgoingQuotes } from "./outgoing-quotes";

const MEMORY_DATABASE = ":memory:";

const CREATE_DOWNLOADED_FILES_TABLE = `
  create table if not exists downloaded_files (
    message_id       text not null,
    attachment_url   text not null,
    local_path       text not null,
    filename         text not null,
    byte_length      integer not null,
    content_type     text not null,
    saved_at         integer not null,
    primary key (message_id, attachment_url)
  );
`;

/**
 * A migration step: DDL that SQL can express, or a function for a repair that it cannot
 * (ADR-0004 §III). Both run inside the same per-version transaction.
 */
type Migration = string | ((database: DatabaseSync) => void);

/**
 * Ordered schema migrations (ADR-0003 §storage). Append only: the index of a step is its
 * version, and `schema_version` records how many of them have been applied.
 */
const MIGRATIONS: Migration[] = [
  `
  create table contacts (
    account_id        text not null,
    conversation_key  text not null,
    raw_json          text not null,
    unread_count      integer not null default 0,
    last_message_id   text,
    last_message_ord  integer,
    updated_at        integer not null,
    primary key (account_id, conversation_key)
  );

  create table messages (
    account_id        text not null,
    conversation_key  text not null,
    message_id        text not null,
    message_ord       integer not null,
    time              integer not null,
    raw_json          text not null,
    preserved_text    text,
    preserved_image   text,
    is_recalled       integer not null default 0,
    first_seen_at     integer not null,
    last_seen_at      integer not null,
    primary key (account_id, conversation_key, message_id)
  );
  create index messages_by_ord on messages (account_id, conversation_key, message_ord);

  create table message_ranges (
    account_id        text not null,
    conversation_key  text not null,
    min_ord           integer not null,
    max_ord           integer not null,
    reached_start     integer not null default 0,
    primary key (account_id, conversation_key, min_ord)
  );

  create table agent_sessions (
    id                text primary key,
    agent_id          text not null,
    acp_session_id    text not null,
    title             text,
    cwd               text not null,
    model             text,
    effort            text,
    conversation_key  text,
    prompt_count      integer not null default 0,
    created_at        integer not null,
    updated_at        integer not null
  );
  `,
  // Contacts have no natural sort key, and reordering them is a visible regression against the
  // S-33 list. Keep the index each row had in the upstream snapshot so the mirror replays it.
  `
  alter table contacts add column position integer not null default 0;
  `,
  // Repairs rows the old recall rule misjudged. A misjudgement was sticky and permanently
  // suppressed the stored body and image, so refetching could not fix it (ADR-0004 §III).
  reclassifyStoredRecalls,
  // A file card must recover its real collision-resolved destination after a conversation switch
  // or app restart. The URL is attachment identity only; the local path is never returned to the
  // WebView and is consumed solely by the controlled file-manager action.
  CREATE_DOWNLOADED_FILES_TABLE,
  // Compatibility repair for databases created by the previously distributed S-52 candidate.
  // That build used schema version 4 for `sync_state`; reusing version 4 here meant it skipped
  // the table above. Keep the original step for version-3 databases and append an idempotent
  // version-5 repair so both schema histories converge without touching existing rows.
  CREATE_DOWNLOADED_FILES_TABLE,
  // Durable twin of `StoreGlobals.lastFetchMs`, which is memory-only and therefore forgets, on
  // every restart, when the app last actually reached Weibo. That gap let a relaunched app report
  // `fetchedAt: null` while serving hours-old rows (S-52). Keyed by the same scope string, and
  // written only where `lastFetchMs` is, so it inherits its meaning exactly: the last successful
  // *latest page* fetch, never an older page.
  `
  create table if not exists sync_state (
    scope       text primary key,
    fetched_at  integer not null
  );
  `,
  `alter table messages add column original_json text;`,
  `
  alter table messages add column quote_source_id text;
  update messages set quote_source_id = cast(json_extract(raw_json, '$.group_chat_xinfo.source_mid') as text)
    where json_valid(raw_json) and cast(json_extract(raw_json, '$.group_chat_xinfo.source_mid') as integer) > 0;
  update messages as m set quote_source_id = cast(json_extract(c.raw_json, '$.message.group_chat_xinfo.source_mid') as text)
    from contacts as c where m.account_id=c.account_id and m.conversation_key=c.conversation_key
      and m.message_id=c.last_message_id and m.quote_source_id is null and json_valid(c.raw_json)
      and cast(json_extract(c.raw_json, '$.message.group_chat_xinfo.source_mid') as integer) > 0;
  `,
  `create table if not exists group_banner_filters (
    account_id text not null, group_id text not null, settings text not null,
    checkpoint text, primary key(account_id, group_id)
  );`,
  `alter table messages add column summary_only integer not null default 0;
   update messages set summary_only=1 where conversation_key like 'group:%'
     and json_valid(raw_json) and json_type(raw_json,'$.group_chat_message_type') is not null;`,
  // Only active selections survive removal of the former per-group master switch.
  `update group_banner_filters set settings='{"enabled":false,"keys":[]}', checkpoint=null
    where json_extract(settings,'$.enabled')=0 or json_array_length(settings,'$.keys')=0;`,
  `create table if not exists backup_conversations (
    account_id text not null, conversation_key text not null, name text not null,
    primary key(account_id, conversation_key)
  );
  create table if not exists backup_saved_images (
    account_id text not null, source text not null, filename text not null, mime text not null, digest text not null,
    primary key(account_id, source)
  );
  create table if not exists backup_download_owners (
    message_id text not null, attachment_url text not null, account_id text not null,
    primary key(message_id, attachment_url)
  );
  insert or ignore into backup_download_owners
    select d.message_id, d.attachment_url, min(m.account_id) from downloaded_files d
    join messages m on m.message_id=d.message_id group by d.message_id,d.attachment_url
    having count(distinct m.account_id)=1;
  create trigger if not exists clear_backup_download_owner after delete on downloaded_files begin
    delete from backup_download_owners where message_id=old.message_id and attachment_url=old.attachment_url;
  end;
  create table if not exists backup_blobs (
    account_id text not null, digest text not null, bytes blob not null,
    primary key(account_id, digest)
  );
  create table if not exists backup_attachments (
    account_id text not null, conversation_key text not null, message_id text not null,
    slot integer not null, quality text not null, digest text not null, mime text not null, name text not null,
    primary key(account_id, conversation_key, message_id, slot)
  );`,
  migrateQuoteSources,
  migrateOutgoingQuotes,
  (db) => {
    // Only published downloads live in downloaded_files. Existing rows keep both
    // columns NULL; no filesystem observations are inferred during an upgrade.
    const columns = db.prepare("pragma table_info(downloaded_files)").all();
    for (const name of ["operation_id", "file_identity"]) {
      if (!columns.some((column) => column.name === name)) {
        db.exec(`alter table downloaded_files add column ${name} text`);
      }
    }
    db.exec(`create table if not exists pending_downloads (
      message_id text not null, attachment_url text not null,
      operation_id text not null, file_identity text not null, local_path text not null,
      primary key(message_id, attachment_url)
    )`);
  },
  `create table if not exists backup_omissions (
    account_id text not null, key text not null, reason text not null,
    primary key(account_id,key)
  );
  create table if not exists backup_record_issues (
    account_id text not null, conversation_key text not null, message_id text not null,
    core integer not null, preview integer not null,
    primary key(account_id,conversation_key,message_id)
  );
  create table if not exists backup_media_identity (
    account_id text not null, conversation_key text not null, message_id text not null,
    slot integer not null, identity text not null, reason text,
    primary key(account_id,conversation_key,message_id,slot)
  );`,
  // Version 17 keeps the original messages. Only page evidence is rebuilt.
  database => {
    database.exec(`
      create table if not exists archive_progress (
        account_id text not null, conversation_key text not null,
        captured text not null, head text, cursor text, stalled_head text,
        primary key(account_id, conversation_key)
      );
      create table if not exists history_progress (
        account_id text not null, conversation_key text not null,
        head text, pause_at text, stalled_at text,
        target integer, cursor text, stop text check(stop in ('budget','crossed','stalled')),
        primary key(account_id,conversation_key)
      );
    `);
    // Some early sync_state-only installations have no history tables.
    if (!database.prepare("select 1 from sqlite_master where name='message_ranges'").get()) return;
    database.exec(`
      create table if not exists message_ranges_v16 as select * from message_ranges where 0;
      insert into message_ranges_v16 select * from message_ranges;
      delete from message_ranges;
      create index if not exists messages_by_date on messages(account_id,conversation_key,time,message_ord);
      create trigger if not exists invalidate_history_delete after delete on messages begin
        delete from message_ranges where account_id=old.account_id and conversation_key=old.conversation_key
          and old.message_ord between min_ord and max_ord;
        delete from history_progress where account_id=old.account_id and conversation_key=old.conversation_key;
        delete from archive_progress where account_id=old.account_id and conversation_key=old.conversation_key;
      end;
    `);
  },
  migrateSearchRevisions,
  (db) => {
    db.exec(`create table if not exists favorites (
      account_id text not null, conversation_key text not null, message_id text not null,
      changed integer not null, active integer not null, sender text not null, sent integer not null,
      unavailable text, hide_quote integer not null default 0, primary key(account_id, conversation_key, message_id)
    ) without rowid`);
    if (!db.prepare("select 1 from pragma_table_info('messages') where name='is_recalled'").get()) return;
    db.exec(`create trigger if not exists favorite_recall after update of is_recalled on messages
      when new.is_recalled=1 begin
      update favorites set unavailable='recalled' where account_id=new.account_id
        and conversation_key=new.conversation_key and message_id=new.message_id;
    end;
    create trigger if not exists favorite_deleted after delete on messages begin
      update favorites set unavailable=coalesce(unavailable,'deleted') where account_id=old.account_id
        and conversation_key=old.conversation_key and message_id=old.message_id;
      update favorites set hide_quote=1 where account_id=old.account_id and conversation_key=old.conversation_key
        and exists (select 1 from messages m where m.account_id=old.account_id
          and m.conversation_key=old.conversation_key and m.message_id=favorites.message_id
          and m.quote_source_id=old.message_id);
    end;`);
  },
  // Keep the user's intent separate from the live values reported by the adapter.
  (db) => {
    const columns = db.prepare("pragma table_info(agent_sessions)").all().map(row => row.name);
    if (!columns.length) return;
    for (const column of ["launch_id", "selected_model", "selected_effort"]) {
      if (!columns.includes(column)) db.exec(`alter table agent_sessions add column ${column} text`);
    }
  },
  (db) => {
    // Backup rows and contact summaries do not establish authority for a local action.
    if (!db.prepare("select 1 from pragma_table_info('messages') where name='from_history'").get()) {
      db.exec("alter table messages add column from_history integer not null default 0");
    }
    db.exec(`create table if not exists support_replies (
      account_id text not null, conversation_key text not null, ask_mid text not null,
      version_state text not null default 'idle', log_state text not null default 'idle',
      version_mid text, log_mid text, quote_stored integer, choice text not null,
      attempt integer not null default 0, updated_at integer not null,
      primary key (account_id,conversation_key,ask_mid)
    ) without rowid;
    create trigger if not exists support_deleted after delete on messages begin
      delete from support_replies where account_id=old.account_id
        and conversation_key=old.conversation_key and ask_mid=old.message_id;
    end;`);
  },
  migrateSearchIndex,
  (db) => {
    // A pre-v23 transcript has no verified owner. Preserve it without assigning it to a new login.
    const columns = db.prepare("pragma table_info(agent_sessions)").all();
    if (columns.length && !columns.some(column => column.name === "owner")) {
      db.exec("alter table agent_sessions add column owner text not null default ''; create index if not exists agent_owner on agent_sessions(owner,updated_at)");
    }
  },
];

export function resolveDatabasePath(): string {
  const explicitPath = process.env.WEIBO_IM_DB?.trim();
  if (explicitPath && explicitPath.length > 0) {
    return explicitPath;
  }
  const dataDirectory = process.env.WEIBO_IM_DATA_DIR?.trim();
  const baseDirectory =
    dataDirectory && dataDirectory.length > 0
      ? dataDirectory
      : path.join(process.cwd(), ".local");
  return path.join(baseDirectory, "weibo-im.sqlite");
}

function readSchemaVersion(database: DatabaseSync): number {
  const row = database.prepare("select version from schema_version").get() as
    | { version: number | bigint }
    | undefined;
  return row ? Number(row.version) : 0;
}

function migrate(database: DatabaseSync): number {
  database.exec("create table if not exists schema_version (version integer not null)");
  let appliedVersion = readSchemaVersion(database);
  const hasVersionRow = database.prepare("select count(*) as total from schema_version").get() as {
    total: number | bigint;
  };
  if (Number(hasVersionRow.total) === 0) {
    database.prepare("insert into schema_version (version) values (0)").run();
    appliedVersion = 0;
  }

  for (let version = appliedVersion; version < MIGRATIONS.length; version += 1) {
    const migration = MIGRATIONS[version];
    database.exec("begin");
    try {
      if (typeof migration === "string") {
        database.exec(migration);
      } else {
        migration(database);
      }
      database.prepare("update schema_version set version = ?").run(version + 1);
      appliedVersion = version + 1;
      database.exec("commit");
    } catch (migrationError: unknown) {
      database.exec("rollback");
      throw migrationError;
    }
  }
  return appliedVersion;
}

function openDatabase(databasePath: string): { database: DatabaseSync; migrationVersion: number } {
  if (databasePath !== MEMORY_DATABASE) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  }
  const database = new DatabaseSync(databasePath);
  // WAL keeps the UI readable while a read-through write is in flight; it is a no-op in memory.
  database.exec("pragma journal_mode = WAL");
  database.exec("pragma busy_timeout = 5000");
  database.exec("pragma synchronous = NORMAL");
  return { database, migrationVersion: migrate(database) };
}

export function getDatabase(): DatabaseSync {
  const globals = storeGlobals();
  const databasePath = resolveDatabasePath();
  if (globals.db && globals.dbPath === databasePath) {
    // Next standalone bundles route graphs independently but shares this handle through
    // `globalThis`. A route loaded from a newer graph must still apply migrations missed by the
    // graph that opened the handle first; older global objects do not have `migrationVersion`.
    if ((globals.migrationVersion ?? 0) < MIGRATIONS.length) {
      globals.migrationVersion = migrate(globals.db);
    }
    return globals.db;
  }
  if (globals.db) {
    globals.db.close();
    globals.db = null;
  }
  globals.migrationVersion = 0;
  const opened = openDatabase(databasePath);
  globals.db = opened.database;
  globals.dbPath = databasePath;
  globals.migrationVersion = opened.migrationVersion;
  return globals.db;
}

export function runInTransaction<Result>(work: () => Result): Result {
  assertView();
  const target = binding.getStore();
  if(target) registry().check(target,true);
  const database = getDatabase();
  const globals = storeGlobals();
  // SQLite rejects a nested BEGIN, so an inner helper joins the transaction its caller opened.
  // The depth is tracked here rather than through `DatabaseSync.isTransaction`, which only exists
  // from Node 22.20 while `engines.node` allows 22.5.
  if (globals.transactionDepth > 0) {
    return work();
  }
  database.exec("begin");
  globals.transactionDepth += 1;
  try {
    const result = work();
    database.exec("commit");
    return result;
  } catch (transactionError: unknown) {
    database.exec("rollback");
    throw transactionError;
  } finally {
    globals.transactionDepth -= 1;
  }
}

/**
 * Drops the connection and every piece of process state derived from it. Tests run with
 * `WEIBO_IM_DB=:memory:`, so this rebuilds an empty schema and clears the TTL, single-flight
 * and backfill bookkeeping that would otherwise leak between cases in the same worker. On a file
 * database it closes and reopens the same file, which leaves the stored rows in place.
 */
export function resetStoreForTests(): void {
  const globals = storeGlobals();
  if (globals.db) {
    globals.db.close();
  }
  globals.db = null;
  globals.dbPath = null;
  globals.migrationVersion = 0;
  globals.transactionDepth = 0;
  globals.lastFetchMs.clear();
  delete globals.historyLanes;
  delete globals.historyRefreshFailure;
  globals.inflight.clear();
  globals.backfills.clear();
  getDatabase();
}

export function currentSchemaVersion(): number {
  return readSchemaVersion(getDatabase());
}

/**
 * Schema version recorded once the recall repair has run.
 *
 * Derived rather than hardcoded so that appending a migration cannot silently redirect the
 * suite's "replay the repair" helper at an unrelated step, which is what appending `sync_state`
 * did when that helper assumed the repair was simply the last migration.
 */
export function recallRepairVersion(): number {
  return MIGRATIONS.indexOf(reclassifyStoredRecalls) + 1;
}

export function latestSchemaVersion(): number {
  return MIGRATIONS.length;
}

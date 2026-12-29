import { getDatabase, runInTransaction } from "./db";
import { asNumber } from "./ord";

export interface ContactSnapshotRow {
  conversationKey: string;
  rawJson: string;
  unreadCount: number;
  lastMessageId: string | null;
  lastMessageOrd: bigint | null;
  /** Index this row had in the upstream snapshot; the mirror replays that order verbatim. */
  position: number;
}

export interface StoredContactRow {
  conversationKey: string;
  rawJson: string;
  unreadCount: number;
}

// The upstream receipt is group-wide. Never substitute the head at response time
// for the one the caller saw. Keep the evidence only for the lifetime of that head.
export function acknowledgeGroupHead(accountId: string, conversationKey: string, latestId: string): void {
  getDatabase().prepare(
    `update contacts set unread_count = 0,
       raw_json = json_set(raw_json, '$.unread_count', 0, '$._localReadId', last_message_id)
     where account_id = ? and conversation_key = ? and last_message_id = ? and json_valid(raw_json)`
  ).run(accountId, conversationKey, latestId);
}

/**
 * Mirrors the latest successful snapshot: rows missing from it are deleted, so a conversation the
 * account no longer has cannot linger in the list (ADR-0003 §storage).
 */
export function replaceContactsSnapshot(
  accountId: string,
  rows: ContactSnapshotRow[],
  nowSeconds: number
): void {
  runInTransaction(() => {
    const database = getDatabase();
    if (rows.length === 0) {
      database.prepare("delete from contacts where account_id = ?").run(accountId);
      return;
    }

    const placeholders = rows.map(() => "?").join(", ");
    database
      .prepare(
        `delete from contacts where account_id = ? and conversation_key not in (${placeholders})`
      )
      .run(accountId, ...rows.map((row) => row.conversationKey));

    // An earlier contacts request can finish after the receipt. Preserve other
    // changes to the same summary without accepting its stale unread count.
    const confirmed = `contacts.last_message_id = excluded.last_message_id
      and json_extract(case when json_valid(contacts.raw_json) then contacts.raw_json end,
                       '$._localReadId') = excluded.last_message_id`;
    const upsert = database.prepare(
      `insert into contacts (
         account_id, conversation_key, raw_json, unread_count,
         last_message_id, last_message_ord, updated_at, position
       ) values (?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (account_id, conversation_key) do update set
         raw_json = case when ${confirmed}
           then json_set(excluded.raw_json, '$.unread_count', 0, '$._localReadId', excluded.last_message_id)
           else excluded.raw_json end,
         unread_count = case when ${confirmed} then 0 else excluded.unread_count end,
         last_message_id = excluded.last_message_id,
         last_message_ord = excluded.last_message_ord,
         updated_at = excluded.updated_at,
         position = excluded.position`
    );
    for (const row of rows) {
      upsert.run(
        accountId,
        row.conversationKey,
        row.rawJson,
        row.unreadCount,
        row.lastMessageId,
        row.lastMessageOrd,
        nowSeconds,
        row.position
      );
    }
  });
}

/** Replays the mirror in upstream snapshot order, so pinned conversations keep their place. */
export function listStoredContacts(accountId: string): StoredContactRow[] {
  const statement = getDatabase().prepare(
    `select conversation_key, raw_json, unread_count from contacts
     where account_id = ?
     order by position asc, conversation_key asc`
  );
  const records = statement.all(accountId) as unknown as {
    conversation_key: string;
    raw_json: string;
    unread_count: number | bigint;
  }[];
  return records.map((record) => ({
    conversationKey: record.conversation_key,
    rawJson: record.raw_json,
    unreadCount: asNumber(record.unread_count),
  }));
}

export function countStoredContacts(accountId: string): number {
  const row = getDatabase()
    .prepare("select count(*) as total from contacts where account_id = ?")
    .get(accountId) as { total: number | bigint };
  return asNumber(row.total);
}

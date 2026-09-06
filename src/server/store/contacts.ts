import { getDatabase, runInTransaction } from "./db";
import { asNumber } from "./ord";

export interface ContactSnapshotRow {
  conversationKey: string;
  rawJson: string;
  unreadCount: number;
  lastMessageId: string | null;
  lastMessageOrd: bigint | null;
}

export interface StoredContactRow {
  conversationKey: string;
  rawJson: string;
  unreadCount: number;
}

/**
 * Mirrors the latest successful snapshot: rows missing from it are deleted, so a conversation the
 * account no longer has cannot linger in the list (ADR-0003 "存储").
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

    const upsert = database.prepare(
      `insert into contacts (
         account_id, conversation_key, raw_json, unread_count,
         last_message_id, last_message_ord, updated_at
       ) values (?, ?, ?, ?, ?, ?, ?)
       on conflict (account_id, conversation_key) do update set
         raw_json = excluded.raw_json,
         unread_count = excluded.unread_count,
         last_message_id = excluded.last_message_id,
         last_message_ord = excluded.last_message_ord,
         updated_at = excluded.updated_at`
    );
    for (const row of rows) {
      upsert.run(
        accountId,
        row.conversationKey,
        row.rawJson,
        row.unreadCount,
        row.lastMessageId,
        row.lastMessageOrd,
        nowSeconds
      );
    }
  });
}

/**
 * The frozen schema has no column for the upstream ordering, so the mirror is replayed newest
 * conversation first by `last_message_ord`; rows without one sort last.
 */
export function listStoredContacts(accountId: string): StoredContactRow[] {
  const statement = getDatabase().prepare(
    `select conversation_key, raw_json, unread_count from contacts
     where account_id = ?
     order by last_message_ord desc, conversation_key asc`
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

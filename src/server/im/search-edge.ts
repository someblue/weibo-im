import { findRangeContaining, selectMessageWindow } from "@/server/store";
import { getDatabase } from "@/server/store/db";
import { historyProgress } from "@/server/store/history-state";
import { storedMessage } from "@/server/store/messages";
import type { SearchEdge } from "@/types/api";

export function searchEdge(account: string, key: string): SearchEdge {
  const [top] = selectMessageWindow(account, key, null, 1);
  if (!top) return { cursor: "0", time: 0, head: null, connected: false };
  const head = historyProgress(account, key)?.head;
  const range = findRangeContaining(account, key, top.ord);
  const cursor = String(range?.minOrd ?? top.ord);
  const row = storedMessage(account, key, cursor);
  return {
    cursor,
    time: row && !row.summaryOnly ? row.time : 0,
    head: head === top.messageId ? head : null,
    // Two indexed probes suffice even for thousands of isolated snapshots.
    connected:
      !!range &&
      head === top.messageId &&
      range.maxOrd === top.ord &&
      !getDatabase()
        .prepare(
          `select 1 from messages where account_id=? and conversation_key=? and message_ord<?
        union all select 1 from message_ranges where account_id=? and conversation_key=? and min_ord<>? limit 1`,
        )
        .get(account, key, range.minOrd, account, key, range.minOrd),
  };
}

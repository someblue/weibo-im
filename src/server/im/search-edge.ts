import { findRangeContaining, selectMessageWindow } from "@/server/store";
import { historyStatus } from "@/server/store/history-state";
import { storedMessage } from "@/server/store/messages";
import type { SearchEdge } from "@/types/api";

export function searchEdge(account: string, key: string): SearchEdge {
  const [top] = selectMessageWindow(account, key, null, 1);
  if (!top) return { cursor: "0", time: 0, head: null, connected: false };
  const status = historyStatus(account, key);
  const range = findRangeContaining(account, key, top.ord);
  const cursor = String(range?.minOrd ?? top.ord);
  const row = storedMessage(account, key, cursor);
  return {
    cursor,
    time: row && !row.summaryOnly ? row.time : 0,
    head: status.head === top.messageId ? status.head : null,
    connected: status.connected,
  };
}

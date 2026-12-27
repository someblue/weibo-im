import { isDeepStrictEqual } from "node:util";
import { canRevealMessage } from "@/domain/im/banner-filter";
import { getMessageSenderName, getMessageTimestamp } from "@/domain/im/message";
import { getMessageSearchText, messageMatches, SEARCH_RESULT_LIMIT } from "@/domain/im/search";
import { adoptCookieNamespaces, countMessages, countMessagesBelow, findRangeContaining, selectMessageWindow } from "@/server/store";
import { historyProgress } from "@/server/store/history-state";
import { conversationSearchRows, storedMessage, type StoredMessageRow } from "@/server/store/messages";
import { WeiboApiError } from "@/server/weibo/errors";
import type { ServerSession } from "@/server/weibo/session";
import type { ConversationSearchPage, ConversationKey } from "@/types/api";
import { savedBannerFilter } from "./banner-filter";
import { visibleMessage } from "./history";

/** Start at the first gap below the newest stored chain, even when the
 * timeline displays just its tail. A short page is only a pagination hint. */
export function olderSearchCursor(account: string, key: ConversationKey) {
  const [head] = selectMessageWindow(account, key, null, 1);
  if (!head) return null;
  const range = findRangeContaining(account, key, head.ord);
  const edge = range?.minOrd ?? head.ord;
  const progress = historyProgress(account, key);
  if (range?.reachedStart) return null;
  const paused = progress?.pause_at === String(edge) || progress?.stalled_at === String(edge);
  if (paused && !countMessagesBelow(account, key, edge)) return null;
  return String(edge);
}

/** The CLI's preserved_text is neither the current display text nor a safe
 * prefilter (e.g. a recall notice may have no preserved body). */
export async function searchConversation(session: ServerSession, key: ConversationKey,
  query: string, offset: number, signal: AbortSignal): Promise<ConversationSearchPage> {
  const { accountId, ownUserId } = session;
  adoptCookieNamespaces(accountId);
  const readFilter = () => key.startsWith("group:") ? savedBannerFilter(accountId, key.slice(6)) : undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const filter = readFilter();
    let scanned = 0;
    const selected: StoredMessageRow[] = [];
    const matches = messageMatches(query);
    let total = 0;
    let earliest = 0;
    let matchCount = 0;
    const hits: ConversationSearchPage["hits"] = [];
    for await (const batch of conversationSearchRows(accountId, key, signal)) {
      scanned += batch.length;
      for (const row of batch) {
        const message = visibleMessage(row, ownUserId);
        if (!message || !canRevealMessage(filter, message)) continue;
        const time = getMessageTimestamp(message);
        if (!total || time < earliest) earliest = time;
        total++;
        if (!matches(message)) continue;
        matchCount++;
        if (matchCount <= offset || hits.length >= SEARCH_RESULT_LIMIT) continue;
        selected.push(row);
        hits.push({ messageId: row.messageId, time, text: getMessageSearchText(message),
          sender: message.isSelf ? "我" : getMessageSenderName(message) || "群成员" });
      }
    }
    signal.throwIfAborted();
    // A worker batch can race a committed backfill, deletion or replacement.
    // Recheck the bounded display page before returning any text.
    if (scanned === countMessages(accountId, key) && isDeepStrictEqual(filter, readFilter()) &&
        selected.every(row => isDeepStrictEqual(row, storedMessage(accountId, key, row.messageId)))) {
      return { total, earliest, matchCount, hits, olderCursor: olderSearchCursor(accountId, key) };
    }
  }
  throw new WeiboApiError("本地消息已更新，请重试", 409, "HISTORY_CHANGED");
}

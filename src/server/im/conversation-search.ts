import { createHash } from "node:crypto";
import { canRevealMessage } from "@/domain/im/banner-filter";
import { getMessageSenderName, getMessageTimestamp } from "@/domain/im/message";
import { getMessageSearchText, messageMatches, SEARCH_RESULT_LIMIT } from "@/domain/im/search";
import { adoptCookieNamespaces, countMessagesBelow, findRangeContaining, selectMessageWindow } from "@/server/store";
import { messageOrdFromId } from "@/server/store/ord";
import { historyProgress } from "@/server/store/history-state";
import { conversationSearchRows, messageRevision } from "@/server/store/messages";
import { WeiboApiError } from "@/server/weibo/errors";
import type { WeiboMessage } from "@/types/im";
import type { ServerSession } from "@/server/weibo/session";
import type { ConversationSearchCursor, ConversationSearchPage, ConversationKey } from "@/types/api";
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

function searchFilter(account: string, key: ConversationKey) {
  return key.startsWith("group:") ? savedBannerFilter(account, key.slice(6)) : undefined;
}

/** Indexed lookups only. Do not resend a query or scan messages on idle polls. */
export function searchRevision(account: string, key: ConversationKey, filter = searchFilter(account, key)) {
  const version = messageRevision(account, key);
  return createHash("sha256").update(JSON.stringify([version, filter])).digest("hex");
}

/** The CLI's preserved_text is neither the current display text nor a safe
 * prefilter (e.g. a recall notice may have no preserved body). */
export async function searchConversation(session: ServerSession, key: ConversationKey,
  query: string, cursor: ConversationSearchCursor | null, signal: AbortSignal): Promise<ConversationSearchPage> {
  const { accountId, ownUserId } = session;
  adoptCookieNamespaces(accountId);
  const boundary = cursor && { ...cursor, ord: messageOrdFromId(cursor.messageId) };
  const backwards = cursor?.direction === "newer";
  for (let attempt = 0; attempt < 2; attempt++) {
    const filter = searchFilter(accountId, key);
    const revision = searchRevision(accountId, key, filter);
    const selected: { messageId: string; time: number; message: WeiboMessage }[] = [];
    const matches = messageMatches(query);
    let total = 0;
    let earliest = 0;
    let matchCount = 0;
    let offset = 0;
    for await (const batch of conversationSearchRows(accountId, key, signal)) {
      for (const row of batch) {
        const message = visibleMessage(row, ownUserId);
        if (!message || !canRevealMessage(filter, message)) continue;
        const time = getMessageTimestamp(message);
        if (!total || time < earliest) earliest = time;
        total++;
        if (!matches(message)) continue;
        matchCount++;
        // Seek in the exact order of conversationSearchRows. The anchor can
        // disappear between clicks. Only the displayed rank uses an offset.
        if (boundary) {
          const order = row.time - boundary.time ||
            (row.ord === boundary.ord ? 0 : row.ord < boundary.ord ? -1 : 1) ||
            (row.messageId === boundary.messageId ? 0 : row.messageId < boundary.messageId ? -1 : 1);
          if (backwards ? order <= 0 : order >= 0) continue;
        }
        if (selected.length === SEARCH_RESULT_LIMIT) {
          if (!backwards) continue;
          selected.shift();
          offset++;
        }
        if (!selected.length) offset = matchCount - 1;
        selected.push({ messageId: row.messageId, time: row.time, message });
      }
    }
    signal.throwIfAborted();
    // A worker batch can race a committed backfill, deletion or replacement.
    // Recheck the entire scope, including same-count changes outside this page.
    if (revision === searchRevision(accountId, key)) {
      const hits = selected.map(({ messageId, message }) => ({
        messageId, time: getMessageTimestamp(message), text: getMessageSearchText(message),
        sender: message.isSelf ? "我" : getMessageSenderName(message) || "群成员",
      }));
      const first = selected[0], last = selected.at(-1);
      return { total, earliest, matchCount, hits, offset, revision, olderCursor: olderSearchCursor(accountId, key),
        previous: first && offset > 0 ? { direction: "newer", time: first.time, messageId: first.messageId } : null,
        next: last && offset + hits.length < matchCount
          ? { direction: "older", time: last.time, messageId: last.messageId } : null };
    }
  }
  throw new WeiboApiError("本地消息已更新，请重试", 409, "HISTORY_CHANGED");
}

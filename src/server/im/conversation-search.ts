import { searchEdge } from "./search-edge";
import { fillSearchIndex, readIndex } from "./search-index";
import { createHash } from "node:crypto";
import {
  adoptCookieNamespaces,
  countMessagesBelow,
  findRangeContaining,
  selectMessageWindow,
} from "@/server/store";
import { historyProgress } from "@/server/store/history-state";
import { messageRevision } from "@/server/store/messages";
import { WeiboApiError } from "@/server/weibo/errors";
import type { ServerSession } from "@/server/weibo/session";
import type { ConversationSearchCursor, ConversationSearchPage, ConversationKey, SearchFilter } from "@/types/api";
import { savedBannerFilter } from "./banner-filter";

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
  return createHash("sha256")
    .update(JSON.stringify([version, filter, searchEdge(account, key)]))
    .digest("hex");
}

/** The CLI's preserved_text is neither the current display text nor a safe
 * prefilter (e.g. a recall notice may have no preserved body). */
export async function searchConversation(
  session: ServerSession,
  key: ConversationKey,
  query: string,
  cursor: ConversationSearchCursor | null,
  signal: AbortSignal,
  selection?: SearchFilter,
): Promise<ConversationSearchPage> {
  const { accountId } = session;
  adoptCookieNamespaces(accountId);
  for (let attempt = 0; attempt < 2; attempt++) {
    const filter = searchFilter(accountId, key);
    const revision = searchRevision(accountId, key, filter);
    await fillSearchIndex(session, key, signal);
    signal.throwIfAborted();
    const result = await readIndex(
      accountId,
      key,
      query,
      cursor,
      Boolean(filter?.enabled && filter.keys.length),
      revision,
      signal,
      selection,
    );
    signal.throwIfAborted();
    if (revision === searchRevision(accountId, key)) {
      const { hits, offset, matchCount } = result;
      const first = hits[0],
        last = hits.at(-1);
      return {
        ...result,
        revision,
        edge: searchEdge(accountId, key),
        olderCursor: olderSearchCursor(accountId, key),
        previous:
          first && offset > 0 ? { direction: "newer", time: first.time, messageId: first.messageId } : null,
        next:
          last && offset + hits.length < matchCount
            ? { direction: "older", time: last.time, messageId: last.messageId }
            : null,
      };
    }
  }
  throw new WeiboApiError("本地消息已更新，请重试", 409, "HISTORY_CHANGED");
}

import { setTimeout as delay } from "node:timers/promises";
import type { ConversationKey, SearchProgress } from "@/types/api";
import { getDatabase } from "@/server/store/db";
import { findRangeContaining } from "@/server/store/ranges";
import { fillSearchIndex } from "./search-index";
import { WeiboApiError } from "@/server/weibo/errors";
import type { ServerSession } from "@/server/weibo/session";
import { fetchAndStorePage } from "./history";
import { searchEdge } from "./search-edge";
import { searchRevision } from "./conversation-search";

export type LoadGoal = "batch" | "all" | number;

function canConfirm(session: ServerSession, key: ConversationKey, cursor: string) {
  const edge = searchEdge(session.accountId, key);
  if (!edge.connected || !edge.time || edge.cursor !== cursor || cursor === "0") return false;
  // Compare the same timestamps the calendar displays, including retained
  // originals of recalled messages. The caller fills pending projections first.
  return !getDatabase()
    .prepare(
      `select 1 from search_index where account_id=? and conversation_key=?
    and visibility>0 and sent>0 and sent<? limit 1`,
    )
    .get(session.accountId, key, edge.time);
}

/** A bounded batch or a single user-initiated walk. Never persist a
 * negative probe as coverage. The latest page can change independently. */
export async function loadSearchHistory(
  session: ServerSession,
  key: ConversationKey,
  goal: LoadGoal,
  signal: AbortSignal,
  publish: (page: SearchProgress) => void,
  checkSession: () => void,
): Promise<SearchProgress> {
  const account = session.accountId;
  const isGroup = key.startsWith("group:");
  const limit = isGroup ? 10 : 15;
  let edge = searchEdge(account, key);
  let cursor = edge.head ? edge.cursor : "0";
  let added = 0;
  let unknown = 0;
  let probe: string | undefined;
  const finish = (stopped: SearchProgress["stopped"], reason?: SearchProgress["reason"]) => ({
    edge,
    added,
    stopped,
    reason,
  });
  try {
    for (let n = 0; goal !== "batch" || n < limit; n++) {
      signal.throwIfAborted();
      checkSession();
      if (typeof goal === "number" && cursor !== "0" && edge.time > 0 && edge.time < goal)
        return finish("crossed");
      const previousHead = edge.head;
      const before = cursor;
      const revision = searchRevision(account, key);
      let count = 0;
      const page = await fetchAndStorePage(session, {
        id: key.split(":")[1],
        isGroup,
        conversationKey: key,
        maxMid: before,
        count: isGroup ? 50 : 20,
        signal,
        background: true,
        countNew: (delta) => {
          checkSession();
          count = delta;
        },
      });
      added += count;
      edge = searchEdge(account, key);
      if (page.minOrd === null) {
        if (before === "0") return finish("stalled", "empty");
        if (!edge.connected) return finish("stalled", "gap");
        if (page.invalidEcho || goal === "batch") return finish("stalled");
        await fillSearchIndex(session, key, signal);
        signal.throwIfAborted();
        checkSession();
        if (!canConfirm(session, key, before) || revision !== searchRevision(account, key))
          return finish("stalled");
        if (probe === revision) return { ...finish("earliest"), revision };
        probe = revision;
        await delay(2000, undefined, { signal });
        if (!canConfirm(session, key, before) || revision !== searchRevision(account, key))
          return finish("stalled");
        continue;
      }
      probe = undefined;
      const chain = findRangeContaining(account, key, page.minOrd);
      if (!chain || (before !== "0" && chain.minOrd >= BigInt(before))) return finish("stalled");
      if (!edge.head || edge.cursor !== String(chain.minOrd) || (previousHead && previousHead !== edge.head))
        return finish("stalled", "gap");
      cursor = edge.cursor;
      publish({ edge, added });
      if (typeof goal === "number") {
        unknown = edge.time > 0 ? 0 : unknown + 1;
        if (unknown >= limit) return finish("stalled", "unknown-time");
      }
    }
    return finish("budget");
  } catch (error) {
    if (!signal.aborted) {
      if (error instanceof WeiboApiError && error.statusCode === 401) return finish("failed", "login");
      if (error instanceof Error && "code" in error && String(error.code).startsWith("ERR_SQLITE"))
        return finish("failed", "storage");
    }
    return finish(
      signal.aborted
        ? "cancelled"
        : error instanceof WeiboApiError &&
            (error.statusCode === 429 ||
              /429|403|1002[234]|RATE_LIMITED/.test(error.errorCode + " " + error.message))
          ? "limited"
          : "failed",
    );
  }
}

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { SearchFilter, ConversationSearchPage } from "@/types/api";
import { fetchConversationSearch, fetchSearchRevision } from "./transport";

const SEARCH_DEBOUNCE_MS = 50;
const REVISION_CHECK_MS = 1000;
export type TailState = "idle" | "loading" | "failed";

// Never concatenate two revisions or request a non-advancing cursor in a loop.
export function appendSearchPage(head: ConversationSearchPage, next: ConversationSearchPage) {
  if (head.revision !== next.revision) throw new Error("Search changed");
  const ids = new Set(head.hits.map((hit) => hit.messageId));
  const extra = next.hits.filter((hit) => {
    if (ids.has(hit.messageId)) return false;
    ids.add(hit.messageId);
    return true;
  });
  if (!extra.length || (next.next && head.next?.messageId === next.next.messageId))
    throw new Error("Invalid cursor");
  return { ...head, hits: head.hits.concat(extra), next: next.next };
}

export function useConversationSearch(
  accountId: string,
  key: string | null,
  open: boolean,
  query: string,
  filterKey: string,
  filter?: SearchFilter,
) {
  const [retry, setRetry] = useState(0);
  const refresh = useCallback(() => setRetry((n) => n + 1), []);
  const request = useMemo(
    () => (open && key ? { accountId, key, query: query.trim(), filterKey, filter } : null),
    [open, key, accountId, query, filterKey, filter],
  );
  const [result, setResult] = useState<{
    request: typeof request;
    page: ConversationSearchPage | null;
    tail: TailState;
  }>();
  const extend = useRef<() => void>(null);
  const loadMore = useCallback(() => extend.current?.(), []);
  if (!open && result) setResult(undefined);

  // An Activity can reconnect this effect without changing the user's query.
  // Keep the previous snapshot visible while validating it or refreshing after a load.
  const snapshot = useEffectEvent(() => result?.request === request ? result : undefined);
  useEffect(() => {
    if (!request) return;
    const task = new AbortController();
    const { signal } = task;
    const { accountId, key, query, filter } = request;
    const saved = snapshot();
    let current = saved?.page ?? null;
    let timer: number;
    let busy = false;
    let queued = false;
    let tail: TailState = saved?.tail === "failed" ? "failed" : "idle";
    function publish(state: TailState) {
      tail = state;
      if (!signal.aborted) setResult({ request, page: current, tail });
    }

    // A single lane serializes the revision poll and all sentinel / retry events.
    async function read(more: boolean, force = false) {
      if (signal.aborted || (more && !current?.next)) return;
      if (busy) {
        if (more && tail !== "loading") queued = true;
        return;
      }
      busy = true;
      window.clearTimeout(timer);
      try {
        if (more && current?.next) {
          publish("loading");
          const batch = await fetchConversationSearch(accountId, key, query, current.next, signal, filter);
          if (signal.aborted) return;
          if (batch.revision === current.revision) {
            current = appendSearchPage(current, batch);
            publish("idle");
            return;
          }
        } else if (!force && current && current.revision === (await fetchSearchRevision(accountId, key, signal))) return;
        if (signal.aborted) return;
        // Keep the loaded depth across a live update. Swap only a consistent snapshot.
        const depth = current?.hits.length ?? 0;
        let page = await fetchConversationSearch(accountId, key, query, null, signal, filter);
        while (!signal.aborted && page.next && page.hits.length < depth) {
          const batch = await fetchConversationSearch(accountId, key, query, page.next, signal, filter);
          page = appendSearchPage(page, batch);
        }
        current = page;
        publish("idle");
      } catch {
        if (signal.aborted) return;
        if (more) publish("failed");
        else if (!current) publish("idle");
      } finally {
        busy = false;
        if (!signal.aborted) {
          // A refresh can remove the cursor while a sentinel is waiting.
          const moreAvailable = queued && current?.next;
          queued = false;
          if (moreAvailable) void read(true);
          else timer = window.setTimeout(() => void read(false), REVISION_CHECK_MS);
        }
      }
    }
    extend.current = () => void read(true);
    timer = window.setTimeout(() => {
      if (saved?.tail === "loading") publish("idle");
      void read(false, !!current);
    }, query && !current ? SEARCH_DEBOUNCE_MS : 0);
    return () => {
      window.clearTimeout(timer);
      extend.current = null;
      task.abort();
    };
  }, [request, retry]);

  const active = result?.request === request ? result : undefined;
  return { page: active?.page, tail: active?.tail ?? "idle", loadMore, refresh, previous: result?.page };
}

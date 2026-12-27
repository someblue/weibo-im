import { useCallback, useEffect, useMemo, useState } from "react";
import type { ConversationSearchPage } from "@/types/api";
import type { WeiboMessage } from "@/types/im";
import { fetchConversationSearch } from "./transport";

const SEARCH_DEBOUNCE_MS = 50;

/** A request belongs to one opening, query, page and history revision. The
 * timeline arrays invalidate a read but never supply its searchable rows. */
export function useConversationSearch(accountId: string, key: string | null, open: boolean,
  query: string, live: WeiboMessage[], history: WeiboMessage[], filterKey: string) {
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  const request = useMemo(() => open && key
    ? { accountId, key, query: query.trim(), offset, revision, live, history, filterKey } : null,
  [open, key, accountId, query, offset, revision, live, history, filterKey]);
  const [result, setResult] = useState<{ request: typeof request; page: ConversationSearchPage | null }>();
  if (!open && result) setResult(undefined);

  useEffect(() => {
    if (!request) return;
    const task = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const page = await fetchConversationSearch(request.accountId, request.key,
          request.query, request.offset, task.signal);
        if (task.signal.aborted) return;
        if (request.offset && request.offset >= page.matchCount) setOffset(0);
        else setResult({ request, page });
      } catch {
        if (!task.signal.aborted) setResult({ request, page: null });
      }
    }, request.query ? SEARCH_DEBOUNCE_MS : 0);
    return () => {
      window.clearTimeout(timer);
      task.abort();
    };
  }, [request]);

  const page = result?.request === request ? result.page : undefined;
  return { page, offset, setOffset, refresh };
}

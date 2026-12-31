import { useCallback, useEffect, useMemo, useState } from "react";
import type { SearchFilter, ConversationSearchCursor, ConversationSearchPage } from "@/types/api";
import { fetchConversationSearch, fetchSearchRevision } from "./transport";

const SEARCH_DEBOUNCE_MS = 50;
const REVISION_CHECK_MS = 1000;

/** Only an open search watches the store. Checking the commit marker after
 * each reply coalesces writes without overlapping or starving a long scan. */
export function useConversationSearch(accountId: string, key: string | null, open: boolean,
  query: string, filterKey: string, filter?: SearchFilter) {
  const [cursor, setCursor] = useState<ConversationSearchCursor | null>(null);
  const [retry, setRetry] = useState(0);
  const refresh = useCallback(() => setRetry(n => n + 1), []);
  const request = useMemo(() => open && key
    ? { accountId, key, query: query.trim(), cursor, retry, filterKey, filter } : null,
  [open, key, accountId, query, cursor, retry, filterKey, filter]);
  const [result, setResult] = useState<{ request: typeof request; page: ConversationSearchPage | null }>();
  if (!open && result) setResult(undefined);

  useEffect(() => {
    if (!request) return;
    const task = new AbortController();
    const { accountId, key, query, cursor } = request;
    let revision: string | undefined;
    let timer: number;
    const read = async () => {
      try {
        if (revision && revision === await fetchSearchRevision(accountId, key, task.signal)) return;
        if (task.signal.aborted) return;
        const page = await fetchConversationSearch(accountId, key, query, cursor, task.signal, request.filter);
        if (task.signal.aborted) return;
        if (cursor && !page.hits.length) {
          setCursor(null);
          return;
        }
        revision = page.revision;
        setResult({ request, page });
      } catch {
        revision = undefined;
        if (!task.signal.aborted) setResult({ request, page: null });
      } finally {
        if (!task.signal.aborted) timer = window.setTimeout(read, REVISION_CHECK_MS);
      }
    };
    timer = window.setTimeout(read, query ? SEARCH_DEBOUNCE_MS : 0);
    return () => {
      window.clearTimeout(timer);
      task.abort();
    };
  }, [request]);

  const page = result?.request === request ? result.page : undefined;
  return { page, setCursor, refresh, previous:result?.page };
}

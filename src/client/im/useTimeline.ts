import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { getMessageSearchText } from "@/domain/im/search";
import { areStructurallyEqual } from "@/domain/im/structural-equality";
import { getMessageId, mergeMessages } from "@/domain/im/message";
import type { WeiboMessage } from "@/types/im";
import { fetchTimeline, type TimelinePage } from "./transport";

export interface ReadingPosition {
  /** Null when the entire starting window was filtered. */
  id: string | null;
  offset?: number;
  fromSearch?: boolean;
}

type Frame = { page: TimelinePage | null; position: ReadingPosition };

export type ReconcileSearchTarget = (account: string, key: string, previous: WeiboMessage, target?: WeiboMessage) => void;

function reconcilePage(page: TimelinePage | null, id: string, target?: WeiboMessage) {
  const previous = page?.messages.find(message => getMessageId(message) === id);
  if (!page || !previous || areStructurallyEqual(previous, target)) return page;
  return { ...page, messages: page.messages.flatMap(message => message === previous ? target ?? [] : message) };
}

/** The tail remains owned by live sync. A reader can visit another continuous
 * interval without changing that tail, its cursor, or the search corpus. */
export function useTimeline(accountId: string, key: string | null, live: WeiboMessage[], hasOlder: boolean,
  reconcileSearchTarget: ReconcileSearchTarget) {
  const [visitedHead, setVisitedHead] = useState<string | undefined>();
  const latestId = live.length ? getMessageId(live[live.length - 1]) : undefined;
  const [page, setPage] = useState<TimelinePage | null>(null);
  const [stack, setStack] = useState<Frame[]>([]);
  const [loading, setLoading] = useState<"older" | "newer" | null>(null);
  const [error, setError] = useState<"older" | "newer" | null>(null);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);

  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setLoading(null);
    setError(null);
  }, []);

  const visit = useCallback(async (id: string, origin?: ReadingPosition, signal?: AbortSignal, searchText?: string) => {
    if (!key) return false;
    cancel();
    const task = new AbortController();
    request.current = task;
    const stop = () => task.abort();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      const index = (messages: WeiboMessage[], includeSummary = false) =>
        messages.findIndex(m => getMessageId(m) === id && (includeSummary || !m.summaryOnly));
      const localOnly = searchText !== undefined;
      const inPage = page ? index(page.messages, localOnly) : -1;
      const inLive = index(live, localOnly);
      const needsWindow = inPage < 0 && (inLive < 0 || (inLive === 0 && hasOlder));
      let source = page;
      let destination = inPage >= 0 ? page : null;
      if (localOnly || needsWindow) {
        const fresh = await fetchTimeline(accountId, key, id, "around", task.signal, localOnly);
        if (task.signal.aborted || signal?.aborted) return false;
        const target = fresh?.messages[index(fresh.messages, localOnly)];
        if (localOnly) {
          // A newer stored projection may correct, recall or remove this ID.
          // Keep the reader's window and back stack, but never revive the old body.
          source = reconcilePage(page, id, target);
          if (source !== page) setPage(source);
          setStack(frames => frames.map(frame => ({ ...frame, page: reconcilePage(frame.page, id, target) })));
          if (inLive >= 0 && !areStructurallyEqual(live[inLive], target)) {
            reconcileSearchTarget(accountId, key, live[inLive], target);
          }
          if (!target || getMessageSearchText(target) !== searchText) return false;
        }
        if (!target) return false;
        destination = needsWindow ? fresh : inPage >= 0 ? source : null;
      }
      if (task.signal.aborted || signal?.aborted) return false;
      if (origin) setStack(frames => [...frames, { page: source, position: origin }]);
      setPage(destination);
      setVisitedHead(latestId);
      return true;
    } catch (error) {
      if (task.signal.aborted) return false;
      throw error;
    } finally {
      signal?.removeEventListener("abort", stop);
      if (request.current === task) request.current = null;
    }
  }, [accountId, key, live, page, hasOlder, cancel, latestId, reconcileSearchTarget]);

  const extend = useCallback(async (direction: "older" | "newer") => {
    const cursor = page?.[direction];
    if (!key || !page || !cursor || request.current) return;
    const task = new AbortController();
    request.current = task;
    setLoading(direction);
    setError(null);
    try {
      const result = await fetchTimeline(accountId, key, cursor, direction, task.signal);
      if (task.signal.aborted) return;
      if (!result || result[direction] === cursor) {
        setError(direction);
        return;
      }
      setPage({ ...page, messages: mergeMessages(page.messages, result.messages),
        [direction]: result[direction] });
    } catch {
      if (!task.signal.aborted) setError(direction);
    } finally {
      if (request.current === task) {
        request.current = null;
        setLoading(null);
      }
    }
  }, [accountId, key, page]);

  function back() {
    cancel();
    const frame = stack.at(-1);
    if (!frame) return;
    setStack(stack.slice(0, -1));
    setPage(frame.page);
    return frame.position;
  }

  function latest() {
    cancel();
    setStack([]);
    setVisitedHead(undefined);
    setPage(null);
  }

  const hasArrivals = !!visitedHead && latestId !== visitedHead;
  const returnLabel = stack.length === 0 ? null : stack.at(-1)?.position.fromSearch ? "返回原位置" : "返回引用处";
  return { page, hasArrivals, visit, back, latest, returnLabel, extend, loading, error, cancel };
}

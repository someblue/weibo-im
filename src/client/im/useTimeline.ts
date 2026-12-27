import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { getMessageSearchText } from "@/domain/im/search";
import { areStructurallyEqual } from "@/domain/im/structural-equality";
import { hidesBanner, type BannerFilter } from "@/domain/im/banner-filter";
import { getMessageId, MESSAGE_RENDER_WINDOW_SIZE, mergeMessages } from "@/domain/im/message";
import type { WeiboMessage } from "@/types/im";
import { fetchSearchRevision, fetchTimeline, fetchTimelineWindow, type TimelinePage } from "./transport";

export interface ReadingPosition {
  /** Null when the entire starting window was filtered. */
  id: string | null;
  offset?: number;
  fromSearch?: boolean;
}

type Frame = { page: TimelinePage | null; position: ReadingPosition };

type Changes = Map<WeiboMessage, WeiboMessage | null>;
export type ReconcileSearchWindow = (account: string, key: string, changes: Changes) => void;

function applyChanges(rows: WeiboMessage[], changes: Changes) {
  return changes.size ? rows.flatMap(row => changes.has(row) ? changes.get(row) ?? [] : row) : rows;
}

function readingWindow(rows: WeiboMessage[], anchor: number) {
  // The pane keeps the tail mounted when it already contains the anchor.
  const end = anchor >= rows.length - MESSAGE_RENDER_WINDOW_SIZE
    ? rows.length : anchor + Math.floor(MESSAGE_RENDER_WINDOW_SIZE / 2) + 1;
  const start = Math.max(0, end - MESSAGE_RENDER_WINDOW_SIZE);
  return { start, window: rows.slice(start, start + MESSAGE_RENDER_WINDOW_SIZE) };
}

/** The tail remains owned by live sync. A reader can visit another continuous
 * interval without changing that tail, its cursor, or the search corpus. */
export function useTimeline(accountId: string, key: string | null, live: WeiboMessage[], hasOlder: boolean,
  reconcileSearchWindow: ReconcileSearchWindow, filter?: BannerFilter) {
  const [visitedHead, setVisitedHead] = useState<string | undefined>();
  const latestId = live.length ? getMessageId(live[live.length - 1]) : undefined;
  const [page, setPage] = useState<TimelinePage | null>(null);
  const [stack, setStack] = useState<Frame[]>([]);
  const searchTrip = stack.some(frame => frame.position.fromSearch);
  const [loading, setLoading] = useState<"older" | "newer" | null>(null);
  const [error, setError] = useState<"older" | "newer" | null>(null);
  const [returnFailed, setReturnFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);

  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setLoading(null);
    setError(null);
    setReturnFailed(false);
  }, []);

  // A saved page supplies identities and scroll coordinates, never authority
  // over a body. Recheck only one bounded window and preserve its order.
  const readWindow = useCallback(async (rows: WeiboMessage[], signal: AbortSignal, liveAnchor?: number) => {
    const changes: Changes = new Map();
    if (!key || !rows.length) return changes;
    const checked = new Set<WeiboMessage>();
    let pending = rows;
    let revision: string | undefined;
    while (pending.length) {
      const fresh = await fetchTimelineWindow(accountId, key, pending.map(getMessageId), signal);
      signal.throwIfAborted();
      if (revision && revision !== fresh.revision) throw new Error("本地消息已更新，请重试");
      revision = fresh.revision;
      const byId = new Map(fresh.messages.map(row => [getMessageId(row), row]));
      for (const row of pending) {
        checked.add(row);
        const next = byId.get(getMessageId(row));
        if (!areStructurallyEqual(row, next)) changes.set(row, next ?? null);
      }
      if (liveAnchor === undefined || checked.size >= live.length || (!changes.size && !filter?.enabled)) break;
      // Removing rows shifts the live render boundary. Check newly exposed
      // neighbours before publishing any of these changes to the controller.
      let anchor = 0;
      const visible = live.filter((row, index) => {
        const next = changes.has(row) ? changes.get(row) : row;
        if (!next || hidesBanner(filter, next)) return false;
        if (index < liveAnchor) anchor++;
        return true;
      });
      pending = readingWindow(visible, anchor).window.filter(row => !checked.has(row));
    }
    return changes;
  }, [accountId, key, live, filter]);

  const refreshVisible = useCallback(async (rows: WeiboMessage[], signal: AbortSignal) => {
    if (!key) return;
    const changes = await readWindow(rows, signal, page ? undefined : live.indexOf(rows[Math.floor(rows.length / 2)]));
    if (signal.aborted || !changes.size) return;
    if (!page) reconcileSearchWindow(accountId, key, changes);
    else setPage(current => current === page ? { ...page, messages: applyChanges(page.messages, changes) } : current);
  }, [accountId, key, page, live, readWindow, reconcileSearchWindow]);

  const restoreWindow = useCallback(async (source: TimelinePage | null, id: string | null, signal: AbortSignal) => {
    const rows = source?.messages ?? live;
    const anchor = Math.max(0, id ? rows.findIndex(row => getMessageId(row) === id) : rows.length - 1);
    const { start, window } = readingWindow(rows, anchor);
    const changes = await readWindow(window, signal, source ? undefined : anchor);
    signal.throwIfAborted();
    const messages = applyChanges(window, changes);
    if (!source && key && changes.size) reconcileSearchWindow(accountId, key, changes);
    const checked = source && {
      messages,
      older: start && messages.length ? getMessageId(messages[0]) : source.older,
      newer: start + window.length < rows.length && messages.length ? getMessageId(messages[messages.length - 1]) : source.newer,
    };
    return { checked, messages, window, anchor: anchor - start };
  }, [accountId, key, live, readWindow, reconcileSearchWindow]);

  const visit = useCallback(async (id: string, origin?: ReadingPosition, signal?: AbortSignal,
    search?: { text: string; revision: string }) => {
    if (!key) return false;
    cancel();
    const task = new AbortController();
    request.current = task;
    const stop = () => task.abort();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      const index = (messages: WeiboMessage[], includeSummary = false) =>
        messages.findIndex(m => getMessageId(m) === id && (includeSummary || !m.summaryOnly));
      const localOnly = !!search;
      const inPage = page ? index(page.messages, localOnly) : -1;
      const inLive = index(live, localOnly);
      const needsWindow = inPage < 0 && (inLive < 0 || (inLive === 0 && hasOlder));
      let destination = inPage >= 0 ? page : null;
      let rows: WeiboMessage[] | undefined;
      if (needsWindow) {
        destination = await fetchTimeline(accountId, key, id, "around", task.signal, localOnly);
        // A deletion may commit before even the next search-panel check.
        if (search && destination && search.revision !== await fetchSearchRevision(accountId, key, task.signal)) {
          destination = (await restoreWindow(destination, id, task.signal)).checked;
        }
        rows = destination?.messages;
      } else if (localOnly) {
        const result = await restoreWindow(destination, id, task.signal);
        destination = result.checked;
        rows = result.messages;
      }
      if (task.signal.aborted || signal?.aborted) return false;
      if (localOnly || needsWindow) {
        const target = rows?.[index(rows, localOnly)];
        if (!target || (search && getMessageSearchText(target) !== search.text)) {
          if (inPage >= 0) setPage(destination);
          return false;
        }
      }
      if (origin) setStack(frames => [...frames, { page, position: origin }]);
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
  }, [accountId, key, live, page, hasOlder, cancel, latestId, restoreWindow]);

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
      setPage(current => current && { ...current, messages: mergeMessages(current.messages, result.messages),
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

  async function back(toLatest = false) {
    cancel();
    const frame: Frame | undefined = toLatest ? { page: null, position: { id: null } } : stack.at(-1);
    if (!frame) return;
    const task = new AbortController();
    request.current = task;
    try {
      let { page, position } = frame;
      if (searchTrip) {
        const { checked, messages, window, anchor } = await restoreWindow(page, position.id, task.signal);
        if (task.signal.aborted) return;
        if (toLatest) return position;
        page = checked;
        // Retain the first visible anchor, falling forward then backward if
        // it disappeared. Never temporarily reveal a newly hidden neighbour.
        const visible = new Set(messages.filter(row => !hidesBanner(filter, row)).map(getMessageId));
        const next = [...window.slice(anchor), ...window.slice(0, anchor).reverse()]
          .find(row => visible.has(getMessageId(row)));
        position = { ...position, id: next ? getMessageId(next) : null };
      }
      setStack(stack.slice(0, -1));
      setPage(page);
      return position;
    } catch {
      if (!task.signal.aborted) setReturnFailed(true);
    } finally {
      if (request.current === task) request.current = null;
    }
  }

  function latest() {
    cancel();
    setStack([]);
    setVisitedHead(undefined);
    setPage(null);
  }

  const hasArrivals = !!visitedHead && latestId !== visitedHead;
  const returnLabel = stack.length === 0 ? null : stack.at(-1)?.position.fromSearch ? "返回原位置" : "返回引用处";
  return { page, hasArrivals, visit, back, latest, returnLabel, returnFailed, searchTrip, refreshVisible,
    extend, loading, error, cancel };
}

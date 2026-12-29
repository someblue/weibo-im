import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { getMessageSearchText } from "@/domain/im/search";
import { areStructurallyEqual } from "@/domain/im/structural-equality";
import { canRevealMessage, hidesBanner, type BannerFilter } from "@/domain/im/banner-filter";
import { getBoundedMessageWindow, getMessageId, MESSAGE_RENDER_WINDOW_SIZE, mergeMessages } from "@/domain/im/message";
import type { WeiboMessage } from "@/types/im";
import { fetchSearchRevision, fetchTimeline, fetchTimelineWindow, type TimelinePage } from "./transport";

export interface ReadingPosition {
  /** Null when the entire starting window was filtered. */
  id: string | null;
  offset?: number;
  fromSearch?: boolean;
  endMessageId?: string | null;
  /** Only the mounted IDs, in reading order. Live refreshes can remove the anchor. */
  order?: string[];
}

type Frame = { page: TimelinePage | null; position: ReadingPosition };

type Changes = Map<WeiboMessage, WeiboMessage | null>;
export type ReconcileSearchWindow = (account: string, key: string, changes: Changes) => void;

function applyChanges(rows: WeiboMessage[], changes: Changes) {
  return changes.size ? rows.flatMap(row => changes.has(row) ? changes.get(row) ?? [] : row) : rows;
}

type ReturnTarget = "previous" | "latest";
type WindowTarget = Pick<ReadingPosition, "id" | "endMessageId" | "order"> & { revealId?: string };
export type WindowMove = "scroll-older" | "scroll-newer" | "show-newer";

export function timelineMessages(rows: WeiboMessage[], filter?: BannerFilter, revealId?: string) {
  return filter?.enabled ? rows.filter(row => !hidesBanner(filter, row) ||
    (!row.summaryOnly && revealId === getMessageId(row))) : rows;
}

// A short history is mounted in full, even if a saved end predates the
// latest row. Use the same rule for the pane and every validation pass.
export function timelineWindow(visible: WeiboMessage[], end: string | null) {
  return getBoundedMessageWindow(visible, visible.length <= MESSAGE_RENDER_WINDOW_SIZE ? null : end);
}

// Resolve the same visible rows and stable end ID that the pane will mount.
// A new jump centers its target. A return preserves the original window if
// it still contains the reading anchor. At equal distance favour the next row.
function readingWindow(rows: WeiboMessage[], changes: Changes, target: WindowTarget, filter?: BannerFilter) {
  const messages = applyChanges(rows, changes);
  const visible = timelineMessages(messages, filter, target.revealId);
  const resolve = (id: string | null, preferPrevious: boolean) => {
    if (!id || visible.some(row => getMessageId(row) === id)) return id;
    const ids = new Set(visible.map(getMessageId));
    const order = target.order ?? rows.map(getMessageId);
    const index = order.indexOf(id);
    if (index < 0) return null;
    for (let distance = 1; distance < order.length; distance++) {
      const step = preferPrevious ? -distance : distance;
      if (ids.has(order[index + step])) return order[index + step];
      if (ids.has(order[index - step])) return order[index - step];
    }
    return null;
  };
  const id = resolve(target.id, false);
  // Losing an explicit end must not switch a reader to the live tail.
  let endMessageId = target.endMessageId === undefined ? undefined : resolve(target.endMessageId, true);
  let window = timelineWindow(visible, endMessageId ?? null);
  if (id && (endMessageId === undefined || !window.messages.some(row => getMessageId(row) === id))) {
    const index = visible.findIndex(row => getMessageId(row) === id);
    const end = Math.max(MESSAGE_RENDER_WINDOW_SIZE - 1, index + Math.floor(MESSAGE_RENDER_WINDOW_SIZE / 2));
    endMessageId = end < visible.length ? getMessageId(visible[end]) : null;
    window = timelineWindow(visible, endMessageId);
  }
  // A temporary reveal ends synchronously on Escape. The filtered window
  // may then include a different boundary row, so validate both views.
  const revealed = target.revealId && window.messages.find(row =>
    getMessageId(row) === target.revealId && hidesBanner(filter, row));
  const filtered = revealed
    ? timelineWindow(visible.filter(row => row !== revealed), endMessageId ?? null).messages
    : [];
  return { messages, window: window.messages, filtered, id, endMessageId: endMessageId ?? null };
}

/** The tail remains owned by live sync. A reader can visit another continuous
 * interval without changing that tail, its cursor, or the search corpus. */
export function useTimeline(accountId: string, key: string | null, live: WeiboMessage[], hasOlder: boolean,
  reconcileSearchWindow: ReconcileSearchWindow, filter?: BannerFilter, verifyHistoryMoves = false, initialPage?: TimelinePage) {
  const [visitedHead, setVisitedHead] = useState<string | undefined>();
  const latestId = live.length ? getMessageId(live[live.length - 1]) : undefined;
  const [page, setPage] = useState<TimelinePage | null>(initialPage ?? null);
  const [stack, setStack] = useState<Frame[]>([]);
  // Popping the last frame still leaves unverified cached neighbours. This
  // pane is keyed by account and conversation, including after search closes.
  const [hasSearchVisit, setHasSearchVisit] = useState(false);
  // A changed re-entry revision invalidates unmounted neighbours too.
  // Validate them on demand using the same path as a search return.
  const verifyMoves = hasSearchVisit || verifyHistoryMoves;
  const [loading, setLoading] = useState<"older" | "newer" | null>(null);
  const [error, setError] = useState<"older" | "newer" | WindowMove | null>(null);
  const [failedReturn, setFailedReturn] = useState<ReturnTarget | null>(null);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);

  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setLoading(null);
    setError(null);
    setFailedReturn(null);
  }, []);

  // Recompute the destination after every projection. Deletion or filtering
  // can expose more rows, but no unverified row may enter the mounted window.
  const readWindow = useCallback(async (rows: WeiboMessage[], target: WindowTarget, signal: AbortSignal) => {
    const changes: Changes = new Map();
    const checked = new Set<string>();
    let revision: string | undefined;
    for (;;) {
      const plan = readingWindow(rows, changes, target, filter);
      const unverified = (row: WeiboMessage) => !checked.has(getMessageId(row));
      let pending = plan.window.filter(unverified);
      if (!pending.length) pending = plan.filtered.filter(unverified);
      if (!key || !pending.length) return { ...plan, changes };
      const fresh = await fetchTimelineWindow(accountId, key, pending.map(getMessageId), signal);
      signal.throwIfAborted();
      if (revision && revision !== fresh.revision) throw new Error("本地消息已更新，请重试");
      revision = fresh.revision;
      const byId = new Map(fresh.messages.map(row => [getMessageId(row), row]));
      for (const row of pending) {
        const id = getMessageId(row);
        checked.add(id);
        const next = byId.get(id);
        if (!areStructurallyEqual(row, next)) changes.set(row, next ?? null);
      }
    }
  }, [accountId, key, filter]);

  const refreshVisible = useCallback(async (endMessageId: string | null, revealId: string | undefined, signal: AbortSignal,
    commit?: (end: string | null, window: WeiboMessage[]) => void) => {
    if (!key) return;
    const plan = await readWindow(page?.messages ?? live, { id: null, endMessageId, revealId }, signal);
    const { changes, messages } = plan;
    if (signal.aborted) return;
    commit?.(plan.endMessageId, plan.window);
    if (!changes.size) return;
    if (!page) reconcileSearchWindow(accountId, key, changes);
    else setPage(current => current === page ? { ...page, messages } : current);
    return plan.endMessageId;
  }, [accountId, key, page, live, readWindow, reconcileSearchWindow]);

  // Buttons and scrolling must not mount the destination first and repair
  // it a frame later. Share cancellation with visits, returns and retries.
  const moveWindow = useCallback(async (move: WindowMove, end: string, revealId: string | undefined,
    commit: (end: string | null, window?: WeiboMessage[]) => void) => {
    if (!verifyMoves) return commit(end);
    if (request.current) return;
    const task = new AbortController();
    request.current = task;
    setError(null);
    try {
      await refreshVisible(end, revealId, task.signal, commit);
    } catch {
      if (!task.signal.aborted) setError(move);
    } finally {
      if (request.current === task) request.current = null;
    }
  }, [refreshVisible, verifyMoves]);

  const restoreWindow = useCallback(async (source: TimelinePage | null, target: WindowTarget, signal: AbortSignal) => {
    const { messages, window, changes, id, endMessageId } = await readWindow(source?.messages ?? live, target, signal);
    signal.throwIfAborted();
    if (!source && key && changes.size) reconcileSearchWindow(accountId, key, changes);
    return { checked: source && { ...source, messages }, window, id, endMessageId };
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
        messages.findIndex(m => getMessageId(m) === id && (includeSummary ? canRevealMessage(filter, m) : !m.summaryOnly));
      const localOnly = !!search;
      const inPage = page ? index(page.messages, localOnly) : -1;
      const inLive = index(live, localOnly);
      const needsWindow = inPage < 0 && (inLive < 0 || (inLive === 0 && hasOlder));
      let destination = inPage >= 0 ? page : null;
      let rows: WeiboMessage[] | undefined;
      let endMessageId: string | null = null;
      const target = { id, revealId: id };
      if (needsWindow) {
        destination = await fetchTimeline(accountId, key, id, "around", task.signal, localOnly);
        // A deletion may commit before even the next search-panel check.
        if (search && destination && search.revision !== await fetchSearchRevision(accountId, key, task.signal)) {
          destination = (await restoreWindow(destination, target, task.signal)).checked;
        }
        rows = destination?.messages;
      } else if (localOnly) {
        const result = await restoreWindow(destination, target, task.signal);
        endMessageId = result.endMessageId;
        destination = result.checked;
        rows = result.window;
      }
      if (task.signal.aborted || signal?.aborted) return false;
      if (localOnly || needsWindow) {
        const target = rows?.[index(rows, localOnly)];
        if (!target || (search && getMessageSearchText(target) !== search.text)) {
          if (inPage >= 0) setPage(destination);
          return false;
        }
      }
      if (search) setHasSearchVisit(true);
      if (origin) setStack(frames => [...frames, { page, position: origin }]);
      setPage(destination);
      setVisitedHead(latestId);
      return { endMessageId };
    } catch (error) {
      if (task.signal.aborted) return false;
      throw error;
    } finally {
      signal?.removeEventListener("abort", stop);
      if (request.current === task) request.current = null;
    }
  }, [accountId, key, live, page, hasOlder, cancel, latestId, restoreWindow, filter]);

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

  async function back(target: ReturnTarget = "previous") {
    cancel();
    const toLatest = target === "latest";
    const frame: Frame | undefined = toLatest ? { page: null, position: { id: null } } : stack.at(-1);
    if (!frame) return;
    const task = new AbortController();
    request.current = task;
    try {
      let { page, position } = frame;
      if (verifyMoves) {
        const restored = await restoreWindow(page, position, task.signal);
        if (task.signal.aborted) return;
        if (toLatest) return position;
        page = restored.checked;
        position = { ...position, id: restored.id, endMessageId: restored.endMessageId };
      }
      setStack(stack.slice(0, -1));
      setPage(page);
      return position;
    } catch {
      if (!task.signal.aborted) setFailedReturn(target);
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
  return { page, hasArrivals, visit, back, latest, returnLabel, failedReturn, verifyMoves, refreshVisible,
    extend, moveWindow, loading, error, cancel };
}

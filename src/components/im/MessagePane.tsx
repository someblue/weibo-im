"use client";

import React, {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  ArrowDown,
  Bell,
  BellOff,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Search,
  Volume2,
} from "lucide-react";
import type { RecallAction, RecallStatus } from "@/domain/im/recall";
import type { ReactToMessage } from "@/domain/im/group-reactions";
import type { DesktopGroupReminder } from "@/types/im";
import type { PollGap } from "@/types/api";
import { ContextMenu } from "@base-ui/react/context-menu";
import { watchScale } from "@/client/im/display-scale";
import { menuItemStyle } from "./MessageActionMenu";
import { TextActionMenu } from "./TextActionMenu";
import { GroupSettings, type GroupSettingsActions } from "./GroupSettings";
import { filterableBanner, hidesBanner, type BannerFilter } from "@/domain/im/banner-filter";
import { desktopReminderDraft } from "@/domain/im/group-notifications";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { HISTORY_LOG_LEVEL, useHistoryTrace, type HistoryLogLevel } from "./useHistoryTrace";
import { Spinner } from "@/components/ui/spinner";
import {
  getMessageId,
  getMessageSenderId,
  getMessageSenderName,
  isMessageMention,
  MESSAGE_RENDER_WINDOW_SIZE,
} from "@/domain/im/message";
import { useConversationImages } from "@/client/im/useConversationImages";
import { useConversationSearch } from "@/client/im/useConversationSearch";
import { cn, dayKeyOf, formatDayLabel } from "@/lib/utils";
import { WeiboContact, WeiboMessage } from "@/types/im";
import { ImageViewerModal } from "./ImageViewerModal";
import { MessageAttachmentConversation, MessageImageAccount, MessageImagesVisible } from "@/client/im/message-image";
import { DownloadScope } from "@/client/im/attachment-download";
import {
  MessageBubble,
  MessageNotice,
  type CurrentUserSummary,
  type MessagePresentation,
} from "./MessageBubble";
import type { SearchFilter } from "@/types/api";
import { SearchPortal } from "./SearchSlot";
import { MessageSearch } from "./MessageSearch";
import { timelineMessages, timelineWindow, useTimeline, type ReconcileSearchWindow, type WindowMove } from "@/client/im/useTimeline";
import { QuoteFeedback, useQuoteLookup, type LocateQuote } from "./QuoteLookup";
import { WeiboAvatar } from "./WeiboAvatar";
import { messageDomId, openingUnreadIndex, resolveMessageKind } from "./message-presentation";

/**
 * The conversation pane: header, banners, bulletin, the message stream and the footer.
 *
 * Rows are drawn by `MessageBubble` / `MessageNotice` and bodies by `MessageSegments`; search lives
 * in `MessageSearch`. What is left here is composition plus the two things that genuinely belong to
 * the scroll container — where it is parked (unread divider, jump-to-match, stick-to-bottom) and
 * how much history it has to search over.
 */

/** How long a jumped-to row stays tinted before the bubble's own transition fades it back. */
const JUMP_FLASH_MS = 1600;
/** A small lead time prevents a reader from visibly hitting the hard edge before the next page starts. */
const NEWER_LOAD_THRESHOLD_PX = 96;
const MAX_UNATTENDED_PAGES = 4;
const HISTORY_SCROLL_DIAGNOSTIC_FLAG = "weibo-im:history-scroll-diagnostic";
const HISTORY_SCROLL_DIAGNOSTIC_LIMIT = 2000;

type HistoryScrollDiagnosticValue = string | number | boolean | null;

interface HistoryScrollDiagnosticEntry {
  sequence: number;
  elapsedMs: number;
  event: string;
  messagesLength: number;
  renderedStart: number;
  renderedEnd: number;
  loading: boolean;
  loadingHistory: boolean;
  pinnedToBottom: boolean;
  historyAdjustmentPending: boolean;
  scrollTop: number | null;
  scrollHeight: number | null;
  clientHeight: number | null;
  details?: Record<string, HistoryScrollDiagnosticValue>;
}

interface HistoryScrollDiagnosticContext {
  messagesLength: number;
  renderedStart: number;
  renderedEnd: number;
  loading: boolean;
  loadingHistory: boolean;
}

interface ReadingFocus {
  destination: "message" | "quote" | "latest";
  source: HTMLButtonElement;
  signal?: AbortSignal;
}

interface ScrollTarget {
  id: string;
  flashId?: string;
  focus?: ReadingFocus;
  offset?: number;
  block: ScrollLogicalPosition;
  behavior?: ScrollBehavior;
  reason: string;
}

function focusReadingTarget(container: HTMLElement, element: HTMLElement, focus: ReadingFocus) {
  // A history swap or the disappearance of a floating button can remove the
  // source before layout. Never replace focus the reader has given elsewhere.
  const { source, signal, destination } = focus;
  if (signal?.aborted || document.activeElement !== (source.isConnected ? source : document.body)) return;
  let row: Element | undefined = element;
  if (destination === "latest") {
    const rows = container.querySelectorAll("[data-message-kind]");
    row = rows[rows.length - 1];
  }
  if (!row) return;
  const quote = destination === "quote" ? row.querySelector<HTMLElement>('[data-slot="message-quote"]') : null;
  const body = row.querySelector<HTMLElement>('[data-slot="message-bubble"]');
  // Recalled messages and notices use the enclosing context menu trigger.
  (quote ?? body ?? row.closest<HTMLElement>('[tabindex="0"]'))?.focus({ preventScroll: true });
}

interface PendingScrollTarget extends ScrollTarget {
  conversationKey: string;
  generation: number;
}

interface BackfillAnchorProps {
  revision: number;
  messages: WeiboMessage[];
  capture: (arrival: boolean) => ScrollTarget | null;
  onArrival: () => void;
  restore: (target: ScrollTarget) => void;
}

// Poll recovery can insert into the middle of the rendered list without a
// preceding input event. Read the old DOM immediately before React mutates it.
class BackfillAnchor extends React.Component<BackfillAnchorProps> {
  getSnapshotBeforeUpdate(previous: BackfillAnchorProps) {
    const latest = this.props.messages.at(-1);
    const latestId = latest && getMessageId(latest);
    // Removing the old tail can expose an existing row. Only a new tail is an arrival.
    const arrival = !!latestId && latest !== previous.messages.at(-1) &&
      !previous.messages.some(row => getMessageId(row) === latestId);
    const target = this.props.revision > previous.revision ? this.props.capture(arrival) : null;
    return { target, arrival };
  }

  componentDidUpdate(_previous: BackfillAnchorProps, _state: unknown,
    { target, arrival }: { target: ScrollTarget | null; arrival: boolean }) {
    if (arrival) this.props.onArrival();
    if (target) this.props.restore(target);
  }

  render() { return null; }
}

function bubbleOrRow(row: HTMLElement) {
  return row.querySelector<HTMLElement>('[data-slot="message-bubble"]') ?? row;
}

interface MessagePaneProps {
  searchOpen: boolean;
  setSearchOpen: (open: boolean) => void;
  recalls?: Record<string, RecallStatus>;
  onRecall: RecallAction;
  onReply: (message: WeiboMessage) => void;
  onLike?: ReactToMessage;
  locateQuote: LocateQuote;
  reconcileSearchWindow: ReconcileSearchWindow;
  accountId: string;
  contact: WeiboContact | null;
  conversationKey: string | null;
  messages: WeiboMessage[];
  verifyHistoryMoves?: boolean;
  loading: boolean;
  loadingHistory: boolean;
  hasMoreHistory: boolean;
  nextCursor: string | null;
  error: string | null;
  historyError?: string;
  pollGap?: PollGap;
  retryingGap?: boolean;
  onRetryGap: () => void;
  backfillRevision?: number;
  readState: "idle" | "pending" | "acknowledged" | "error";
  readError: string | null;
  initialUnreadCount: number;
  openingLatestId: string | null;
  onLoadHistory: (mounted: WeiboMessage[]) => void;
  onSaveDesktopReminder: (accountId: string, id: string, rule: DesktopGroupReminder) => void;
  onBannerFilterSaved: (accountId: string, id: string, filter: BannerFilter) => void;
  onToggleMute: (conversationKey: string, muted?: boolean, setting?: string) => void;
  onMarkRead: (manual: boolean) => void;
  readBlockedReason: string | null;
  onRetryMessages: () => void;
  jumpToMessageId?: string;
  favoritePage?: {id:string; page:import("@/client/im/transport").TimelinePage};
  favoriteBar?: React.ReactNode;
  endFavorite?: () => void;
  stars?: Set<string>;
  changeFavorite?: (key:string,id:string,active:boolean)=>void;
  onMessageJump?: () => void;
  currentUser?: CurrentUserSummary | null;
  /** A search-driven backward extension is paging right now (`ConversationViewState`). */
  searchExtending?: boolean;
  /** Why the last extension stopped early; the pages fetched before it are kept. */
  searchExtendError?: string | null;
}

export const MessagePane = React.memo(function MessagePane({
  searchOpen, setSearchOpen, recalls, onRecall, onReply, onLike, locateQuote, reconcileSearchWindow,
  accountId,
  contact,
  conversationKey,
  messages: live,
  verifyHistoryMoves,
  loading,
  loadingHistory: tailLoading,
  hasMoreHistory: tailHasOlder,
  nextCursor: tailCursor,
  error: latestError,
  historyError,
  pollGap,
  retryingGap,
  onRetryGap,
  backfillRevision = 0,
  readState,
  readError,
  initialUnreadCount,
  openingLatestId,
  onLoadHistory: loadTailHistory,
  onToggleMute,
  onSaveDesktopReminder,
  onBannerFilterSaved,
  onMarkRead,
  readBlockedReason,
  onRetryMessages,
  jumpToMessageId,
  onMessageJump, favoritePage, favoriteBar, endFavorite, stars, changeFavorite,
  currentUser,
  searchExtending = false,
}: MessagePaneProps) {
  const filter = contact?.user.type === 2 ? contact.bannerFilter : undefined;
  const timeline = useTimeline(accountId, conversationKey, live, tailHasOlder, reconcileSearchWindow, filter, verifyHistoryMoves, favoritePage?.page);
  const { page, extend, visit, moveWindow } = timeline;
  const error = latestError ?? (page ? null : historyError);
  const recall = useCallback((id: string, refresh: boolean) => {
    if (conversationKey) onRecall(accountId, conversationKey, id, refresh);
  }, [accountId, conversationKey, onRecall]);
  const history = useMemo(() => {
    if (!page || !recalls) return page?.messages ?? live;
    return page.messages.map(row => {
      const result = recalls[getMessageId(row)];
      return result?.state === "confirmed" && !row.hasRecallArchive ? result.message : row;
    });
  }, [page, live, recalls]);
  const loadingHistory = page ? !!timeline.loading : tailLoading;
  const nextCursor = page ? page.older : tailCursor;
  const hasMoreHistory = page ? !!page.older : tailHasOlder;
  const [bulletinExpanded, setBulletinExpanded] = useState<boolean>(false);
  const [showScrollBottom, setShowScrollBottom] = useState<boolean>(false);
  const [dismissedJumpKey, setDismissedJumpKey] = useState<string | null>(null);
  const scope = JSON.stringify([accountId, conversationKey]);
  const settings = useRef<GroupSettingsActions>(null);
  const [reveal, setReveal] = useState<{
    scope: string; id: string; reason: string; offset?: number; focus?: ReadingFocus;
  } | null>(null);
  const positionedReveal = useRef<typeof reveal>(null);
  const revealId = reveal?.scope === scope ? reveal.id : undefined;
  const messages = useMemo(() => timelineMessages(history, filter, revealId), [filter, history, revealId]);
  const viewer = useConversationImages(accountId, conversationKey, messages,
    hasMoreHistory ? nextCursor : null, loading || loadingHistory || searchExtending);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selection,setSelection] = useState<SearchFilter>();
  const term = selection?.kind === "media" ? "" : searchQuery;
  const filterKey = JSON.stringify([filter,selection]);
  const search = useConversationSearch(accountId, conversationKey, searchOpen, term, filterKey, selection);
  const { refresh: refreshSearch } = search;
  const searchScroll = useRef<{ id: string; offset: number } | null>(null);
  const searchJump = useRef<AbortController | null>(null);
  // A background revision can change a neighbour while a jump is in flight.
  // visit rechecks the window and the selected text before it commits.
  useLayoutEffect(() => () => searchJump.current?.abort(), [scope, filterKey]);
  const [activeMatchId, setActiveMatchId] = useState<string>();
  const [flashedMessageId, setFlashedMessageId] = useState<string | null>(null);
  const [historyDiagnosticPanelOpen, setHistoryDiagnosticPanelOpen] = useState(false);
  const [historyDiagnosticExport, setHistoryDiagnosticExport] = useState("");
  const [historyDiagnosticStatus, setHistoryDiagnosticStatus] = useState("");
  const [renderWindowState, setRenderWindowState] = useState<{
    conversationKey: string | null;
    endMessageId: string | null;
  }>({ conversationKey: null, endMessageId: null });

  const paneRef = useRef<HTMLElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const streamContainerRef = useRef<HTMLDivElement>(null);
  const unreadDividerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  const flashTimerRef = useRef<number | null>(null);
  // A navigation may remount images and cards whose size settles after paint.
  // Only that explicit destination owns the viewport, until the next user input.
  const destination = useRef<{ observer: ResizeObserver; anchor: HTMLElement | null; followOnArrival?: boolean } | null>(null);
  const releaseDestination = useCallback(() => {
    destination.current?.observer.disconnect();
    destination.current = null;
  }, []);
  useLayoutEffect(() => releaseDestination, [releaseDestination]);
  const pendingScrollTargetRef = useRef<PendingScrollTarget | null>(null);
  const pinnedToBottomRef = useRef(true);
  const quoteReasonOpen = useRef(false);
  const positionedConversationRef = useRef<string | null>(null);
  const historyAdjustmentRef = useRef<{
    anchorId: string;
    top: number;
    previousLength: number;
    previousFirstId: string;
    conversationKey: string | null;
    source: "page" | "window";
  } | null>(null);
  // Demand belongs to a reading gesture, not to a particular mounted row.
  const olderDemand = useRef({ active: false, requested: "", unattended: 0, anchorId: "" });
  const [showLoadingHistory, setShowLoadingHistory] = useState(false);
  const previousScrollTopRef = useRef<number | null>(null);
  const historyWheelDirectionRef = useRef<"up" | "down" | null>(null);
  const scrollIntentGenerationRef = useRef(0);
  const scrollIntentConversationRef = useRef<string | null>(null);
  const [logLevel, setLogLevel] = useState<HistoryLogLevel>(HISTORY_LOG_LEVEL.info);
  const logLevelRef = useRef<HistoryLogLevel>(HISTORY_LOG_LEVEL.info);
  const historyDiagnosticEntriesRef = useRef<HistoryScrollDiagnosticEntry[]>([]);
  const historyDiagnosticSequenceRef = useRef(0);
  const historyDiagnosticStartedAtRef = useRef(0);
  const historyDiagnosticContextRef = useRef<HistoryScrollDiagnosticContext>({
    messagesLength: 0,
    renderedStart: 0,
    renderedEnd: 0,
    loading: false,
    loadingHistory: false,
  });

  const stopHistoryAdjustment = useCallback(() => {
    historyAdjustmentRef.current = null;
  }, []);

  const currentUnreadCount = contact?.unread_count || 0;
  const knownMentionNames = useMemo(() => {
    const names = new Set(messages.map(getMessageSenderName).filter(Boolean));
    return [...names].sort((first, second) => second.length - first.length);
  }, [messages]);
  const hasUnreadAtOpen = !page && initialUnreadCount > 0;
  const unreadBoundaryIndex = useMemo(
    () => {
      if (!filter?.enabled) return openingUnreadIndex(messages, openingLatestId, initialUnreadCount);
      const end = history.findIndex(m => getMessageId(m) === openingLatestId);
      if (end < 0) return -1;
      const eligible = history.slice(0, end + 1).filter(m => !hidesBanner(filter, m));
      const start = openingUnreadIndex(eligible, eligible.length ? getMessageId(eligible[eligible.length - 1]) : null, initialUnreadCount);
      return start < 0 ? -1 : messages.indexOf(eligible[start]);
    },
    [messages, history, filter, openingLatestId, initialUnreadCount]
  );
  const isJumpPillVisible =
    hasUnreadAtOpen &&
    dismissedJumpKey !== conversationKey &&
    messages.length > 0;

  const highlightQuery = searchOpen && search.page ? term.trim() : undefined;
  const renderEndMessageId = renderWindowState.conversationKey === conversationKey
    ? renderWindowState.endMessageId
    : null;
  // A prepend must expose older rows without evicting the reader's anchor. A stable end id
  // alone does the opposite at capacity: all newly fetched rows remain outside the DOM.
  const adjustment = historyAdjustmentRef.current;
  const historyPrepended = adjustment?.source === "page" &&
    adjustment.conversationKey === conversationKey && messages.length > adjustment.previousLength &&
    getMessageId(messages[0]) !== adjustment.previousFirstId;
  const historyAppended = page && adjustment?.source === "page" && messages.length > adjustment.previousLength && !historyPrepended;
  const anchorIndex = historyPrepended
    ? messages.findIndex(message => getMessageId(message) === adjustment.anchorId) : -1;
  const historyEndId = anchorIndex >= 0
    ? getMessageId(messages[Math.min(messages.length - 1,
      Math.max(MESSAGE_RENDER_WINDOW_SIZE - 1, anchorIndex + Math.floor(MESSAGE_RENDER_WINDOW_SIZE / 2)))])
    : null;
  const renderedWindow = useMemo(
    () => timelineWindow(messages, historyEndId ?? renderEndMessageId),
    [messages, historyEndId, renderEndMessageId]
  );
  const refreshVisible = useEffectEvent(async (signal: AbortSignal) => {
    const end = historyEndId ?? renderEndMessageId;
    const next = await timeline.refreshVisible(end, revealId, signal);
    if (signal.aborted || next === undefined || next === end) return;
    setRenderWindowState(current => current.conversationKey === conversationKey && current.endMessageId === end
      ? { conversationKey, endMessageId: next } : current);
  });
  const observedRevision = useRef<string | undefined>(undefined);
  const revision = search.page?.revision;
  useEffect(() => {
    if (!revision || observedRevision.current === revision) return;
    if (!observedRevision.current) {
      observedRevision.current = revision;
      return;
    }
    const task = new AbortController();
    let retry: number | undefined;
    const update = async () => {
      try {
        await refreshVisible(task.signal);
        if (!task.signal.aborted) observedRevision.current = revision;
      } catch {
        if (!task.signal.aborted) retry = window.setTimeout(update, 1000);
      }
    };
    void update();
    return () => {
      window.clearTimeout(retry);
      task.abort();
    };
  }, [revision]);
  const hasUnread = currentUnreadCount > 0 || !!contact?.hasMention;
  const readHintId = React.useId();
  const readHint = readBlockedReason || (loading ? "正在加载会话，暂时无法标为已读。" :
    latestError ? "消息加载失败，请重试加载后再标为已读。" :
    !renderedWindow.messages.length ? "暂无可显示的消息，暂时无法标为已读。" : null);

  useEffect(() => {
    if (!hasUnread || readHint || readError || readState === "pending" || page) return;
    // A recovered head can be below a long archive. Observe the latest body,
    // not whichever older row happens to intersect the viewport.
    const latest = messages.at(-1);
    const stream = streamContainerRef.current;
    if (!stream || !latest || latest.summaryOnly || renderedWindow.end !== messages.length) return;
    const row = document.getElementById(messageDomId(getMessageId(latest)));
    if (!row || !stream.contains(row)) return;
    const body = row.querySelector('[data-slot="message-bubble"] [data-slot="message-text"]') ??
      row.querySelector('[data-slot="message-bubble"]') ?? row;
    let frame = 0;
    let uncover: MutationObserver | undefined;
    const recheck = () => {
      uncover?.disconnect();
      observer.unobserve(body);
      observer.observe(body);
    };
    const observer = new IntersectionObserver(entries => {
      const entry = entries.at(-1);
      uncover?.disconnect();
      cancelAnimationFrame(frame);
      if (!entry?.isIntersecting || !entry.intersectionRect.height || !entry.intersectionRect.width) return;
      frame = requestAnimationFrame(() => {
        if (!stream.contains(body)) return;
        // A visible window may be behind another app when the overlay closes.
        // On return, measure again instead of replaying a stale read.
        if (!document.hasFocus()) {
          window.addEventListener("focus", recheck, { once: true });
          return;
        }
        const bounds = stream.getBoundingClientRect();
        const rect = body.getBoundingClientRect();
        // Intersection alone also accepts a body hidden behind an opaque control.
        const left = Math.max(rect.left, bounds.left, 0);
        const right = Math.min(rect.right, bounds.right, window.innerWidth);
        const top = Math.max(rect.top, bounds.top, 0);
        const bottom = Math.min(rect.bottom, bounds.bottom, window.innerHeight);
        if (right <= left || bottom <= top) return;
        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        if (body.contains(hit)) return onMarkRead(false);

        // Base UI overlays can cover a body without changing its intersection.
        // Recheck the actual hit after removal, since another layer may still be in front.
        const portal = hit?.closest('[data-slot="dialog-portal"], [data-base-ui-portal]');
        if (!portal?.parentNode) return;
        uncover = new MutationObserver(() => {
          if (hit?.isConnected && !hit.closest("[hidden]")) return;
          recheck();
        });
        uncover.observe(portal.parentNode, { childList: true });
        // Select keeps its portal but removes the backdrop and hides the listbox.
        uncover.observe(portal, { childList: true });
      });
    }, { root: stream, threshold: [0, 0.000001] });
    observer.observe(body);
    return () => {
      window.removeEventListener("focus", recheck);
      uncover?.disconnect();
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [hasUnread, readHint, readError, readState, page, messages, renderedWindow.end, onMarkRead]);
  historyDiagnosticContextRef.current = {
    messagesLength: messages.length,
    renderedStart: renderedWindow.start,
    renderedEnd: renderedWindow.end,
    loading,
    loadingHistory,
  };

  const recordHistoryScrollDiagnostic = useCallback((
    event: string,
    details?: Record<string, HistoryScrollDiagnosticValue>
  ) => {
    if (logLevelRef.current < HISTORY_LOG_LEVEL.debug) return;
    if (logLevelRef.current < HISTORY_LOG_LEVEL.trace && (event === "wheel" || event === "scroll")) return;
    const container = streamContainerRef.current;
    const context = historyDiagnosticContextRef.current;
    const rounded = (value: number) => Math.round(value * 100) / 100;
    const entry: HistoryScrollDiagnosticEntry = {
      sequence: historyDiagnosticSequenceRef.current + 1,
      elapsedMs: rounded(performance.now() - historyDiagnosticStartedAtRef.current),
      event,
      messagesLength: context.messagesLength,
      renderedStart: context.renderedStart,
      renderedEnd: context.renderedEnd,
      loading: context.loading,
      loadingHistory: context.loadingHistory,
      pinnedToBottom: pinnedToBottomRef.current,
      historyAdjustmentPending: historyAdjustmentRef.current !== null,
      scrollTop: container ? rounded(container.scrollTop) : null,
      scrollHeight: container ? rounded(container.scrollHeight) : null,
      clientHeight: container ? rounded(container.clientHeight) : null,
      ...(details ? { details } : {}),
    };
    historyDiagnosticSequenceRef.current = entry.sequence;
    const entries = historyDiagnosticEntriesRef.current;
    entries.push(entry);
    if (entries.length > HISTORY_SCROLL_DIAGNOSTIC_LIMIT) entries.shift();
  }, []);

  useHistoryTrace(logLevel, streamContainerRef, !!contact && !!conversationKey && !(loading && !messages.length),
    recordHistoryScrollDiagnostic);

  const captureReadingAnchor = useCallback((source: "page" | "window", preferredId?: string) => {
    const container = streamContainerRef.current;
    if (!container) return;
    const bounds = container.getBoundingClientRect();
    // The first intersecting row may be taller than the viewport: retain its negative offset.
    const intersects = (row: HTMLElement) => {
      const rect = row.getBoundingClientRect();
      return rect.bottom > bounds.top && rect.top < bounds.bottom;
    };
    // A short prepend can expose another row above the original. Its sender
    // header may disappear on the next prepend, so keep the same reader's row.
    const preferred = preferredId && document.getElementById(messageDomId(preferredId));
    const anchor = preferred && container.contains(preferred) && intersects(preferred)
      ? preferred : Array.from(container.querySelectorAll<HTMLElement>("[data-message-kind]")).find(intersects);
    const message = renderedWindow.messages.find(item => messageDomId(getMessageId(item)) === anchor?.id);
    if (anchor && message) {
      historyAdjustmentRef.current = {
        anchorId: getMessageId(message),
        top: anchor.getBoundingClientRect().top - bounds.top,
        previousLength: messages.length,
        previousFirstId: getMessageId(messages[0]),
        conversationKey,
        source,
      };
    }
  }, [conversationKey, messages, renderedWindow.messages]);

  const writeScrollTop = useCallback((top: number, reason: string) => {
    const container = streamContainerRef.current;
    if (!container) return;
    recordHistoryScrollDiagnostic("scroll-write", { reason, method: "scrollTop", behavior: "auto" });
    container.scrollTop = Math.max(0, Math.min(top, container.scrollHeight - container.clientHeight));
    // A compensation is not an upward gesture and must not cause another history request.
    previousScrollTopRef.current = container.scrollTop;
  }, [recordHistoryScrollDiagnostic]);

  const applyScrollTarget = useCallback((target: ScrollTarget) => {
    const container = streamContainerRef.current;
    const element = document.getElementById(target.id);
    if (!container || !element || !container.contains(element)) return false;
    const position = () => {
      if (!container.contains(element)) return;
      const rect = (target.reason === "poll-backfill" ? bubbleOrRow(element) : element).getBoundingClientRect();
      const offset = target.offset ?? (target.block === "center" ? Math.max(0, (container.clientHeight - rect.height) / 2)
        : target.block === "end" ? container.clientHeight - rect.height : 0);
      const delta = target.reason === "explicit-bottom" ? container.scrollHeight - container.clientHeight - container.scrollTop
        : rect.top - container.getBoundingClientRect().top - container.clientTop - offset;
      if (Math.abs(delta) >= 1) writeScrollTop(container.scrollTop + delta, target.reason);
    };
    releaseDestination();
    position();
    if (target.focus) focusReadingTarget(container, element, target.focus);
    if ((target.flashId && !loadingHistory && !searchExtending) || target.reason === "explicit-bottom" ||
        target.reason === "poll-backfill") {
      const observer = new ResizeObserver(() => {
        if (destination.current?.observer === observer) position();
      });
      destination.current = { observer, anchor: target.reason === "explicit-bottom" ? null : element };
      observer.observe(container);
      for (const child of Array.from(container.children)) observer.observe(child, { box: "border-box" });
    }
    if (target.flashId) {
      setFlashedMessageId(target.flashId);
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = window.setTimeout(() => {
        setFlashedMessageId(null);
        flashTimerRef.current = null;
      }, JUMP_FLASH_MS);
    }
    // Navigation replaces the old transaction's anchor with the newly chosen reading position.
    // Future page commits preserve that position, never the pre-navigation request location.
    if (loadingHistory || searchExtending) captureReadingAnchor("page");
    return true;
  }, [captureReadingAnchor, loadingHistory, searchExtending, writeScrollTop, releaseDestination]);

  const setPinnedToBottom = useCallback((next: boolean, reason: string) => {
    // A scroll event queued before the modal opened must not re-enable auto-follow.
    if (next && quoteReasonOpen.current) return;
    const previous = pinnedToBottomRef.current;
    pinnedToBottomRef.current = next;
    recordHistoryScrollDiagnostic("pinned-update", { reason, previous, next });
  }, [recordHistoryScrollDiagnostic]);

  useLayoutEffect(() => watchScale(() => {
    const container = streamContainerRef.current;
    if (!container) return;
    if (container.scrollHeight - container.scrollTop - container.clientHeight <= 1 &&
        renderedWindow.end === messages.length) {
      return () => {
        setPinnedToBottom(true, "display-scale");
        applyScrollTarget({ id: "messages-end", block: "end", reason: "explicit-bottom" });
      };
    }
    const bounds = container.getBoundingClientRect();
    for (const row of container.querySelectorAll<HTMLElement>("[data-message-kind]")) {
      const bubble = bubbleOrRow(row);
      const rect = bubble.getBoundingClientRect();
      if (rect.bottom <= bounds.top) continue;
      if (rect.top >= bounds.bottom) break;
      const offset = rect.top - bounds.top;
      return () => {
        // For a long paragraph, retain the fraction already read as it rewraps.
        const nextHeight = bubble.getBoundingClientRect().height;
        setPinnedToBottom(false, "display-scale");
        applyScrollTarget({ id: row.id, block: "start", reason: "poll-backfill",
          offset: offset < 0 && rect.height ? offset * nextHeight / rect.height : offset });
      };
    }
  }), [applyScrollTarget, messages.length, renderedWindow.end, setPinnedToBottom]);

  const advanceScrollIntent = useCallback((reason: string) => {
    releaseDestination();
    const pending = pendingScrollTargetRef.current;
    if (reason !== "wheel-up" && reason !== "wheel-down") stopHistoryAdjustment();
    if (reason !== "wheel-up" && reason !== "history-request") {
      olderDemand.current.active = false;
      if (reason !== "wheel-down") olderDemand.current.requested = "";
    }
    scrollIntentGenerationRef.current += 1;
    pendingScrollTargetRef.current = null;
    recordHistoryScrollDiagnostic("scroll-intent-advanced", {
      reason,
      generation: scrollIntentGenerationRef.current,
      cancelledPending: Boolean(pending),
      cancelledReason: pending?.reason ?? null,
    });
  }, [recordHistoryScrollDiagnostic, stopHistoryAdjustment, releaseDestination]);

  const queueScrollTarget = useCallback((target: ScrollTarget) => {
    if (!conversationKey) return;
    pendingScrollTargetRef.current = {
      ...target,
      conversationKey,
      generation: scrollIntentGenerationRef.current,
    };
    recordHistoryScrollDiagnostic("scroll-write-deferred", {
      reason: target.reason,
      method: "scrollTop",
      block: target.block,
      behavior: target.behavior ?? "auto",
      generation: scrollIntentGenerationRef.current,
    });
  }, [conversationKey, recordHistoryScrollDiagnostic]);

  const startHistoryScrollDiagnostic = useCallback((trigger: string, level: HistoryLogLevel = HISTORY_LOG_LEVEL.trace) => {
    historyDiagnosticEntriesRef.current = [];
    historyDiagnosticSequenceRef.current = 0;
    historyDiagnosticStartedAtRef.current = performance.now();
    logLevelRef.current = level;
    setLogLevel(level);
    window.sessionStorage.setItem(HISTORY_SCROLL_DIAGNOSTIC_FLAG, String(level));
    setHistoryDiagnosticExport("");
    setHistoryDiagnosticStatus("诊断已开启；复现后生成只读快照");
    setHistoryDiagnosticPanelOpen(true);
    recordHistoryScrollDiagnostic("diagnostic-enabled", { trigger, level });
  }, [recordHistoryScrollDiagnostic]);

  // Capture initial positioning, which also runs before the first paint.
  useLayoutEffect(() => {
    const flag = window.sessionStorage.getItem(HISTORY_SCROLL_DIAGNOSTIC_FLAG);
    if ((flag === "1" || flag === "7" || flag === "8") && logLevelRef.current === HISTORY_LOG_LEVEL.info) {
      startHistoryScrollDiagnostic("session-flag", flag === "7" ? HISTORY_LOG_LEVEL.debug : HISTORY_LOG_LEVEL.trace);
    }
  }, [startHistoryScrollDiagnostic]);

  useEffect(() => {
    const handleDiagnosticShortcut = (event: KeyboardEvent) => {
      if (document.querySelector("[data-fullscreen]")) return;
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== "d") {
        return;
      }
      event.preventDefault();
      if (logLevelRef.current === HISTORY_LOG_LEVEL.info) {
        startHistoryScrollDiagnostic("keyboard");
        return;
      }
      recordHistoryScrollDiagnostic("panel-shortcut");
      setHistoryDiagnosticPanelOpen(open => !open);
    };
    window.addEventListener("keydown", handleDiagnosticShortcut);
    return () => window.removeEventListener("keydown", handleDiagnosticShortcut);
  }, [startHistoryScrollDiagnostic, recordHistoryScrollDiagnostic]);

  const setWindowEnd = useCallback((endIndex: number) => {
    if (!conversationKey || messages.length === 0) return;
    const clampedEnd = Math.max(0, Math.min(messages.length - 1, endIndex));
    const endMessageId = getMessageId(messages[clampedEnd]);
    setRenderWindowState(previous =>
      previous.conversationKey === conversationKey && previous.endMessageId === endMessageId
        ? previous
        : { conversationKey, endMessageId }
    );
  }, [conversationKey, messages]);

  const focusMessageIndex = useCallback((index: number, target: ScrollTarget) => {
    if (applyScrollTarget(target)) {
      setPinnedToBottom(false, `${target.reason}:focus-existing`);
      return;
    }
    const centeredEnd = Math.min(
      messages.length - 1,
      Math.max(0, index) + Math.floor(MESSAGE_RENDER_WINDOW_SIZE / 2)
    );
    queueScrollTarget(target);
    setPinnedToBottom(false, `${target.reason}:focus-deferred`);
    setWindowEnd(centeredEnd);
  }, [
    applyScrollTarget,
    messages.length,
    queueScrollTarget,
    setPinnedToBottom,
    setWindowEnd,
  ]);

  const captureBackfill = (arrival: boolean): ScrollTarget | null => {
    const container = streamContainerRef.current;
    if (!container || pendingScrollTargetRef.current || historyPrepended ||
        historyAdjustmentRef.current?.source === "window") return null;
    if (arrival && destination.current?.followOnArrival) return null;
    const bounds = container.getBoundingClientRect();
    // A sibling insertion moves the destination without resizing it. Keep the
    // chosen bubble at its actual offset, without replaying focus or the flash.
    const anchor = destination.current?.anchor;
    if (anchor && container.contains(anchor)) {
      const rect = bubbleOrRow(anchor).getBoundingClientRect();
      if (rect.bottom > bounds.top && rect.top < bounds.bottom) {
        return { id: anchor.id, offset: rect.top - bounds.top, block: "start", reason: "poll-backfill" };
      }
    }
    // Near the bottom, follow arrivals but preserve the reader for older rows alone.
    if (pinnedToBottomRef.current && (arrival ||
        container.scrollHeight - container.clientHeight - container.scrollTop <= 1)) return null;
    let first: ScrollTarget | null = null;
    for (const row of container.querySelectorAll<HTMLElement>("[data-message-kind]")) {
      const rect = bubbleOrRow(row).getBoundingClientRect();
      if (rect.bottom <= bounds.top) continue;
      if (rect.top >= bounds.bottom) break;
      const target: ScrollTarget = { id: row.id, offset: rect.top - bounds.top, block: "start", reason: "poll-backfill" };
      if (rect.top >= bounds.top || rect.bottom >= bounds.bottom) return target;
      first ??= target;
    }
    return first;
  };

  const followBackfillArrival = () => {
    if (!destination.current?.followOnArrival) return;
    releaseDestination();
    setPinnedToBottom(true, "arrival-after-backfill");
  };

  const restoreBackfill = (target: ScrollTarget) => {
    // Carry the near-bottom preference until input releases the anchor.
    const followOnArrival = pinnedToBottomRef.current || destination.current?.followOnArrival;
    if (applyScrollTarget(target)) {
      if (followOnArrival && destination.current) {
        destination.current.followOnArrival = true;
        setPinnedToBottom(false, "poll-backfill");
      }
      return;
    }
    // Recenter the bounded window before paint if recovery evicted the reader.
    const index = messages.findIndex(message => messageDomId(getMessageId(message)) === target.id);
    if (index >= 0) focusMessageIndex(index, target);
  };

  // A deferred target belongs to both a conversation and a user-intent generation. Clear the old
  // generation in a layout effect so it cannot run against the first painted frame of a newly
  // selected conversation before passive reset effects have executed.
  useLayoutEffect(() => {
    if (scrollIntentConversationRef.current === conversationKey) return;
    scrollIntentConversationRef.current = conversationKey;
    setReveal(null);
    advanceScrollIntent("conversation-change");
    positionedConversationRef.current = null;
    setPinnedToBottom(true, "conversation-reset");
    previousScrollTopRef.current = null;
    historyWheelDirectionRef.current = null;
  }, [advanceScrollIntent, conversationKey, setPinnedToBottom]);

  useLayoutEffect(() => {
    if (!conversationKey || loading || messages.length === 0 ||
        positionedConversationRef.current === conversationKey) {
      return;
    }
    positionedConversationRef.current = conversationKey;
    const initialTarget = !hasUnreadAtOpen ? "bottom" : unreadBoundaryIndex >= 0 ? "unread" : "oldest-loaded";
    recordHistoryScrollDiagnostic("initial-position-scheduled", {
      target: initialTarget,
      unreadBoundaryIndex,
      generation: scrollIntentGenerationRef.current,
    });
    if (hasUnreadAtOpen) {
      recordHistoryScrollDiagnostic("initial-position-apply", {
        target: initialTarget,
        unreadBoundaryIndex,
      });
      focusMessageIndex(Math.max(0, unreadBoundaryIndex), {
        id: unreadBoundaryIndex >= 0 ? "unread-divider" : messageDomId(getMessageId(messages[0])),
        block: unreadBoundaryIndex >= 0 ? "center" : "start",
        behavior: "auto",
        reason: `initial-${initialTarget}`,
      });
    } else {
      recordHistoryScrollDiagnostic("initial-position-apply", { target: "bottom" });
      setPinnedToBottom(true, "initial-bottom");
      const end = messagesEndRef.current;
      if (end) {
        applyScrollTarget({ id: "messages-end", block: "end", reason: "initial-bottom" });
      } else {
        queueScrollTarget({
          id: "messages-end",
          block: "end",
          behavior: "auto",
          reason: "initial-bottom",
        });
        setWindowEnd(messages.length - 1);
      }
    }
  }, [
    applyScrollTarget,
    conversationKey,
    focusMessageIndex,
    hasUnreadAtOpen,
    loading,
    messages,
    queueScrollTarget,
    recordHistoryScrollDiagnostic,
    setPinnedToBottom,
    setWindowEnd,
    unreadBoundaryIndex,
  ]);

  // A poll append follows the reader only while the reader is already at the newest edge. Search
  // jumps and chunk navigation deliberately clear this flag once the corpus needs windowing, so a
  // new arrival cannot yank the pane. Below the cap there is no off-screen chunk to preserve: keep
  // the complete corpus mounted even when initial unread positioning cleared the scroll pin.
  useLayoutEffect(() => {
    // The old viewport can still dispatch a scroll event while React
    // commits a new destination. Only one intent may choose this window.
    if (page || (reveal && positionedReveal.current !== reveal)) return;
    const shouldFollow = (pinnedToBottomRef.current || messages.length <= MESSAGE_RENDER_WINDOW_SIZE) &&
      messages.length > 0;
    recordHistoryScrollDiagnostic("follow-bottom-effect", {
      shouldFollow,
      belowWindowLimit: messages.length <= MESSAGE_RENDER_WINDOW_SIZE,
    });
    if (shouldFollow) {
      setWindowEnd(messages.length - 1);
      if (pinnedToBottomRef.current && !historyAdjustmentRef.current &&
          renderedWindow.end === messages.length && positionedConversationRef.current === conversationKey) {
        const container = streamContainerRef.current;
        if (container && container.scrollHeight - container.clientHeight - container.scrollTop > 1) {
          writeScrollTop(container.scrollHeight - container.clientHeight, "follow-bottom");
        }
      }
    }
  }, [page, reveal, conversationKey, messages, pollGap, renderedWindow.end, recordHistoryScrollDiagnostic, setWindowEnd, writeScrollTop]);

  // Exactly one pre-paint compensation per committed prepend/window change. No timer,
  // ResizeObserver, forced repaint or multi-frame scroll writes participate in ownership.
  useLayoutEffect(() => {
    const adjustment = historyAdjustmentRef.current;
    if (!adjustment || adjustment.conversationKey !== conversationKey ||
        (adjustment.source === "page" && !historyPrepended && !historyAppended)) return;
    if (historyEndId) {
      setRenderWindowState({ conversationKey, endMessageId: historyEndId });
    }
    const container = streamContainerRef.current;
    const anchor = document.getElementById(messageDomId(adjustment.anchorId));
    if (container && anchor) {
      const nextTop = anchor.getBoundingClientRect().top - container.getBoundingClientRect().top;
      const delta = nextTop - adjustment.top;
      recordHistoryScrollDiagnostic("history-compensation-before", {
        anchorTopBefore: adjustment.top,
        anchorTopAfterPrepend: nextTop,
        delta,
      });
      writeScrollTop(container.scrollTop + delta, "history-compensation");
      if (olderDemand.current.active) olderDemand.current.anchorId = adjustment.anchorId;
      recordHistoryScrollDiagnostic("history-compensation-after", { delta });
    } else {
      recordHistoryScrollDiagnostic("history-compensation-missing-anchor", {
        hasContainer: Boolean(container),
        hasAnchor: Boolean(anchor),
      });
    }
    stopHistoryAdjustment();
    if (searchExtending) captureReadingAnchor("page");
  }, [captureReadingAnchor, searchExtending, writeScrollTop, conversationKey, historyEndId, historyPrepended, historyAppended, messages, renderedWindow.start, renderedWindow.end, recordHistoryScrollDiagnostic, stopHistoryAdjustment]);

  useEffect(() => {
    const adjustment = historyAdjustmentRef.current;
    if (!loadingHistory && !searchExtending && adjustment) {
      stopHistoryAdjustment();
    }
  }, [loadingHistory, searchExtending, messages.length, stopHistoryAdjustment]);

  useLayoutEffect(() => {
    const target = pendingScrollTargetRef.current;
    if (!target) return;
    if (target.conversationKey !== conversationKey ||
        target.generation !== scrollIntentGenerationRef.current) {
      pendingScrollTargetRef.current = null;
      recordHistoryScrollDiagnostic("scroll-write-cancelled", {
        reason: target.reason,
        cause: "stale-intent",
        scheduledGeneration: target.generation,
        currentGeneration: scrollIntentGenerationRef.current,
      });
      return;
    }
    const element = document.getElementById(target.id);
    if (!element) return;
    pendingScrollTargetRef.current = null;
    applyScrollTarget(target);
  }, [applyScrollTarget, conversationKey, page, recordHistoryScrollDiagnostic, renderedWindow.end, renderedWindow.start]);

  useEffect(() => {
    return () => {
      stopHistoryAdjustment();
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, [stopHistoryAdjustment]);

  /**
   * `Cmd/Ctrl+F` opens search.
   *
   * It fires for the pane whenever the reader is not typing somewhere else: focus sitting on a
   * conversation row or on nothing at all still means "find in this conversation". Only a live
   * text field elsewhere — the conversation filter, the agent composer — keeps the binding, because
   * there the reader is looking for something in that field's world, not in this one.
   */
  useEffect(() => {
    const handleFindShortcut = (event: KeyboardEvent) => {
      if (document.querySelector("[data-fullscreen]")) return;
      if (event.key !== "f" && event.key !== "F") {
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey) {
        return;
      }
      const pane = paneRef.current;
      if (!pane) {
        return;
      }
      const focused = document.activeElement;
      const insidePane = focused instanceof Node && pane.contains(focused);
      const isEditingElsewhere =
        focused instanceof HTMLElement &&
        (focused.isContentEditable ||
          focused instanceof HTMLInputElement ||
          focused instanceof HTMLTextAreaElement);
      if (!insidePane && isEditingElsewhere) {
        return;
      }
      event.preventDefault();
      setSearchOpen(true);
      window.setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }, 0);
    };
    window.addEventListener("keydown", handleFindShortcut);
    return () => {
      window.removeEventListener("keydown", handleFindShortcut);
    };
  }, [setSearchOpen]);

  const shiftWindow = useCallback((move: WindowMove) => {
    const { start, end } = renderedWindow;
    const older = move === "scroll-older";
    const explicit = move === "show-newer";
    if (older ? start === 0 : end >= messages.length) return;
    const half = Math.floor(MESSAGE_RENDER_WINDOW_SIZE / 2);
    const next = Math.min(messages.length - 1, older ? start + half
      : end + (explicit ? MESSAGE_RENDER_WINDOW_SIZE - 1 : half));
    void moveWindow(move, getMessageId(messages[next]), revealId, (endMessageId, checked) => {
      if (explicit) {
        advanceScrollIntent("show-newer-window");
        const ids = checked && new Set(checked.map(getMessageId));
        const first = messages.slice(end, next + 1).find(row => !ids || ids.has(getMessageId(row)));
        if (first) queueScrollTarget({
          id: messageDomId(getMessageId(first)), block: "start", behavior: "auto", reason: "show-newer-window",
        });
        setPinnedToBottom(!checked && next === messages.length - 1, "show-newer-window");
      } else {
        // Capture only once the read succeeds. Scrolling can continue while it is pending.
        captureReadingAnchor("window", older ? olderDemand.current.anchorId : undefined);
      }
      setRenderWindowState({ conversationKey, endMessageId });
    });
  }, [renderedWindow, messages, moveWindow, revealId, advanceScrollIntent, queueScrollTarget,
    setPinnedToBottom, captureReadingAnchor, conversationKey]);

  const handleLoadHistory = useCallback(() => {
    if (loading || loadingHistory || searchExtending) return;
    advanceScrollIntent("history-request");
    if (renderedWindow.start === 0) captureReadingAnchor("page", olderDemand.current.anchorId);
    setPinnedToBottom(false, "history-request");
    recordHistoryScrollDiagnostic("history-request", {
      anchorCaptured: Boolean(historyAdjustmentRef.current),
      anchorTop: historyAdjustmentRef.current?.top ?? null,
      source: renderedWindow.start > 0 ? "loaded-window" : page ? "timeline" : "history",
    });
    if (renderedWindow.start > 0) {
      // Overlap half a window so the visible edge survives the DOM replacement.
      shiftWindow("scroll-older");
    } else if (page) void extend("older");
    else loadTailHistory(renderedWindow.messages);
  }, [advanceScrollIntent, captureReadingAnchor, loading, loadingHistory, searchExtending,
    extend, loadTailHistory, recordHistoryScrollDiagnostic, renderedWindow, setPinnedToBottom, shiftWindow, page]);

  const olderKey = renderedWindow.start > 0
    ? "window:" + getMessageId(renderedWindow.messages[0])
    : hasMoreHistory && nextCursor ? (page ? "timeline:" : "tail:") + nextCursor : "";

  useLayoutEffect(() => {
    // A later visit to this window is a new request, even with the same first row.
    olderDemand.current.requested = "";
  }, [olderKey]);

  const tryLoadHistory = useCallback((source: "wheel-up" | "scroll-up" | "continue" | "retry") => {
    const container = streamContainerRef.current;
    const demand = olderDemand.current;
    if (!container || !olderKey) return;
    if (source === "continue" && !demand.active) return;
    if (source !== "retry" && container.scrollTop > container.clientHeight) {
      demand.active = false;
      return;
    }
    // A wheel and the resulting scroll describe the same input. Do not reset
    // the budget while that gesture's first page is still in flight.
    if (source === "wheel-up" || source === "retry" || !demand.active ||
        (source === "scroll-up" && !loadingHistory && demand.unattended >= MAX_UNATTENDED_PAGES)) {
      demand.unattended = 0;
      demand.anchorId = "";
    }
    demand.active = true;
    if (loading || loadingHistory || searchExtending) return;
    // Do not repeatedly request a failed cursor, or chase an unbounded series
    // of filtered pages after the reader stops moving.
    if (source !== "retry" && (demand.requested === olderKey || demand.unattended >= MAX_UNATTENDED_PAGES)) return;
    demand.requested = olderKey;
    demand.unattended++;
    recordHistoryScrollDiagnostic("history-trigger", { source });
    handleLoadHistory();
  }, [olderKey, loading, loadingHistory, searchExtending, handleLoadHistory, recordHistoryScrollDiagnostic]);

  // Check again after the prepend's anchor correction. A short page or a
  // continuous wheel gesture need not cross a threshold for a second time.
  useEffect(() => {
    if (loading || loadingHistory || searchExtending || !olderDemand.current.active) return;
    if (olderDemand.current.requested) {
      recordHistoryScrollDiagnostic("history-paused", { failed: !!(page ? timeline.error : error) });
      return;
    }
    const frame = requestAnimationFrame(() => tryLoadHistory("continue"));
    return () => cancelAnimationFrame(frame);
  }, [loading, loadingHistory, searchExtending, tryLoadHistory, page, timeline.error, error, recordHistoryScrollDiagnostic]);

  useEffect(() => {
    if (!loadingHistory) return;
    const start = performance.now();
    const timer = window.setTimeout(() => setShowLoadingHistory(true), 300);
    return () => {
      clearTimeout(timer);
      setShowLoadingHistory(false);
      recordHistoryScrollDiagnostic("history-settled", { durationMs: Math.round(performance.now() - start) });
    };
  }, [loadingHistory, recordHistoryScrollDiagnostic]);

  const loadNewer = () => {
    setPinnedToBottom(false, "timeline-newer");
    captureReadingAnchor("page");
    setRenderWindowState({ conversationKey, endMessageId: null });
    void extend("newer");
  };
  const tryLoadNewer = () => {
    const container = streamContainerRef.current;
    if (!container || loadingHistory || searchExtending ||
        container.scrollHeight - container.scrollTop - container.clientHeight > NEWER_LOAD_THRESHOLD_PX) return;
    if (renderedWindow.end < messages.length) {
      shiftWindow("scroll-newer");
    } else if (page?.newer) {
      loadNewer();
    }
  };

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (event.deltaY === 0) return;
    advanceScrollIntent(event.deltaY < 0 ? "wheel-up" : "wheel-down");
    historyWheelDirectionRef.current = event.deltaY < 0 ? "up" : "down";
    if (event.deltaY < 0) setPinnedToBottom(false, "wheel-up");
    recordHistoryScrollDiagnostic("wheel", {
      direction: event.deltaY < 0 ? "up" : "down",
      deltaY: Math.round(event.deltaY * 100) / 100,
    });

    // At WebKit's elastic top further upward wheel events may not change scrollTop or emit scroll.
    // Trigger directly from that intent instead of waiting for an impossible second position.
    if (event.deltaY < 0) {
      tryLoadHistory("wheel-up");
    } else {
      tryLoadNewer();
    }
  };

  const handleScroll = () => {
    if (!streamContainerRef.current) {
      return;
    }
    const { scrollTop, scrollHeight, clientHeight } = streamContainerRef.current;
    const previousScrollTop = previousScrollTopRef.current;
    if (previousScrollTop !== scrollTop) releaseDestination();
    const scrollingUp = previousScrollTop !== null && scrollTop < previousScrollTop;
    previousScrollTopRef.current = scrollTop;
    if (historyAdjustmentRef.current && previousScrollTop !== scrollTop) {
      captureReadingAnchor(historyAdjustmentRef.current.source);
    }
    const distanceFromBottom = scrollHeight - scrollTop - clientHeight;
    recordHistoryScrollDiagnostic("scroll", {
      direction: scrollingUp ? "up" : scrollTop > (previousScrollTop ?? scrollTop) ? "down" : "stationary",
      distanceFromBottom: Math.round(distanceFromBottom * 100) / 100,
    });
    setShowScrollBottom(renderedWindow.end < messages.length || distanceFromBottom > 240);
    const userReachedBottom = distanceFromBottom < 100 &&
      historyWheelDirectionRef.current === "down";
    if (userReachedBottom && historyAdjustmentRef.current) {
      stopHistoryAdjustment();
      recordHistoryScrollDiagnostic("history-adjustment-cancelled", { reason: "user-reached-bottom" });
    }
    setPinnedToBottom(
      !destination.current?.anchor && renderedWindow.end === messages.length && distanceFromBottom < 100 &&
        (!historyAdjustmentRef.current || userReachedBottom),
      "scroll-derived"
    );

    if (distanceFromBottom < 100 && conversationKey && unreadBoundaryIndex >= 0 && !historyAdjustmentRef.current) {
      setDismissedJumpKey(conversationKey);
    }

    if (!scrollingUp && historyWheelDirectionRef.current === "down" && distanceFromBottom < NEWER_LOAD_THRESHOLD_PX) tryLoadNewer();
    if (scrollTop > NEWER_LOAD_THRESHOLD_PX && scrollTop > (previousScrollTop ?? scrollTop) && !loadingHistory && (page ? timeline.error === "older" : error)) {
      olderDemand.current.requested = "";
    }
    if (scrollingUp) tryLoadHistory("scroll-up");
    else if (scrollTop > (previousScrollTop ?? scrollTop)) olderDemand.current.active = false;
  };

  const handleJumpToUnread = () => {
    if (unreadBoundaryIndex < 0) return;
    advanceScrollIntent("explicit-unread-jump");
    focusMessageIndex(unreadBoundaryIndex, {
      id: "unread-divider",
      block: "center",
      behavior: "auto",
      reason: "explicit-unread-jump",
    });
    if (conversationKey) {
      setDismissedJumpKey(conversationKey);
    }
  };

  const handleScrollToBottom = async (event: React.MouseEvent<HTMLButtonElement>) => {
    if (favoriteBar && (loading || latestError)) {
      if (!loading) onRetryMessages();
      return;
    }
    if (!page && !timeline.returnLabel && messages.length === 0) return;
    const source = event.currentTarget;
    quote.cancel();
    if (timeline.verifyMoves && !await timeline.back("latest")) return;
    timeline.latest();
    endFavorite?.();
    advanceScrollIntent("explicit-bottom");
    stopHistoryAdjustment();
    historyWheelDirectionRef.current = null;
    setPinnedToBottom(true, "explicit-bottom");
    const target: ScrollTarget = {
      id: "messages-end", block: "end", reason: "explicit-bottom",
      focus: event.detail === 0 ? { destination: "latest", source } : undefined,
    };
    setRenderWindowState({ conversationKey, endMessageId: null });
    setReveal(null);
    if (page || renderedWindow.end !== messages.length) queueScrollTarget(target);
    else applyScrollTarget(target);
  };

  const handleCloseSearch = useCallback(() => {
    setReveal(current => current?.reason === "search-result" ? null : current);
    searchScroll.current = null;
    setSearchOpen(false);
    setSelection(undefined);
    setSearchQuery("");
    searchJump.current?.abort();
    setActiveMatchId(undefined);
    searchToggleRef.current?.focus({ preventScroll: true });
  }, [setSearchOpen]);

  const handleQueryChange = useCallback((value: string) => {
    setSearchQuery(value);
    searchJump.current?.abort();
    setActiveMatchId(undefined);
  }, []);

  const chooseQuote = useCallback((id: string, source: HTMLButtonElement | undefined, signal: AbortSignal) => {
    setRenderWindowState({ conversationKey, endMessageId: null });
    setReveal({ scope, id, reason: "quote", focus: source ? { destination: "message", source, signal } : undefined });
  }, [scope, conversationKey]);
  const quote = useQuoteLookup(messages, async (reply, signal, upstream) => {
    const origin = getMessageId(reply);
    const row = document.getElementById(messageDomId(origin));
    const container = streamContainerRef.current;
    const offset = row && container ? row.getBoundingClientRect().top - container.getBoundingClientRect().top : undefined;
    const id = await locateQuote(reply, signal, upstream, page?.messages);
    if (signal.aborted) return null;
    if (typeof id !== "string") return id;
    return await visit(id, { id: origin, offset }, signal) ? id : null;
  }, chooseQuote);

  useLayoutEffect(() => {
    if (!quote.feedback?.explanation) quoteReasonOpen.current = false;
  }, [quote.feedback]);

  function onQuoteReasonChange(open: boolean) {
    quoteReasonOpen.current = open;
    const container = streamContainerRef.current;
    if (!container) return;
    if (open) advanceScrollIntent("quote-reason");
    setPinnedToBottom(!open && renderedWindow.end === messages.length &&
      container.scrollHeight - container.scrollTop - container.clientHeight <= 1, "quote-reason");
  }

  const showReadingWindow = useCallback((endMessageId: string | null, target: typeof reveal) => {
    releaseDestination();
    stopHistoryAdjustment();
    historyWheelDirectionRef.current = null;
    setPinnedToBottom(false, target?.reason ?? "return");
    setRenderWindowState({ conversationKey, endMessageId });
    setReveal(target);
  }, [conversationKey, releaseDestination, stopHistoryAdjustment, setPinnedToBottom]);

  const handleReturn = async (event: React.MouseEvent<HTMLButtonElement>) => {
    quote.cancel();
    const source = event.currentTarget;
    const position = await timeline.back();
    if (position) {
      const focus: ReadingFocus | undefined = event.detail === 0
        ? { destination: position.fromSearch ? "message" : "quote", source } : undefined;
      showReadingWindow(position.endMessageId ?? null,
        position.id ? { scope, id: position.id, offset: position.offset, reason: "return", focus } : null);
    }
  };

  const jumpToMessage = useCallback((index: number, { id, reason, offset, focus }: NonNullable<typeof reveal>) => {
    stopHistoryAdjustment();
    historyWheelDirectionRef.current = null;
    advanceScrollIntent(reason);
    focusMessageIndex(index, {
      id: messageDomId(id),
      flashId: id,
      offset,
      focus,
      block: "center",
      reason,
    });
  }, [advanceScrollIntent, focusMessageIndex, stopHistoryAdjustment]);

  const handleJumpToMatch = useCallback((id: string) => {
    const hit = search.page?.hits.find(match => match.messageId === id);
    if (!hit || !search.page) return;
    quote.cancel();
    const container = streamContainerRef.current;
    const top = container?.getBoundingClientRect().top;
    const anchor = top === undefined ? null : renderedWindow.messages.find(message => {
      const element = document.getElementById(messageDomId(getMessageId(message)));
      return element && element.getBoundingClientRect().bottom > top;
    });
    const originId = anchor && getMessageId(anchor);
    const row = originId ? document.getElementById(messageDomId(originId)) : null;
    const origin = {
      id: originId ?? null, fromSearch: true, endMessageId: historyEndId ?? renderEndMessageId,
      order: renderedWindow.messages.map(getMessageId),
      offset: row && top !== undefined ? row.getBoundingClientRect().top - top : undefined,
    };
    searchJump.current?.abort();
    const jump = new AbortController();
    searchJump.current = jump;
    void visit(id, origin, jump.signal, { text: hit.text, revision: search.page.revision }).then(found => {
      if (jump.signal.aborted) return;
      if (!found) return refreshSearch();
      showReadingWindow(found.endMessageId, { scope, id, reason: "search-result" });
    }).catch(() => {
      if (!jump.signal.aborted) refreshSearch();
    });
  }, [scope, quote, visit, search.page, renderedWindow.messages, refreshSearch, historyEndId,
    renderEndMessageId, showReadingWindow]);

  const openedFavorite = useRef(false);
  useLayoutEffect(() => {
    if (favoritePage && !openedFavorite.current) {
      openedFavorite.current = true;
      positionedConversationRef.current = conversationKey;
      setPinnedToBottom(false, "favorite");
      setReveal({ scope, id: favoritePage.id, reason: "favorite" });
    }
  }, [favoritePage, conversationKey, scope, setPinnedToBottom]);

  useLayoutEffect(() => {
    if (!reveal || reveal.scope !== scope || positionedReveal.current === reveal) return;
    const index = messages.findIndex(m => getMessageId(m) === reveal.id);
    if (index < 0) return;
    positionedReveal.current = reveal;
    jumpToMessage(index, reveal);
  }, [messages, scope, reveal, jumpToMessage]);

  useEffect(() => {
    if (!jumpToMessageId) return;
    const index = live.findIndex(message => getMessageId(message) === jumpToMessageId);
    if (index < 0) return;
    const frame = requestAnimationFrame(() => {
      quote.cancel();
      timeline.latest();
      setReveal({ scope, id: jumpToMessageId, reason: "agent-reference" });
      onMessageJump?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [scope, jumpToMessageId, live, onMessageJump, quote, timeline]);

  const generateHistoryDiagnosticExport = async () => {
    recordHistoryScrollDiagnostic("diagnostic-export", {
      entryCount: historyDiagnosticEntriesRef.current.length,
    });
    const container = streamContainerRef.current;
    const bounds = container?.getBoundingClientRect();
    const geometry = container && bounds ? {
      viewport: { top: bounds.top, bottom: bounds.bottom, height: bounds.height,
        clientHeight: container.clientHeight, scrollHeight: container.scrollHeight,
        scrollTop: container.scrollTop, overflowY: getComputedStyle(container).overflowY,
        overflowAnchor: getComputedStyle(container).overflowAnchor },
      rows: Array.from(container.querySelectorAll<HTMLElement>("[data-message-kind]"))
        .map((row, index) => {
          const rect = row.getBoundingClientRect();
          const bubble = row.querySelector<HTMLElement>('[data-slot="message-bubble"]');
          const bubbleRect = bubble?.getBoundingClientRect();
          return { index, top: rect.top - bounds.top, bottom: rect.bottom - bounds.top,
            height: rect.height, visible: rect.bottom > bounds.top && rect.top < bounds.bottom,
            bubbleHeight: bubbleRect?.height ?? null, bubbleScrollHeight: bubble?.scrollHeight ?? null };
        }),
      pendingImages: Array.from(container.querySelectorAll("img")).filter(img => !img.complete).length,
      generation: scrollIntentGenerationRef.current,
      pendingNavigation: pendingScrollTargetRef.current?.reason ?? null,
      anchorOffset: historyAdjustmentRef.current?.top ?? null,
    } : null;
    const payload = JSON.stringify({
      schema: "history-scroll-v1",
      level: logLevelRef.current,
      geometry,
      entries: historyDiagnosticEntriesRef.current,
    }, null, 2);
    setHistoryDiagnosticExport(payload);
    try {
      await navigator.clipboard.writeText(payload);
      setHistoryDiagnosticStatus(`已复制 ${String(historyDiagnosticEntriesRef.current.length)} 条诊断`);
    } catch {
      setHistoryDiagnosticStatus("自动复制失败；可在下方只读文本框中全选复制");
    }
  };

  const stopHistoryScrollDiagnostic = () => {
    recordHistoryScrollDiagnostic("diagnostic-disabled");
    logLevelRef.current = HISTORY_LOG_LEVEL.info;
    setLogLevel(HISTORY_LOG_LEVEL.info);
    window.sessionStorage.removeItem(HISTORY_SCROLL_DIAGNOSTIC_FLAG);
    setHistoryDiagnosticStatus("诊断已停止；现有快照仍可复制");
  };

  const historyDiagnosticPanel = historyDiagnosticPanelOpen ? (
    <aside
      data-testid="history-scroll-diagnostics"
      className="fixed top-3 right-3 z-50 w-[min(34rem,calc(100vw-1.5rem))] rounded-lg border border-warning-border bg-background/95 p-3 text-xs shadow-lg backdrop-blur"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">历史滚动诊断 · {logLevel === HISTORY_LOG_LEVEL.info ? "info" : logLevel + " 级"}</span>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => setHistoryDiagnosticPanelOpen(false)}
        >
          隐藏
        </Button>
      </div>
      <p className="mt-1 text-muted-foreground">
        {historyDiagnosticStatus || "诊断已开启；复现后生成只读快照"}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => { void generateHistoryDiagnosticExport(); }}
        >
          生成并复制快照
        </Button>
        {logLevel !== HISTORY_LOG_LEVEL.info && (
          <Button type="button" size="xs" variant="outline" onClick={() => {
            const next = logLevel === HISTORY_LOG_LEVEL.trace ? HISTORY_LOG_LEVEL.debug : HISTORY_LOG_LEVEL.trace;
            logLevelRef.current = next;
            setLogLevel(next);
            window.sessionStorage.setItem(HISTORY_SCROLL_DIAGNOSTIC_FLAG, String(next));
            recordHistoryScrollDiagnostic("level-change", { level: next });
          }}>{logLevel === HISTORY_LOG_LEVEL.trace ? "切换到 7 级" : "切换到 8 级"}</Button>
        )}
        {logLevel !== HISTORY_LOG_LEVEL.info && (
          <Button type="button" size="xs" variant="outline" onClick={stopHistoryScrollDiagnostic}>
            停止记录
          </Button>
        )}
      </div>
      {historyDiagnosticExport && (
        <textarea
          readOnly
          aria-label="历史滚动诊断只读快照"
          value={historyDiagnosticExport}
          onFocus={event => event.currentTarget.select()}
          className="mt-2 h-40 w-full resize-none rounded border border-border bg-muted p-2 font-mono text-3xs"
        />
      )}
    </aside>
  ) : null;

  if (!contact || !conversationKey) {
    return (
      <>
        <Empty className="flex-1 border-0 bg-background p-6 select-none">
          <EmptyDescription>选择一个会话</EmptyDescription>
        </Empty>
        {historyDiagnosticPanel}
      </>
    );
  }

  const isGroup = contact.user.type === 2;
  const isMuted = contact.isMuted;

  return (
    <DownloadScope value={scope}>
    <MessageImageAccount value={accountId}>
    <MessageAttachmentConversation value={conversationKey ?? undefined}>
    <MessageImagesVisible value={viewer.selectedIndex < 0}>
    <main
      ref={paneRef}
      data-testid="message-pane"
      data-conversation-key={conversationKey}
      className="@container/chat relative flex flex-1 flex-col overflow-hidden bg-background"
    >
      {historyDiagnosticPanel}
      <header className="z-10 flex h-14 flex-shrink-0 items-center justify-between border-b border-border bg-background/90 px-5 @max-[30rem]/chat:px-2 @max-[25rem]/chat:[&_button_span]:sr-only backdrop-blur-md select-none">
        <div className="flex min-w-0 items-center gap-3">
          <WeiboAvatar
            src={contact.user.avatar_large || contact.user.profile_image_url}
            name={contact.user.name}
            isGroup={isGroup}
            verified={contact.user.verified}
            verifiedType={contact.user.verified_type}
            size="default"
          />
          <h2 className="truncate text-base font-semibold text-foreground">{contact.user.name}</h2>
        </div>

        <div className="flex flex-shrink-0 items-center gap-2">
          <Button
            type="button"
            size="icon-sm"
            variant={searchOpen ? "secondary" : "outline"}
            ref={searchToggleRef}
            data-testid="message-search-toggle"
            aria-label="搜索本会话消息"
            aria-expanded={searchOpen}
            title="搜索本会话消息 (Cmd/Ctrl+F)"
            onClick={() => {
              if (searchOpen) {
                handleCloseSearch();
              } else {
                setSearchOpen(true);
              }
            }}
          >
            <Search className="h-3.5 w-3.5" />
          </Button>

          {isGroup ? <GroupSettings ref={settings} key={scope} accountId={accountId} id={String(contact.user.id)}
            name={contact.user.name} filter={filter} onFilterSaved={(account, group, next) => {
              setReveal(current => current?.scope === scope ? null : current);
              onBannerFilterSaved(account, group, next);
              requestAnimationFrame(() => {
                if (document.activeElement === document.body && paneRef.current?.dataset.conversationKey === "group:" + group)
                  streamContainerRef.current?.focus({ preventScroll: true });
              });
            }}
            onSaved={onToggleMute} reminder={desktopReminderDraft(contact)} onSaveDesktop={onSaveDesktopReminder} /> : <Button
            type="button"
            size="sm"
            variant={isMuted ? "destructive" : "outline"}
            onClick={() => {
              onToggleMute(conversationKey);
            }}
            title={isMuted ? "点击开启消息提醒" : "点击开启消息免打扰"}
            className="text-sm"
          >
            {isMuted ? (
              <>
                <BellOff className="h-3.5 w-3.5" />
                <span>免打扰已开启</span>
              </>
            ) : (
              <>
                <Bell className="h-3.5 w-3.5 text-muted-foreground" />
                <span>接收消息提醒</span>
              </>
            )}
          </Button>}

          {!readError && hasUnread && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="mark-read"
              onClick={() => onMarkRead(true)}
              disabled={readState === "pending" || !!readHint}
              aria-describedby={readHint ? readHintId : undefined}
              title="消除会话已读游标"
              className="text-sm"
            >
              {readState === "pending" ? (
                <>
                  <Spinner className="size-3.5 text-primary" />
                  <span>正在同步...</span>
                </>
              ) : (
                <>
                  <CheckCheck className="h-3.5 w-3.5 text-success" />
                  <span>标为已读</span>
                </>
              )}
            </Button>
          )}
        </div>
      </header>
      {favoriteBar}

      {readHint && (hasUnread || readError) && (
        <div id={readHintId} role="status" className="border-b bg-muted px-4 py-2 text-sm text-muted-foreground">
          {readHint}
        </div>
      )}

      {searchOpen && conversationKey && (
        <SearchPortal>
          <MessageSearch
            account={accountId}
            conversation={conversationKey}
            contactName={contact?.user.name}
            page={search.page}
            previous={search.previous}
            filter={selection}
            onFilter={value => {
              setSelection(value);
              searchJump.current?.abort();
              setActiveMatchId(undefined);
            }}
            scrollPositionRef={searchScroll}
            loadMore={search.loadMore}
            tail={search.tail}
            onRetry={refreshSearch}
            query={searchQuery}
            activeIndex={Math.max(0, search.page?.hits.findIndex(hit => hit.messageId === activeMatchId) ?? 0)}
            inputRef={searchInputRef}
            onQueryChange={handleQueryChange}
            onActiveIndexChange={index => setActiveMatchId(search.page?.hits[index]?.messageId)}
            onJump={handleJumpToMatch}
            onClose={handleCloseSearch}
          />
        </SearchPortal>
      )}

      {readError && (
        <div
          data-testid="read-error"
          role="alert"
          className="flex items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertCircle className="h-4 w-4 flex-shrink-0" />
            <span className="truncate">已读同步失败: {readError}</span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="destructive"
            data-testid="mark-read"
            onClick={() => onMarkRead(true)}
            disabled={!!readHint}
            aria-describedby={readHint ? readHintId : undefined}
          >
            <RefreshCw className="h-3 w-3" />
            <span>重试已读</span>
          </Button>
        </div>
      )}

      {error && (
        <div
          data-testid="messages-error"
          role="alert"
          className="flex items-center justify-between gap-2 border-b border-warning-border bg-warning-surface px-4 py-2 text-sm text-warning"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertCircle className="h-4 w-4 flex-shrink-0" />
            <span className="truncate">消息加载失败: {error}</span>
          </div>
          <Button type="button" size="xs" variant="outline" onClick={() => {
            if (latestError || page || !historyError) onRetryMessages();
            else if (renderedWindow.start) loadTailHistory(renderedWindow.messages);
            else tryLoadHistory("retry");
          }}>
            <RefreshCw className="h-3 w-3" />
            <span>重试加载</span>
          </Button>
        </div>
      )}

      {contact.bulletin && (
        <Collapsible
          open={bulletinExpanded}
          onOpenChange={setBulletinExpanded}
          className="flex-shrink-0 border-b border-warning-border bg-warning-surface px-4 py-2 text-sm text-warning shadow-2xs select-text"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2">
              <Volume2 className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
              <div className="min-w-0">
                <span className="font-semibold">群公告：</span>
                {!bulletinExpanded && (
                  <span className="line-clamp-1">{contact.bulletin?.content || ""}</span>
                )}
              </div>
            </div>
            <CollapsibleTrigger className="flex flex-shrink-0 cursor-pointer items-center gap-0.5 text-xs font-medium text-warning hover:text-foreground">
              {bulletinExpanded ? (
                <>
                  收起 <ChevronUp className="h-3 w-3" />
                </>
              ) : (
                <>
                  展开 <ChevronDown className="h-3 w-3" />
                </>
              )}
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent>
            {/* A bulletin is authored with line breaks, same as a message body. */}
            <p className="pl-5.5 whitespace-pre-wrap">{contact.bulletin?.content || ""}</p>
          </CollapsibleContent>
        </Collapsible>
      )}

      {isJumpPillVisible && unreadBoundaryIndex >= 0 && (
        <div className="pointer-events-none sticky top-2 z-20 mt-2 flex shrink-0 justify-center">
          <Button
            type="button"
            size="sm"
            onClick={handleJumpToUnread}
            className="pointer-events-auto rounded-full text-sm font-semibold shadow-md"
          >
            <ArrowDown className="h-3.5 w-3.5 animate-bounce" />
            <span>打开时有 {initialUnreadCount} 条未读 · 点击定位</span>
          </Button>
        </div>
      )}
      {isJumpPillVisible && unreadBoundaryIndex < 0 && (
        <div className="mt-2 text-center text-xs text-muted-foreground">
          打开时有 {initialUnreadCount} 条未读 · {hasMoreHistory ? "向上加载以查找未读起点" : "当前历史未覆盖未读起点"}
        </div>
      )}

      {loading && messages.length === 0 ? (
        <div
          data-testid="messages-loading"
          className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-muted-foreground"
        >
          <Spinner className="size-6 text-primary" />
          <span className="text-sm">正在加载消息记录...</span>
        </div>
      ) : (
        <div
          ref={streamContainerRef}
          onScroll={handleScroll}
          onWheel={handleWheel}
          onPointerDown={releaseDestination}
          onKeyDown={releaseDestination}
          onTouchStart={releaseDestination}
          tabIndex={-1}
          role="log"
          aria-live="polite"
          style={{ overflowAnchor: "none" }}
          // A native scroll container, not `ScrollArea`: the pane reads and writes `scrollTop`
          // directly to hold the reader's place across a history page. Navigation is scoped
          // to this container. A virtualised viewport would put a wrapper between
          // this ref and the element that actually scrolls.
          className="flex-1 overflow-y-auto p-4 select-text sm:p-6 @max-[30rem]/chat:p-2"
        >
          {!page && !loading && <BackfillAnchor revision={backfillRevision} messages={messages} onArrival={followBackfillArrival}
            capture={captureBackfill} restore={restoreBackfill} />}
          <div className="flex h-9 items-start justify-center text-xs text-muted-foreground" role="status">
            {loadingHistory && showLoadingHistory && !page ? "正在加载更早消息…"
              : !renderedWindow.start && !error && !hasMoreHistory && (page || !pollGap)
                ? messages.length ? "暂未加载到更早消息" : "暂无消息"
                : null}
          </div>
          {renderedWindow.messages.map((messageItem, renderedIndex) => {
            const messageIndex = renderedWindow.start + renderedIndex;
            const messageIdentifier = getMessageId(messageItem) || String(messageIndex);
            const kind = resolveMessageKind(messageItem);
            const previousMessage = renderedIndex > 0 ? messages[messageIndex - 1] : null;

            const isSelf = Boolean(messageItem.isSelf);
            const currentSenderId = getMessageSenderId(messageItem) ||
              (isSelf ? "self" : "other");
            const previousSenderId = previousMessage
              ? getMessageSenderId(previousMessage) ||
                (previousMessage.isSelf ? "self" : "other")
              : null;
            const isSameSender =
              previousMessage && String(currentSenderId) === String(previousSenderId);

            /*
             * A run is "same sender, same calendar day, uninterrupted".
             *
             * The boundary used to be the same *minute*, which meant the avatar and the sender
             * line came back every time someone paused to think — the stream was mostly repeated
             * identity. The day is the coarse boundary (and the one the separator below draws),
             * and anything that visually breaks the column — a centred notice, the unread divider,
             * the separator itself — ends the run too, so a resumed run re-introduces its sender.
             */
            const currentDayKey = dayKeyOf(messageItem.time || messageItem.created_at);
            const previousDayKey = previousMessage
              ? dayKeyOf(previousMessage.time || previousMessage.created_at)
              : "";
            const isSameDay = Boolean(
              previousMessage && currentDayKey !== "" && currentDayKey === previousDayKey
            );
            const isDayStart = !isSameDay && currentDayKey !== "";

            const isUnreadFirst = hasUnreadAtOpen && messageIndex === unreadBoundaryIndex;
            const previousKind = previousMessage ? resolveMessageKind(previousMessage) : null;
            const isPreviousNotice =
              previousKind === "system-notice" || previousKind === "join-notice" ||
              (previousKind === "recalled" && !previousMessage?.hasRecallArchive);

            const presentation: MessagePresentation = {
              kind,
              testId: "message-" + messageIdentifier,
              domId: messageDomId(messageIdentifier),
              isSelf,
              isMentioned: isMessageMention(messageItem, currentUser?.screen_name),
              isGroupContinued: Boolean(
                isSameSender && isSameDay && !isUnreadFirst && !isDayStart && !isPreviousNotice
              ),
              isFlashed: flashedMessageId === messageIdentifier,
            };
            const isNotice = kind === "system-notice" || kind === "join-notice";

            const noticeMenu = isNotice || kind === "recalled" && !messageItem.hasRecallArchive;
            const banner = isGroup && noticeMenu ? filterableBanner(messageItem) : undefined;
            const choice = banner && { ...banner, examples: [messageItem.content || messageItem.text || ""].filter(Boolean) };
            const row = isNotice ? <MessageNotice message={messageItem} presentation={presentation} highlightQuery={highlightQuery} /> : (
              <MessageBubble
                supportAccount={favoritePage ? undefined : accountId}
                saved={stars?.has(conversationKey + "/" + messageIdentifier)}
                changeFavorite={changeFavorite}
                conversationKey={conversationKey}
                onReply={onReply}
                onLike={onLike}
                onRecall={recall}
                recallStatus={recalls?.[messageIdentifier]}
                onOpenQuote={quote.open}
                quoteFeedback={quote.feedback && getMessageId(quote.feedback.reply) === messageIdentifier
                  ? <QuoteFeedback phase={quote.feedback.phase} explanation={quote.feedback.explanation}
                    onOpenChange={onQuoteReasonChange} cancel={quote.cancel} retry={source => quote.open(messageItem, source)} />
                  : undefined}
                knownMentionNames={(messageItem.content || messageItem.text)?.includes("@") ? knownMentionNames : undefined}
                message={messageItem}
                presentation={presentation}
                currentUser={currentUser}
                highlightQuery={highlightQuery}
                onOpenImage={viewer.selectImage}
              />
            );

            return (
              <React.Fragment key={messageIdentifier}>
                {isDayStart && (
                  <div
                    data-testid={"day-separator-" + currentDayKey}
                    data-slot="day-separator"
                    className="my-3 flex items-center gap-3 select-none"
                  >
                    <div className="h-px flex-1 bg-border" />
                    <span className="rounded-full border border-border bg-surface-raised px-2.5 py-0.5 font-mono text-2xs text-muted-foreground">
                      {formatDayLabel(messageItem.time || messageItem.created_at)}
                    </span>
                    <div className="h-px flex-1 bg-border" />
                  </div>
                )}

                {isUnreadFirst && (
                  <div
                    ref={unreadDividerRef}
                    id="unread-divider"
                    className="my-4 flex items-center gap-3 select-none"
                  >
                    <div className="h-px flex-1 bg-warning/40" />
                    <div className="flex items-center gap-1.5 rounded-full border border-warning-border bg-warning-surface px-3 py-1 text-xs font-semibold text-warning shadow-2xs">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-warning" />
                      本次打开时未读 ({initialUnreadCount} 条)
                    </div>
                    <div className="h-px flex-1 bg-warning/40" />
                  </div>
                )}

                {noticeMenu ? <TextActionMenu label={isGroup ? "横幅操作" : "消息操作"} trigger={<div>{row}</div>}>
                  {choice && <ContextMenu.Item className={menuItemStyle} onClick={() => settings.current?.toggleBanner(choice)}>
                    {filter?.keys.includes(choice.key) ? "恢复显示" : "在本群隐藏"}{choice.kind === "known" ? choice.label : "这种横幅…"}
                  </ContextMenu.Item>}
                  {stars?.has(conversationKey+"/"+messageIdentifier) && changeFavorite &&
                    <ContextMenu.Item className={menuItemStyle} onClick={()=>changeFavorite(conversationKey,messageIdentifier,false)}>取消收藏</ContextMenu.Item>}
                </TextActionMenu> : row}
              </React.Fragment>
            );
          })}
          {renderedWindow.end < messages.length && (
            <div className="flex justify-center pt-4">
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="show-newer-window"
                onClick={() => shiftWindow("show-newer")}
                className="rounded-full text-sm"
              >
                <ChevronDown className="h-3 w-3" />
                <span>显示更新的已加载消息</span>
              </Button>
            </div>
          )}
          {page?.newer && renderedWindow.end === messages.length && (
            <div className="flex justify-center py-3">
              <Button type="button" size="sm" variant="outline" disabled={loadingHistory}
                data-testid="load-newer" onClick={loadNewer}>
                {timeline.loading === "newer" ? "正在加载更新消息…" : "加载更新消息"}
              </Button>
            </div>
          )}
          <div id="messages-end" ref={messagesEndRef} />
        </div>
      )}

      <div className="relative shrink-0">
        {!page && pollGap && (
          <div role="status" data-testid="poll-gap"
            className="flex min-h-9 shrink-0 flex-wrap items-center justify-center gap-2 border-t px-3 py-1 text-xs text-muted-foreground">
            {pollGap.stalled ? <>部分消息尚未补齐
              <Button type="button" variant="outline" size="xs" disabled={retryingGap} onClick={onRetryGap}>
                {retryingGap ? "正在重试…" : "重试补拉"}
              </Button></> : "正在补拉消息…"}
          </div>
        )}
        {(timeline.error || (timeline.loading && showLoadingHistory)) && (
          <div role="status" className="absolute bottom-full mb-4 left-6 z-20 rounded-lg bg-background p-2 text-sm">
            {timeline.error ? <>聊天记录加载失败 <button onClick={() => {
              if (timeline.error === "older") tryLoadHistory("retry");
              else if (timeline.error === "newer") loadNewer();
              else if (timeline.error) shiftWindow(timeline.error);
            }}>重试</button></>
              : <>{timeline.loading === "older" ? "正在加载更早消息…" : "正在加载更新消息…"} <button onClick={() => {
                olderDemand.current.active = false;
                olderDemand.current.requested = "";
                timeline.cancel();
              }}>取消</button></>}
          </div>
        )}
        {(timeline.returnLabel || timeline.failedReturn) && (
          <Button type="button" size="sm" variant="outline"
            onClick={timeline.failedReturn === "latest" ? handleScrollToBottom : handleReturn}
            className="absolute right-6 bottom-full mb-15 z-20 rounded-full shadow-md">{timeline.failedReturn ? "返回失败，重试" : timeline.returnLabel}</Button>
        )}
        {(showScrollBottom || page || timeline.returnLabel) && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={handleScrollToBottom}
            title="回到最新消息"
            className={cn(
              "absolute right-6 bottom-full mb-4 z-20 rounded-full text-sm font-medium shadow-md select-none",
              "hover:scale-105 active:scale-95"
            )}
          >
            <ChevronDown className="h-3.5 w-3.5 text-primary" />
            <span>{timeline.hasArrivals ? "有新消息 · 回到最新" : "回到最新"}</span>
          </Button>
        )}
      </div>

      <ImageViewerModal
        images={viewer.images}
        index={viewer.selectedIndex}
        onSelect={viewer.selectImage}
        onClose={() => viewer.selectImage(null)}
        onLoadPrevious={viewer.onLoadPrevious}
        loadingPrevious={viewer.loadingPrevious}
        previousError={viewer.previousError}
      />
    </main>
    </MessageImagesVisible>
    </MessageAttachmentConversation>
    </MessageImageAccount>
    </DownloadScope>
  );
});

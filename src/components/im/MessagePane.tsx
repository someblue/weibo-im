"use client";

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Bell,
  BellOff,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Radio,
  RefreshCw,
  Search,
  Users,
  Volume2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import {
  getBoundedMessageWindow,
  getMessageId,
  getMessageSenderId,
  isMessageMention,
  MESSAGE_RENDER_WINDOW_SIZE,
} from "@/domain/im/message";
import {
  SEARCH_RESULT_LIMIT,
  searchLoadedMessages,
  type SearchMatch,
} from "@/domain/im/search";
import { cn, dayKeyOf, formatDayLabel, formatSmartTime } from "@/lib/utils";
import { WeiboContact, WeiboMessage } from "@/types/im";
import { ImageViewerModal } from "./ImageViewerModal";
import {
  MessageBubble,
  MessageNotice,
  type CurrentUserSummary,
  type MessagePresentation,
} from "./MessageBubble";
import { MessageSearch } from "./MessageSearch";
import { WeiboAvatar } from "./WeiboAvatar";
import { messageDomId, resolveMessageKind } from "./message-presentation";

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
const SEARCH_DEBOUNCE_MS = 50;
/** A small lead time prevents a reader from visibly hitting the hard edge before the next page starts. */
const HISTORY_LOAD_THRESHOLD_PX = 96;
const HISTORY_SCROLL_DIAGNOSTIC_FLAG = "weibo-im:history-scroll-diagnostic";
const HISTORY_SCROLL_DIAGNOSTIC_LIMIT = 500;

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

interface ScrollTarget {
  id: string;
  block: ScrollLogicalPosition;
  behavior?: ScrollBehavior;
  reason: string;
}

interface PendingScrollTarget extends ScrollTarget {
  conversationKey: string;
  generation: number;
}

interface MessagePaneProps {
  contact: WeiboContact | null;
  conversationKey: string | null;
  messages: WeiboMessage[];
  loading: boolean;
  loadingHistory: boolean;
  hasMoreHistory: boolean;
  error: string | null;
  readState: "idle" | "pending" | "acknowledged" | "error";
  readError: string | null;
  initialUnreadCount: number;
  unreadBoundaryId?: string | null;
  onLoadHistory: () => void;
  onToggleMute: (conversationKey: string) => void;
  onMarkRead: () => void;
  onRetryMessages: () => void;
  isLive?: boolean;
  currentUser?: CurrentUserSummary | null;
  /** A search-driven backward extension is paging right now (`ConversationViewState`). */
  searchExtending?: boolean;
  /** Why the last extension stopped early; the pages fetched before it are kept. */
  searchExtendError?: string | null;
  /** Widens the searched window by ~500 messages. Absent until the host wires the controller. */
  onExtendHistory?: () => void;
}

export const MessagePane = React.memo(function MessagePane({
  contact,
  conversationKey,
  messages,
  loading,
  loadingHistory,
  hasMoreHistory,
  error,
  readState,
  readError,
  initialUnreadCount,
  unreadBoundaryId,
  onLoadHistory,
  onToggleMute,
  onMarkRead,
  onRetryMessages,
  isLive = true,
  currentUser,
  searchExtending = false,
  searchExtendError = null,
  onExtendHistory,
}: MessagePaneProps) {
  const [bulletinExpanded, setBulletinExpanded] = useState<boolean>(false);
  const [showScrollBottom, setShowScrollBottom] = useState<boolean>(false);
  const [dismissedJumpKey, setDismissedJumpKey] = useState<string | null>(null);
  const [viewingImageUrl, setViewingImageUrl] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [executedSearchQuery, setExecutedSearchQuery] = useState<string>("");
  const [activeMatchIndex, setActiveMatchIndex] = useState<number>(0);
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
  const flashTimerRef = useRef<number | null>(null);
  const pendingScrollTargetRef = useRef<PendingScrollTarget | null>(null);
  const pinnedToBottomRef = useRef(true);
  const positionedConversationRef = useRef<string | null>(null);
  const historyAdjustmentRef = useRef<{
    anchorId: string;
    top: number;
    previousLength: number;
  } | null>(null);
  const historyWheelFrameRef = useRef<number | null>(null);
  // A page is requested once per trip into the top zone. Leaving it rearms the trigger, which makes
  // a failed page retryable without retrying continuously while the reader remains at the boundary.
  const historyLoadArmedRef = useRef(true);
  const previousScrollTopRef = useRef<number | null>(null);
  const historyWheelDirectionRef = useRef<"up" | "down" | null>(null);
  const scrollIntentGenerationRef = useRef(0);
  const scrollIntentConversationRef = useRef<string | null>(null);
  const historyDiagnosticEnabledRef = useRef(false);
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
    if (historyWheelFrameRef.current !== null) {
      window.cancelAnimationFrame(historyWheelFrameRef.current);
      historyWheelFrameRef.current = null;
    }
    historyAdjustmentRef.current = null;
  }, []);

  const currentUnreadCount = contact?.unread_count || 0;
  const hasUnreadAtOpen = initialUnreadCount > 0;
  const unreadBoundaryIndex = hasUnreadAtOpen
    ? (unreadBoundaryId ? messages.findIndex(message => getMessageId(message) === unreadBoundaryId) : Math.max(0, messages.length - initialUnreadCount))
    : -1;
  const isJumpPillVisible =
    hasUnreadAtOpen &&
    dismissedJumpKey !== conversationKey &&
    messages.length > 0;

  const isSearchPending = searchOpen && searchQuery.trim() !== executedSearchQuery.trim();
  const candidateMatches = useMemo(
    () => (searchOpen
      ? searchLoadedMessages(messages, executedSearchQuery, SEARCH_RESULT_LIMIT + 1)
      : []),
    [executedSearchQuery, messages, searchOpen]
  );
  const searchResultsLimited = candidateMatches.length > SEARCH_RESULT_LIMIT;
  const matches = isSearchPending ? [] : candidateMatches.slice(0, SEARCH_RESULT_LIMIT);
  // The window can shrink under the cursor (a shorter query, a conversation reload), so the index
  // is clamped on read rather than trusted to have been corrected by whoever last changed it.
  const safeMatchIndex = matches.length === 0 ? 0 : Math.min(activeMatchIndex, matches.length - 1);
  const highlightQuery = searchOpen && !isSearchPending ? executedSearchQuery : undefined;
  const renderEndMessageId = renderWindowState.conversationKey === conversationKey
    ? renderWindowState.endMessageId
    : null;
  const renderedWindow = useMemo(
    () => getBoundedMessageWindow(messages, renderEndMessageId),
    [messages, renderEndMessageId]
  );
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
    if (!historyDiagnosticEnabledRef.current) return;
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

  const setPinnedToBottom = useCallback((next: boolean, reason: string) => {
    const previous = pinnedToBottomRef.current;
    pinnedToBottomRef.current = next;
    recordHistoryScrollDiagnostic("pinned-update", { reason, previous, next });
  }, [recordHistoryScrollDiagnostic]);

  const advanceScrollIntent = useCallback((reason: string) => {
    const pending = pendingScrollTargetRef.current;
    scrollIntentGenerationRef.current += 1;
    pendingScrollTargetRef.current = null;
    recordHistoryScrollDiagnostic("scroll-intent-advanced", {
      reason,
      generation: scrollIntentGenerationRef.current,
      cancelledPending: Boolean(pending),
      cancelledReason: pending?.reason ?? null,
    });
  }, [recordHistoryScrollDiagnostic]);

  const queueScrollTarget = useCallback((target: ScrollTarget) => {
    if (!conversationKey) return;
    pendingScrollTargetRef.current = {
      ...target,
      conversationKey,
      generation: scrollIntentGenerationRef.current,
    };
    recordHistoryScrollDiagnostic("scroll-write-deferred", {
      reason: target.reason,
      method: "scrollIntoView",
      block: target.block,
      behavior: target.behavior ?? "auto",
      generation: scrollIntentGenerationRef.current,
    });
  }, [conversationKey, recordHistoryScrollDiagnostic]);

  const startHistoryScrollDiagnostic = useCallback((trigger: string) => {
    historyDiagnosticEntriesRef.current = [];
    historyDiagnosticSequenceRef.current = 0;
    historyDiagnosticStartedAtRef.current = performance.now();
    historyDiagnosticEnabledRef.current = true;
    window.sessionStorage.setItem(HISTORY_SCROLL_DIAGNOSTIC_FLAG, "1");
    setHistoryDiagnosticExport("");
    setHistoryDiagnosticStatus("诊断已开启；复现后生成只读快照");
    setHistoryDiagnosticPanelOpen(true);
    recordHistoryScrollDiagnostic("diagnostic-enabled", { trigger });
  }, [recordHistoryScrollDiagnostic]);

  useEffect(() => {
    if (window.sessionStorage.getItem(HISTORY_SCROLL_DIAGNOSTIC_FLAG) === "1" &&
        !historyDiagnosticEnabledRef.current) {
      startHistoryScrollDiagnostic("session-flag");
    }
  }, [startHistoryScrollDiagnostic]);

  useEffect(() => {
    const handleDiagnosticShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== "d") {
        return;
      }
      event.preventDefault();
      if (!historyDiagnosticEnabledRef.current) {
        startHistoryScrollDiagnostic("keyboard");
        return;
      }
      setHistoryDiagnosticPanelOpen(open => !open);
    };
    window.addEventListener("keydown", handleDiagnosticShortcut);
    return () => window.removeEventListener("keydown", handleDiagnosticShortcut);
  }, [startHistoryScrollDiagnostic]);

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
    const existingTarget = document.getElementById(target.id);
    if (existingTarget) {
      recordHistoryScrollDiagnostic("scroll-write", {
        reason: target.reason,
        method: "scrollIntoView",
        block: target.block,
        behavior: target.behavior ?? "auto",
      });
      existingTarget.scrollIntoView({ block: target.block, behavior: target.behavior });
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
    messages.length,
    queueScrollTarget,
    recordHistoryScrollDiagnostic,
    setPinnedToBottom,
    setWindowEnd,
  ]);

  useEffect(() => {
    if (!searchOpen || searchQuery.trim().length === 0) return;
    const timer = window.setTimeout(() => {
      setExecutedSearchQuery(searchQuery);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [searchOpen, searchQuery]);

  // A deferred target belongs to both a conversation and a user-intent generation. Clear the old
  // generation in a layout effect so it cannot run against the first painted frame of a newly
  // selected conversation before passive reset effects have executed.
  useLayoutEffect(() => {
    if (scrollIntentConversationRef.current === conversationKey) return;
    scrollIntentConversationRef.current = conversationKey;
    advanceScrollIntent("conversation-change");
  }, [advanceScrollIntent, conversationKey]);

  useEffect(() => {
    if (!conversationKey || loading || messages.length === 0 ||
        positionedConversationRef.current === conversationKey) {
      return;
    }
    positionedConversationRef.current = conversationKey;
    recordHistoryScrollDiagnostic("initial-position-scheduled", {
      target: hasUnreadAtOpen && unreadBoundaryIndex >= 0 ? "unread" : "bottom",
      unreadBoundaryIndex,
      generation: scrollIntentGenerationRef.current,
    });
    const scheduledConversation = conversationKey;
    const scheduledGeneration = scrollIntentGenerationRef.current;
    let applied = false;
    const frame = window.requestAnimationFrame(() => {
      applied = true;
      if (scrollIntentConversationRef.current !== scheduledConversation ||
          scrollIntentGenerationRef.current !== scheduledGeneration) {
        recordHistoryScrollDiagnostic("initial-position-cancelled", {
          reason: "stale-intent",
          scheduledGeneration,
          currentGeneration: scrollIntentGenerationRef.current,
        });
        return;
      }
      if (hasUnreadAtOpen && unreadBoundaryIndex >= 0) {
        recordHistoryScrollDiagnostic("initial-position-apply", {
          target: "unread",
          unreadBoundaryIndex,
        });
        focusMessageIndex(unreadBoundaryIndex, {
          id: "unread-divider",
          block: "center",
          behavior: "auto",
          reason: "initial-unread",
        });
      } else {
        recordHistoryScrollDiagnostic("initial-position-apply", { target: "bottom" });
        setPinnedToBottom(true, "initial-bottom");
        const end = messagesEndRef.current;
        if (end) {
          recordHistoryScrollDiagnostic("scroll-write", {
            reason: "initial-bottom",
            method: "scrollIntoView",
            block: "end",
            behavior: "auto",
          });
          end.scrollIntoView({ block: "end", behavior: "auto" });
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
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (!applied) recordHistoryScrollDiagnostic("initial-position-cancelled");
    };
  }, [
    conversationKey,
    focusMessageIndex,
    hasUnreadAtOpen,
    loading,
    messages.length,
    queueScrollTarget,
    recordHistoryScrollDiagnostic,
    setPinnedToBottom,
    setWindowEnd,
    unreadBoundaryIndex,
  ]);

  useEffect(() => {
    if (positionedConversationRef.current !== conversationKey) {
      setPinnedToBottom(true, "conversation-reset");
      stopHistoryAdjustment();
      historyLoadArmedRef.current = true;
      previousScrollTopRef.current = null;
      historyWheelDirectionRef.current = null;
      recordHistoryScrollDiagnostic("conversation-reset");
    }
  }, [conversationKey, recordHistoryScrollDiagnostic, setPinnedToBottom, stopHistoryAdjustment]);

  // A poll append follows the reader only while the reader is already at the newest edge. Search
  // jumps and chunk navigation deliberately clear this flag once the corpus needs windowing, so a
  // new arrival cannot yank the pane. Below the cap there is no off-screen chunk to preserve: keep
  // the complete corpus mounted even when initial unread positioning cleared the scroll pin.
  useLayoutEffect(() => {
    const shouldFollow = (pinnedToBottomRef.current || messages.length <= MESSAGE_RENDER_WINDOW_SIZE) &&
      messages.length > 0;
    recordHistoryScrollDiagnostic("follow-bottom-effect", {
      shouldFollow,
      belowWindowLimit: messages.length <= MESSAGE_RENDER_WINDOW_SIZE,
    });
    if (shouldFollow) {
      setWindowEnd(messages.length - 1);
    }
  }, [messages, recordHistoryScrollDiagnostic, setWindowEnd]);

  // The window end is stored by message id, so a prepend keeps the same rows mounted once the
  // window is full. Before it is full, the new rows enter above the old anchor; compensate using
  // the anchor's measured position, which also works for mixed-height rows. Native scroll
  // anchoring is disabled on this container, so this single pre-paint write is the sole owner of
  // the adjustment. In particular, do not keep writing scrollTop from ResizeObserver or across
  // animation frames: WKWebView can leave the scroller's compositing layer blank until the next
  // physical scroll when layout and programmatic scrolling feed each other after a prepend.
  useLayoutEffect(() => {
    const adjustment = historyAdjustmentRef.current;
    if (!adjustment || messages.length <= adjustment.previousLength) return;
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
      container.scrollTop += delta;
      recordHistoryScrollDiagnostic("history-compensation-after", { delta });
    } else {
      recordHistoryScrollDiagnostic("history-compensation-missing-anchor", {
        hasContainer: Boolean(container),
        hasAnchor: Boolean(anchor),
      });
    }
    stopHistoryAdjustment();
  }, [messages, recordHistoryScrollDiagnostic, stopHistoryAdjustment]);

  useEffect(() => {
    const adjustment = historyAdjustmentRef.current;
    if (!loadingHistory && adjustment && messages.length <= adjustment.previousLength) {
      stopHistoryAdjustment();
    }
  }, [loadingHistory, messages.length, stopHistoryAdjustment]);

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
    recordHistoryScrollDiagnostic("scroll-write", {
      reason: target.reason,
      method: "deferred-scrollIntoView",
      block: target.block,
      behavior: target.behavior ?? "auto",
    });
    element.scrollIntoView({ block: target.block, behavior: target.behavior });
  }, [conversationKey, recordHistoryScrollDiagnostic, renderedWindow.end, renderedWindow.start]);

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
  }, []);

  const handleLoadHistory = useCallback(() => {
    advanceScrollIntent("history-request");
    stopHistoryAdjustment();
    const container = streamContainerRef.current;
    const firstRendered = renderedWindow.messages[0];
    const anchorId = firstRendered ? getMessageId(firstRendered) : "";
    const anchor = anchorId ? document.getElementById(messageDomId(anchorId)) : null;
    if (container && anchorId && anchor) {
      historyAdjustmentRef.current = {
        anchorId,
        top: anchor.getBoundingClientRect().top - container.getBoundingClientRect().top,
        previousLength: messages.length,
      };
    }
    setPinnedToBottom(false, "history-request");
    recordHistoryScrollDiagnostic("history-request", {
      anchorCaptured: Boolean(container && anchorId && anchor),
      anchorTop: container && anchor ?
        anchor.getBoundingClientRect().top - container.getBoundingClientRect().top : null,
    });
    onLoadHistory();
  }, [
    advanceScrollIntent,
    messages.length,
    onLoadHistory,
    recordHistoryScrollDiagnostic,
    renderedWindow.messages,
    setPinnedToBottom,
    stopHistoryAdjustment,
  ]);

  const tryLoadHistory = useCallback((source: string) => {
    const container = streamContainerRef.current;
    if (!container || container.scrollTop > HISTORY_LOAD_THRESHOLD_PX ||
        !historyLoadArmedRef.current || !hasMoreHistory || loading || loadingHistory) {
      return false;
    }
    recordHistoryScrollDiagnostic("history-trigger", { source });
    historyLoadArmedRef.current = false;
    historyWheelDirectionRef.current = null;
    handleLoadHistory();
    return true;
  }, [
    handleLoadHistory,
    hasMoreHistory,
    loading,
    loadingHistory,
    recordHistoryScrollDiagnostic,
  ]);

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (event.deltaY === 0) return;
    advanceScrollIntent(event.deltaY < 0 ? "wheel-up" : "wheel-down");
    historyWheelDirectionRef.current = event.deltaY < 0 ? "up" : "down";
    recordHistoryScrollDiagnostic("wheel", {
      direction: event.deltaY < 0 ? "up" : "down",
      deltaY: Math.round(event.deltaY * 100) / 100,
    });

    // While the request is pending, sample after the browser applies the wheel delta so inertial
    // input remains the target that the eventual prepend preserves. This frame only measures; it
    // never writes scrollTop and is cancelled as soon as the one-shot adjustment is applied.
    const adjustment = historyAdjustmentRef.current;
    if (adjustment) {
      if (historyWheelFrameRef.current !== null) {
        window.cancelAnimationFrame(historyWheelFrameRef.current);
      }
      historyWheelFrameRef.current = window.requestAnimationFrame(() => {
        historyWheelFrameRef.current = null;
        const current = historyAdjustmentRef.current;
        const container = streamContainerRef.current;
        const anchor = current
          ? document.getElementById(messageDomId(current.anchorId))
          : null;
        if (current && container && anchor) {
          current.top = anchor.getBoundingClientRect().top -
            container.getBoundingClientRect().top;
          recordHistoryScrollDiagnostic("history-anchor-resampled", {
            source: "wheel-frame",
            anchorTop: current.top,
          });
        }
      });
    }

    // At WebKit's elastic top further upward wheel events may not change scrollTop or emit scroll.
    // Trigger directly from that intent instead of waiting for an impossible second position.
    if (event.deltaY < 0) {
      tryLoadHistory("wheel-up");
    }
  };

  const handleScroll = () => {
    if (!streamContainerRef.current) {
      return;
    }
    const { scrollTop, scrollHeight, clientHeight } = streamContainerRef.current;
    const previousScrollTop = previousScrollTopRef.current;
    const scrollingUp = previousScrollTop !== null && scrollTop < previousScrollTop;
    previousScrollTopRef.current = scrollTop;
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
      renderedWindow.end === messages.length && distanceFromBottom < 100 &&
        (!historyAdjustmentRef.current || userReachedBottom),
      "scroll-derived"
    );

    if (distanceFromBottom < 100 && conversationKey && !historyAdjustmentRef.current) {
      setDismissedJumpKey(conversationKey);
    }

    if (scrollTop > HISTORY_LOAD_THRESHOLD_PX) {
      historyLoadArmedRef.current = true;
      return;
    }

    if (scrollingUp || historyWheelDirectionRef.current === "up") {
      tryLoadHistory("scroll-up");
    }
  };

  const handleJumpToUnread = () => {
    if (unreadBoundaryIndex < 0) return;
    advanceScrollIntent("explicit-unread-jump");
    focusMessageIndex(unreadBoundaryIndex, {
      id: "unread-divider",
      block: "center",
      behavior: "smooth",
      reason: "explicit-unread-jump",
    });
    if (conversationKey) {
      setDismissedJumpKey(conversationKey);
    }
  };

  const handleScrollToBottom = () => {
    if (messages.length === 0) return;
    advanceScrollIntent("explicit-bottom");
    stopHistoryAdjustment();
    historyWheelDirectionRef.current = null;
    setPinnedToBottom(true, "explicit-bottom");
    if (renderedWindow.end === messages.length) {
      recordHistoryScrollDiagnostic("scroll-write", {
        reason: "explicit-bottom",
        method: "scrollIntoView",
        block: "end",
        behavior: "smooth",
      });
      messagesEndRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
      return;
    }
    queueScrollTarget({
      id: "messages-end",
      block: "end",
      behavior: "smooth",
      reason: "explicit-bottom",
    });
    setWindowEnd(messages.length - 1);
  };

  const handleCloseSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
    setExecutedSearchQuery("");
    setActiveMatchIndex(0);
  }, []);

  const handleQueryChange = useCallback((value: string) => {
    setSearchQuery(value);
    if (value.trim().length === 0) setExecutedSearchQuery("");
    setActiveMatchIndex(0);
  }, []);

  const handleJumpToMatch = useCallback((match: SearchMatch) => {
    if (!match.messageId) {
      return;
    }
    advanceScrollIntent("search-result");
    focusMessageIndex(match.index, {
      id: messageDomId(match.messageId),
      block: "center",
      reason: "search-result",
    });
    setFlashedMessageId(match.messageId);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      setFlashedMessageId(null);
      flashTimerRef.current = null;
    }, JUMP_FLASH_MS);
  }, [advanceScrollIntent, focusMessageIndex]);

  const handleShowOlderWindow = useCallback(() => {
    if (renderedWindow.start <= 0) return;
    advanceScrollIntent("show-older-window");
    const nextEndIndex = renderedWindow.start - 1;
    queueScrollTarget({
      id: messageDomId(getMessageId(messages[nextEndIndex])),
      block: "end",
      behavior: "smooth",
      reason: "show-older-window",
    });
    setPinnedToBottom(false, "show-older-window");
    setWindowEnd(nextEndIndex);
  }, [
    advanceScrollIntent,
    messages,
    queueScrollTarget,
    renderedWindow.start,
    setPinnedToBottom,
    setWindowEnd,
  ]);

  const handleShowNewerWindow = useCallback(() => {
    if (renderedWindow.end >= messages.length) return;
    advanceScrollIntent("show-newer-window");
    const firstNewIndex = renderedWindow.end;
    const nextEndIndex = Math.min(
      messages.length - 1,
      renderedWindow.end + MESSAGE_RENDER_WINDOW_SIZE - 1
    );
    queueScrollTarget({
      id: messageDomId(getMessageId(messages[firstNewIndex])),
      block: "start",
      behavior: "smooth",
      reason: "show-newer-window",
    });
    setPinnedToBottom(nextEndIndex === messages.length - 1, "show-newer-window");
    setWindowEnd(nextEndIndex);
  }, [
    advanceScrollIntent,
    messages,
    queueScrollTarget,
    renderedWindow.end,
    setPinnedToBottom,
    setWindowEnd,
  ]);

  const generateHistoryDiagnosticExport = async () => {
    recordHistoryScrollDiagnostic("diagnostic-export", {
      entryCount: historyDiagnosticEntriesRef.current.length,
    });
    const payload = JSON.stringify({
      schema: "history-scroll-v1",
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
    historyDiagnosticEnabledRef.current = false;
    window.sessionStorage.removeItem(HISTORY_SCROLL_DIAGNOSTIC_FLAG);
    setHistoryDiagnosticStatus("诊断已停止；现有快照仍可复制");
  };

  const historyDiagnosticPanel = historyDiagnosticPanelOpen ? (
    <aside
      data-testid="history-scroll-diagnostics"
      className="fixed top-3 right-3 z-50 w-[min(34rem,calc(100vw-1.5rem))] rounded-lg border border-warning-border bg-background/95 p-3 text-xs shadow-lg backdrop-blur"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">历史滚动诊断</span>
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
        {historyDiagnosticEnabledRef.current && (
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
          <EmptyHeader>
            <EmptyMedia variant="icon" className="size-16 rounded-2xl border border-border bg-card shadow-xs">
              <Radio className="h-8 w-8 text-primary" />
            </EmptyMedia>
            <EmptyTitle className="text-base">微博私信 桌面客户端</EmptyTitle>
            <EmptyDescription className="text-sm">
              请在左侧选择会话查看实时消息，支持群聊/私信历史回溯、系统通知推送与消息免打扰。
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
        {historyDiagnosticPanel}
      </>
    );
  }

  const isGroup = contact.user.type === 2;
  const isMuted = contact.isMuted;

  return (
    <main
      ref={paneRef}
      data-testid="message-pane"
      data-conversation-key={conversationKey}
      className="relative flex flex-1 flex-col overflow-hidden bg-background"
    >
      {historyDiagnosticPanel}
      <header className="z-10 flex h-14 flex-shrink-0 items-center justify-between border-b border-border bg-background/90 px-5 backdrop-blur-md select-none">
        <div className="flex min-w-0 items-center gap-3">
          <WeiboAvatar
            src={contact.user.avatar_large || contact.user.profile_image_url}
            name={contact.user.name}
            isGroup={isGroup}
            verified={contact.user.verified}
            verifiedType={contact.user.verified_type}
            size="default"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-base font-semibold text-foreground">
                {contact.user.name}
              </h2>
              {isGroup && (
                <Badge variant="secondary" className="border-border px-1.5 py-0 text-2xs">
                  <Users className="mr-1 h-2.5 w-2.5 text-primary" />
                  群成员
                </Badge>
              )}
              <Badge
                variant="outline"
                className="flex items-center gap-1 px-1.5 py-0 font-mono text-3xs text-success"
              >
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" />
                {isLive ? "真实数据 · 轮询同步" : "连接异常"}
              </Badge>
            </div>
            <p className="truncate text-xs text-muted-foreground">
              {isGroup
                ? "群聊会话 · 实时同步微博数据"
                : contact.user.description || "微博认证用户 · 真实私信会话"}
            </p>
          </div>
        </div>

        <div className="flex flex-shrink-0 items-center gap-2">
          <Button
            type="button"
            size="icon-sm"
            variant={searchOpen ? "secondary" : "outline"}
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

          <Button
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
          </Button>

          {!readError && (currentUnreadCount > 0 || contact.hasMention) && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="mark-read"
              onClick={onMarkRead}
              disabled={readState === "pending"}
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

      {searchOpen && (
        <MessageSearch
          messages={messages}
          query={searchQuery}
          matches={matches}
          activeIndex={safeMatchIndex}
          searching={isSearchPending}
          resultsLimited={searchResultsLimited}
          hasMoreHistory={hasMoreHistory}
          searchExtending={searchExtending}
          searchExtendError={searchExtendError}
          busy={loading || loadingHistory}
          inputRef={searchInputRef}
          onQueryChange={handleQueryChange}
          onActiveIndexChange={setActiveMatchIndex}
          onJump={handleJumpToMatch}
          onExtendHistory={onExtendHistory}
          onClose={handleCloseSearch}
        />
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
            onClick={onMarkRead}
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
          <Button type="button" size="xs" variant="outline" onClick={onRetryMessages}>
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

      {isJumpPillVisible && (
        <div className="pointer-events-none sticky top-2 z-20 mt-2 flex justify-center">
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
          role="log"
          aria-live="polite"
          style={{ overflowAnchor: "none" }}
          // A native scroll container, not `ScrollArea`: the pane reads and writes `scrollTop`
          // directly to hold the reader's place across a history page, and rows call
          // `scrollIntoView` on themselves. A virtualised viewport would put a wrapper between
          // this ref and the element that actually scrolls.
          className="flex-1 overflow-y-auto p-4 select-text sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-center gap-2 pb-4">
            {hasMoreHistory ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="load-history"
                onClick={handleLoadHistory}
                disabled={loadingHistory}
                className="rounded-full text-sm"
              >
                {loadingHistory ? (
                  <>
                    <Spinner className="size-3.5 text-primary" />
                    <span>正在拉取更早消息...</span>
                  </>
                ) : (
                  <>
                    <ArrowUp className="h-3 w-3" />
                    <span>向上滚动自动拉取更早消息</span>
                    <span className="font-mono text-2xs text-muted-foreground">
                      (游标 mid: {messages.length > 0 ? getMessageId(messages[0]) || "0" : "0"})
                    </span>
                  </>
                )}
              </Button>
            ) : (
              <span className="font-mono text-xs text-muted-foreground">
                已到达最早历史消息起点
              </span>
            )}
            {renderedWindow.start > 0 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="show-older-window"
                onClick={handleShowOlderWindow}
                className="rounded-full text-sm"
              >
                <ChevronUp className="h-3 w-3" />
                <span>显示更早的已加载消息</span>
              </Button>
            )}
            <span
              data-testid="message-window-summary"
              className="font-mono text-2xs text-muted-foreground"
            >
              当前显示 {renderedWindow.start + (renderedWindow.messages.length > 0 ? 1 : 0)}–{renderedWindow.end}
              {" / "}{messages.length} 条
            </span>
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
              previousKind === "system-notice" || previousKind === "join-notice";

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

                {isNotice ? (
                  <MessageNotice
                    message={messageItem}
                    presentation={presentation}
                    highlightQuery={highlightQuery}
                  />
                ) : (
                  <MessageBubble
                    message={messageItem}
                    presentation={presentation}
                    currentUser={currentUser}
                    highlightQuery={highlightQuery}
                    onOpenImage={setViewingImageUrl}
                  />
                )}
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
                onClick={handleShowNewerWindow}
                className="rounded-full text-sm"
              >
                <ChevronDown className="h-3 w-3" />
                <span>显示更新的已加载消息</span>
              </Button>
            </div>
          )}
          <div id="messages-end" ref={messagesEndRef} />
        </div>
      )}

      {showScrollBottom && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={handleScrollToBottom}
          title="回到最新消息"
          className={cn(
            "absolute right-6 bottom-12 z-20 rounded-full text-sm font-medium shadow-md select-none",
            "hover:scale-105 active:scale-95"
          )}
        >
          <ChevronDown className="h-3.5 w-3.5 text-primary" />
          <span>回到最新</span>
        </Button>
      )}

      <footer className="flex flex-shrink-0 items-center justify-between border-t border-border bg-surface-raised px-4 py-2 text-sm text-muted-foreground select-none">
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="border-primary/40 bg-accent text-2xs font-semibold text-accent-foreground">
            微博数据流
          </Badge>
          <span className="text-xs text-secondary-foreground">
            支持真图渲染、撤回存档显示、智能时态与官方已读消除游标
          </span>
        </div>
        <div className="flex items-center gap-2">
          {messages.length > 0 && (
            <span className="font-mono text-2xs text-muted-foreground">
              最早 {formatSmartTime(messages[0].time || messages[0].created_at)}
            </span>
          )}
          <span className="font-mono text-2xs text-muted-foreground">
            {messages.length} 条消息
          </span>
        </div>
      </footer>

      <ImageViewerModal
        isOpen={Boolean(viewingImageUrl)}
        imageUrl={viewingImageUrl}
        onClose={() => {
          setViewingImageUrl(null);
        }}
      />
    </main>
  );
});

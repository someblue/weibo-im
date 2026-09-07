"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { getMessageId, isMessageMention } from "@/domain/im/message";
import { searchLoadedMessages, type SearchMatch } from "@/domain/im/search";
import { cn, formatSmartTime } from "@/lib/utils";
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

export function MessagePane({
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
  const [activeMatchIndex, setActiveMatchIndex] = useState<number>(0);
  const [flashedMessageId, setFlashedMessageId] = useState<string | null>(null);

  const paneRef = useRef<HTMLElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const streamContainerRef = useRef<HTMLDivElement>(null);
  const unreadDividerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const previousScrollHeightRef = useRef<number>(0);
  const flashTimerRef = useRef<number | null>(null);

  const currentUnreadCount = contact?.unread_count || 0;
  const hasUnreadAtOpen = initialUnreadCount > 0;
  const unreadBoundaryIndex = hasUnreadAtOpen
    ? (unreadBoundaryId ? messages.findIndex(message => getMessageId(message) === unreadBoundaryId) : Math.max(0, messages.length - initialUnreadCount))
    : -1;
  const isJumpPillVisible =
    hasUnreadAtOpen &&
    dismissedJumpKey !== conversationKey &&
    messages.length > 0;

  const matches = useMemo(
    () => (searchOpen ? searchLoadedMessages(messages, searchQuery) : []),
    [searchOpen, messages, searchQuery]
  );
  // The window can shrink under the cursor (a shorter query, a conversation reload), so the index
  // is clamped on read rather than trusted to have been corrected by whoever last changed it.
  const safeMatchIndex = matches.length === 0 ? 0 : Math.min(activeMatchIndex, matches.length - 1);
  const highlightQuery = searchOpen ? searchQuery : undefined;

  useEffect(() => {
    if (hasUnreadAtOpen && unreadDividerRef.current) {
      unreadDividerRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [conversationKey, hasUnreadAtOpen, loading]);

  useEffect(() => {
    if (loadingHistory && streamContainerRef.current) {
      previousScrollHeightRef.current = streamContainerRef.current.scrollHeight;
    }
  }, [loadingHistory]);

  useEffect(() => {
    if (!loadingHistory && previousScrollHeightRef.current > 0 && streamContainerRef.current) {
      const heightDifference = streamContainerRef.current.scrollHeight - previousScrollHeightRef.current;
      if (heightDifference > 0) {
        streamContainerRef.current.scrollTop += heightDifference;
      }
      previousScrollHeightRef.current = 0;
    }
  }, [messages.length, loadingHistory]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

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

  const handleScroll = () => {
    if (!streamContainerRef.current) {
      return;
    }
    const { scrollTop, scrollHeight, clientHeight } = streamContainerRef.current;
    const distanceFromBottom = scrollHeight - scrollTop - clientHeight;
    setShowScrollBottom(distanceFromBottom > 240);

    if (distanceFromBottom < 100 && conversationKey) {
      setDismissedJumpKey(conversationKey);
    }
  };

  const handleJumpToUnread = () => {
    if (unreadDividerRef.current) {
      unreadDividerRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
      if (conversationKey) {
        setDismissedJumpKey(conversationKey);
      }
    }
  };

  const handleScrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  const handleCloseSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
    setActiveMatchIndex(0);
  }, []);

  const handleQueryChange = useCallback((value: string) => {
    setSearchQuery(value);
    setActiveMatchIndex(0);
  }, []);

  const handleJumpToMatch = useCallback((match: SearchMatch) => {
    if (!match.messageId) {
      return;
    }
    // `getElementById` rather than a selector: message ids come from upstream and are not
    // guaranteed to be valid CSS identifiers.
    document.getElementById(messageDomId(match.messageId))?.scrollIntoView({ block: "center" });
    setFlashedMessageId(match.messageId);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      setFlashedMessageId(null);
      flashTimerRef.current = null;
    }, JUMP_FLASH_MS);
  }, []);

  if (!contact || !conversationKey) {
    return (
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
          role="log"
          aria-live="polite"
          // A native scroll container, not `ScrollArea`: the pane reads and writes `scrollTop`
          // directly to hold the reader's place across a history page, and rows call
          // `scrollIntoView` on themselves. A virtualised viewport would put a wrapper between
          // this ref and the element that actually scrolls.
          className="flex-1 overflow-y-auto p-4 select-text sm:p-6"
        >
          <div className="flex justify-center pb-4">
            {hasMoreHistory ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="load-history"
                onClick={onLoadHistory}
                disabled={loadingHistory}
                className="rounded-full text-sm"
              >
                {loadingHistory ? (
                  <>
                    <Spinner className="size-3.5 text-primary" />
                    <span>正在拉取历史消息...</span>
                  </>
                ) : (
                  <>
                    <ArrowUp className="h-3 w-3" />
                    <span>点击拉取更早历史消息</span>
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
          </div>

          {messages.map((messageItem, messageIndex) => {
            const messageIdentifier = getMessageId(messageItem) || String(messageIndex);
            const kind = resolveMessageKind(messageItem);
            const previousMessage = messageIndex > 0 ? messages[messageIndex - 1] : null;

            const isSelf = Boolean(messageItem.isSelf);
            const currentSenderId =
              messageItem.sender_id ||
              messageItem.from_uid ||
              messageItem.from_user?.id ||
              (isSelf ? "self" : "other");
            const previousSenderId = previousMessage
              ? previousMessage.sender_id ||
                previousMessage.from_uid ||
                previousMessage.from_user?.id ||
                (previousMessage.isSelf ? "self" : "other")
              : null;
            const isSameSender =
              previousMessage && String(currentSenderId) === String(previousSenderId);

            const currentMinute = messageItem.time
              ? Math.floor(messageItem.time / 60)
              : messageItem.created_at;
            const previousMinute = previousMessage
              ? previousMessage.time
                ? Math.floor(previousMessage.time / 60)
                : previousMessage.created_at
              : "";
            const isSameMinute = previousMessage && currentMinute === previousMinute;

            const isUnreadFirst = hasUnreadAtOpen && messageIndex === unreadBoundaryIndex;

            const presentation: MessagePresentation = {
              kind,
              testId: "message-" + messageIdentifier,
              domId: messageDomId(messageIdentifier),
              isSelf,
              isMentioned: isMessageMention(messageItem, currentUser?.screen_name),
              isGroupContinued: Boolean(isSameSender && isSameMinute && !isUnreadFirst),
              isFlashed: flashedMessageId === messageIdentifier,
            };
            const isNotice = kind === "system-notice" || kind === "join-notice";

            return (
              <React.Fragment key={messageIdentifier}>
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
          <div ref={messagesEndRef} />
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
}

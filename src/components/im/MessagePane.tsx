"use client";

import React, { useState, useRef, useEffect } from "react";
import { WeiboContact, WeiboMessage } from "@/types/im";
import { Badge } from "@/components/ui/badge";
import {
  Bell,
  BellOff,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Volume2,
  ExternalLink,
  Users,
  Loader2,
  Radio,
  ArrowDown,
  Image as ImageIcon,
  AlertCircle,
  RefreshCw,
} from "lucide-react";
import { WeiboAvatar } from "./WeiboAvatar";
import { ImageViewerModal } from "./ImageViewerModal";
import { formatSmartTime } from "@/lib/utils";
import {
  getMessageId,
  isMessageMention,
  isMessageRecalled,
  resolveImageUrl,
} from "@/domain/im/message";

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
  currentUser?: { name?: string; screen_name?: string; avatar?: string } | null;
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
}: MessagePaneProps) {
  const [bulletinExpanded, setBulletinExpanded] = useState<boolean>(false);
  const [showScrollBottom, setShowScrollBottom] = useState<boolean>(false);
  const [dismissedJumpKey, setDismissedJumpKey] = useState<string | null>(null);
  const [viewingImageUrl, setViewingImageUrl] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const streamContainerRef = useRef<HTMLDivElement>(null);
  const unreadDividerRef = useRef<HTMLDivElement>(null);
  const previousScrollHeightRef = useRef<number>(0);

  const currentUnreadCount = contact?.unread_count || 0;
  const hasUnreadAtOpen = initialUnreadCount > 0;
  const unreadBoundaryIndex = hasUnreadAtOpen
    ? (unreadBoundaryId ? messages.findIndex(message => getMessageId(message) === unreadBoundaryId) : Math.max(0, messages.length - initialUnreadCount))
    : -1;
  const isJumpPillVisible =
    hasUnreadAtOpen &&
    dismissedJumpKey !== conversationKey &&
    messages.length > 0;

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

  if (!contact || !conversationKey) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-[#FAF8F5] text-stone-400 select-none p-6">
        <div className="h-16 w-16 rounded-2xl bg-white border border-[#E7E1D8] shadow-xs flex items-center justify-center mb-4 text-stone-400">
          <Radio className="h-8 w-8 text-orange-500" />
        </div>
        <h3 className="text-sm font-semibold text-stone-800 mb-1">
          微博私信 桌面客户端
        </h3>
        <p className="text-xs text-stone-500 max-w-sm text-center">
          请在左侧选择会话查看实时消息，支持群聊/私信历史回溯、系统通知推送与消息免打扰。
        </p>
      </div>
    );
  }

  const isGroup = contact.user.type === 2;
  const isMuted = contact.isMuted;

  return (
    <main
      data-testid="message-pane"
      data-conversation-key={conversationKey}
      className="flex-1 flex flex-col bg-[#FAF8F5] overflow-hidden relative"
    >
      <header className="h-14 px-5 border-b border-[#E5DFD5] bg-[#FAF8F5]/90 backdrop-blur-md flex items-center justify-between z-10 select-none flex-shrink-0">
        <div className="flex items-center gap-3 min-w-0">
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
              <h2 className="text-sm font-semibold text-stone-900 truncate">
                {contact.user.name}
              </h2>
              {isGroup && (
                <Badge
                  variant="secondary"
                  className="text-[10px] px-1.5 py-0 bg-[#EFEAE1] text-stone-700 border-[#E2DBD0]"
                >
                  <Users className="h-2.5 w-2.5 mr-1 text-orange-600" />
                  群成员
                </Badge>
              )}
              <Badge
                variant="outline"
                className="text-[9px] px-1.5 py-0 bg-emerald-50 text-emerald-700 border-emerald-300 flex items-center gap-1 font-mono"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                {isLive ? "真实数据 · 轮询同步" : "连接异常"}
              </Badge>
            </div>
            <p className="text-[11px] text-stone-500 truncate">
              {isGroup
                ? "群聊会话 · 实时同步微博数据"
                : contact.user.description || "微博认证用户 · 真实私信会话"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            onClick={() => onToggleMute(conversationKey)}
            className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-all border shadow-2xs cursor-pointer ${
              isMuted
                ? "bg-rose-50 border-rose-200 text-rose-700"
                : "bg-white border-[#E2DBD0] text-stone-700 hover:bg-[#F5F2EC]"
            }`}
            title={isMuted ? "点击开启消息提醒" : "点击开启消息免打扰"}
          >
            {isMuted ? (
              <>
                <BellOff className="h-3.5 w-3.5 text-rose-600" />
                <span>免打扰已开启</span>
              </>
            ) : (
              <>
                <Bell className="h-3.5 w-3.5 text-stone-500" />
                <span>接收消息提醒</span>
              </>
            )}
          </button>

          {!readError && (currentUnreadCount > 0 || contact.hasMention) && (
            <button
              data-testid="mark-read"
              onClick={onMarkRead}
              disabled={readState === "pending"}
              className="px-2.5 py-1 rounded-md text-xs font-medium bg-white hover:bg-stone-50 border border-[#E2DBD0] text-stone-700 flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer disabled:opacity-50"
              title="消除会话已读游标"
            >
              {readState === "pending" ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-500" />
                  <span>正在同步...</span>
                </>
              ) : (
                <>
                  <CheckCheck className="h-3.5 w-3.5 text-emerald-600" />
                  <span>标为已读</span>
                </>
              )}
            </button>
          )}
        </div>
      </header>

      {readError && (
        <div
          data-testid="read-error"
          role="alert"
          className="bg-rose-50 border-b border-rose-200 px-4 py-2 text-xs text-rose-800 flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <AlertCircle className="h-4 w-4 text-rose-600 flex-shrink-0" />
            <span className="truncate">已读同步失败: {readError}</span>
          </div>
          <button
            data-testid="mark-read"
            onClick={onMarkRead}
            className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-medium flex items-center gap-1 flex-shrink-0 cursor-pointer shadow-2xs"
          >
            <RefreshCw className="h-3 w-3" />
            <span>重试已读</span>
          </button>
        </div>
      )}

      {error && (
        <div
          data-testid="messages-error"
          role="alert"
          className="bg-amber-50 border-b border-amber-200 px-4 py-2 text-xs text-amber-900 flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <AlertCircle className="h-4 w-4 text-amber-600 flex-shrink-0" />
            <span className="truncate">消息加载失败: {error}</span>
          </div>
          <button
            onClick={onRetryMessages}
            className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-medium flex items-center gap-1 flex-shrink-0 cursor-pointer shadow-2xs"
          >
            <RefreshCw className="h-3 w-3" />
            <span>重试加载</span>
          </button>
        </div>
      )}

      {contact.bulletin && (
        <div className="bg-[#FFFBEB] border-b border-[#FDE68A] px-4 py-2 text-xs text-amber-900 flex items-start justify-between gap-3 select-text shadow-2xs flex-shrink-0">
          <div className="flex items-start gap-2 min-w-0">
            <Volume2 className="h-3.5 w-3.5 text-amber-600 flex-shrink-0 mt-0.5" />
            <div className="min-w-0">
              <span className="font-semibold text-amber-800">群公告：</span>
              <span className={bulletinExpanded ? "" : "line-clamp-1 text-amber-900/90"}>
                {contact.bulletin?.content || ""}
              </span>
            </div>
          </div>
          <button
            onClick={() => setBulletinExpanded(!bulletinExpanded)}
            className="text-[11px] text-amber-700 hover:text-amber-900 flex items-center gap-0.5 flex-shrink-0 font-medium cursor-pointer"
          >
            {bulletinExpanded ? (
              <>
                收起 <ChevronUp className="h-3 w-3" />
              </>
            ) : (
              <>
                展开 <ChevronDown className="h-3 w-3" />
              </>
            )}
          </button>
        </div>
      )}

      {isJumpPillVisible && (
        <div className="sticky top-2 z-20 flex justify-center pointer-events-none mt-2">
          <button
            onClick={handleJumpToUnread}
            className="pointer-events-auto flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold shadow-md transition-all cursor-pointer hover:scale-105 active:scale-95"
          >
            <ArrowDown className="h-3.5 w-3.5 animate-bounce" />
            <span>打开时有 {initialUnreadCount} 条未读 · 点击定位</span>
          </button>
        </div>
      )}

      {loading && messages.length === 0 ? (
        <div
          data-testid="messages-loading"
          className="flex-1 flex flex-col items-center justify-center p-8 text-stone-400 gap-2"
        >
          <Loader2 className="h-6 w-6 animate-spin text-orange-500" />
          <span className="text-xs">正在加载消息记录...</span>
        </div>
      ) : (
        <div
          ref={streamContainerRef}
          onScroll={handleScroll}
          role="log"
          aria-live="polite"
          className="flex-1 overflow-y-auto p-4 sm:p-6 select-text"
        >
          <div className="flex justify-center pb-4">
            {hasMoreHistory ? (
              <button
                data-testid="load-history"
                onClick={onLoadHistory}
                disabled={loadingHistory}
                className="px-3.5 py-1.5 rounded-full text-xs font-medium bg-white hover:bg-[#F5F2EC] border border-[#E2DBD0] text-stone-600 hover:text-stone-900 flex items-center gap-1.5 transition-all shadow-xs disabled:opacity-50 cursor-pointer"
              >
                {loadingHistory ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-500" />
                    <span>正在拉取历史消息...</span>
                  </>
                ) : (
                  <>
                    <span>↑ 点击拉取更早历史消息</span>
                    <span className="text-[10px] text-stone-400 font-mono">
                      (游标 mid: {getMessageId(messages[0] || {}) || "0"})
                    </span>
                  </>
                )}
              </button>
            ) : (
              <span className="text-[11px] text-stone-400 font-mono">
                已到达最早历史消息起点
              </span>
            )}
          </div>

          {messages.map((messageItem, messageIndex) => {
            const bodyString = messageItem.text || messageItem.content || "";
            if (bodyString.includes("粉丝群")) {
              return null;
            }

            if (messageItem.isJoinNotice) {
              return (
                <div
                  key={getMessageId(messageItem) || String(messageIndex)}
                  className="flex justify-center my-2 select-none"
                >
                  <span className="text-[11px] text-stone-400 bg-[#EFEAE1]/70 px-3 py-0.5 rounded-full">
                    {bodyString}
                  </span>
                </div>
              );
            }

            const isSelf = Boolean(messageItem.isSelf);
            const previousMessage = messageIndex > 0 ? messages[messageIndex - 1] : null;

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

            const isUnreadFirst =
              hasUnreadAtOpen && messageIndex === unreadBoundaryIndex;
            const isGroupContinued =
              isSameSender && isSameMinute && !isUnreadFirst;

            const hasMentionMe = isMessageMention(messageItem, currentUser?.screen_name);
            const isRecalled = isMessageRecalled(messageItem);
            const resolvedImage = resolveImageUrl(messageItem);
            const smartTimeDisplay = formatSmartTime(
              messageItem.time || messageItem.created_at
            );
            const messageIdentifier = getMessageId(messageItem) || String(messageIndex);

            return (
              <React.Fragment key={messageIdentifier}>
                {isUnreadFirst && (
                  <div
                    ref={unreadDividerRef}
                    id="unread-divider"
                    className="my-4 flex items-center gap-3 select-none"
                  >
                    <div className="h-px flex-1 bg-amber-400/60" />
                    <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 border border-amber-300 text-[11px] font-semibold text-amber-900 shadow-2xs">
                      <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                      本次打开时未读 ({initialUnreadCount} 条)
                    </div>
                    <div className="h-px flex-1 bg-amber-400/60" />
                  </div>
                )}

                <div
                  data-testid={"message-" + messageIdentifier}
                  className={`group flex items-start gap-2.5 max-w-[85%] sm:max-w-[75%] ${
                    isGroupContinued ? "mt-1" : "mt-3"
                  } ${isSelf ? "ml-auto flex-row-reverse" : "mr-auto"}`}
                >
                  {!isGroupContinued ? (
                    <WeiboAvatar
                      src={
                        isSelf
                          ? currentUser?.avatar ||
                            "https://tvax1.sinaimg.cn/default/images/default_avatar_male_50.gif"
                          : messageItem.from_user?.avatar_large ||
                            messageItem.from_user?.profile_image_url ||
                            messageItem.sender?.avatar_large
                      }
                      name={
                        isSelf
                          ? currentUser?.name || "我"
                          : messageItem.sender_screen_name ||
                            messageItem.from_user?.name ||
                            "群成员"
                      }
                      size="sm"
                      className="mt-0.5"
                    />
                  ) : (
                    <div className="w-8 flex-shrink-0 flex justify-center items-center">
                      <span className="text-[9px] text-stone-400 opacity-0 group-hover:opacity-100 transition-opacity font-mono select-none">
                        {smartTimeDisplay}
                      </span>
                    </div>
                  )}

                  <div className="flex flex-col min-w-0">
                    {!isSelf && !isGroupContinued && (
                      <div className="flex items-center gap-1.5 mb-1 px-1">
                        <span className="text-[11px] font-semibold text-stone-800">
                          {messageItem.sender_screen_name ||
                            messageItem.from_user?.screen_name ||
                            messageItem.from_user?.name ||
                            "群成员"}
                        </span>
                        <span className="text-[10px] text-stone-400 font-mono">
                          {smartTimeDisplay}
                        </span>
                      </div>
                    )}

                    <div
                      className={`px-3.5 py-2 rounded-2xl text-xs leading-relaxed break-words shadow-2xs border transition-colors ${
                        isSelf
                          ? "bg-[#FFF7ED] border-[#FDBA74] text-stone-900 rounded-tr-xs"
                          : hasMentionMe
                          ? "bg-[#FEF3C7] text-stone-900 border-amber-400 rounded-tl-xs ring-1 ring-amber-400/40"
                          : isRecalled
                          ? "bg-rose-50/80 text-stone-700 border-rose-200 rounded-tl-xs"
                          : "bg-white text-stone-900 border-[#E7E1D8] rounded-tl-xs"
                      }`}
                    >
                      {hasMentionMe && (
                        <div className="text-[10px] font-bold text-orange-700 mb-0.5 flex items-center gap-1">
                          <span>@提到你</span>
                        </div>
                      )}

                      {isRecalled && (
                        <div className="mb-1 flex items-center gap-1">
                          <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-rose-100 text-rose-700 border border-rose-300 select-none">
                            已撤回
                          </span>
                          <span className="text-[10px] text-rose-600/80">
                            (历史存档内容)
                          </span>
                        </div>
                      )}

                      {messageItem.text !== "分享图片" && (
                        <div>{messageItem.text || messageItem.content}</div>
                      )}

                      {resolvedImage && (
                        <div className="mt-1.5 rounded-xl overflow-hidden border border-[#E7E1D8] max-w-sm bg-stone-50 shadow-2xs">
                          <img
                            src={"/api/avatar?url=" + encodeURIComponent(resolvedImage)}
                            alt="分享图片"
                            className="w-full max-h-72 object-contain hover:scale-101 transition-transform cursor-zoom-in"
                            onClick={() => setViewingImageUrl(resolvedImage)}
                          />
                          <div className="p-1.5 bg-stone-50/90 border-t border-stone-200 flex items-center justify-between text-[10px] text-stone-400">
                            <span className="flex items-center gap-1">
                              <ImageIcon className="h-3 w-3 text-orange-500" />
                              <span>微博图片</span>
                            </span>
                            <span
                              className="hover:text-stone-700 cursor-pointer"
                              onClick={() => setViewingImageUrl(resolvedImage)}
                            >
                              点击放大预览
                            </span>
                          </div>
                        </div>
                      )}

                      {messageItem.url_objects && messageItem.url_objects.length > 0 && (
                        <div className="mt-2 space-y-1.5">
                          {messageItem.url_objects.map((urlObject, objectIndex) => {
                            const article = urlObject.object?.object;
                            if (!article && !urlObject.url_ori) {
                              return null;
                            }
                            return (
                              <a
                                key={objectIndex}
                                href={article?.target_url || urlObject.url_ori}
                                target="_blank"
                                rel="noreferrer"
                                className="p-2 rounded-lg bg-[#FAF8F5] border border-[#E7E1D8] flex items-center gap-2.5 hover:border-orange-300 transition-colors group/card block text-left"
                              >
                                {article?.image?.url && (
                                  <img
                                    src={"/api/avatar?url=" + encodeURIComponent(article.image.url)}
                                    alt="缩略图"
                                    className="h-10 w-10 rounded object-cover flex-shrink-0"
                                  />
                                )}
                                <div className="flex-1 min-w-0">
                                  <p className="text-[11px] font-medium text-stone-900 truncate group-hover/card:text-orange-600 transition-colors">
                                    {article?.display_name || "网页卡片分享"}
                                  </p>
                                  {article?.summary && (
                                    <p className="text-[10px] text-stone-500 line-clamp-1">
                                      {article.summary}
                                    </p>
                                  )}
                                </div>
                                <ExternalLink className="h-3 w-3 text-stone-400 flex-shrink-0 group-hover/card:text-orange-500" />
                              </a>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </React.Fragment>
            );
          })}
          <div ref={messagesEndRef} />
        </div>
      )}

      {showScrollBottom && (
        <button
          onClick={handleScrollToBottom}
          className="absolute bottom-12 right-6 z-20 px-3 py-1.5 rounded-full bg-white border border-[#E2DBD0] text-stone-700 shadow-md hover:bg-[#FAF8F5] transition-all flex items-center gap-1.5 text-xs font-medium cursor-pointer hover:scale-105 active:scale-95 select-none"
          title="回到最新消息"
        >
          <ChevronDown className="h-3.5 w-3.5 text-orange-600" />
          <span>回到最新</span>
        </button>
      )}

      <footer className="px-4 py-2 bg-[#F5F2EC] border-t border-[#E5DFD5] flex items-center justify-between text-xs text-stone-500 select-none flex-shrink-0">
        <div className="flex items-center gap-2">
          <Badge
            variant="outline"
            className="text-[10px] font-semibold text-orange-700 border-orange-300 bg-orange-50"
          >
            微博数据流
          </Badge>
          <span className="text-[11px] text-stone-600">
            支持真图渲染、撤回存档显示、智能时态与官方已读消除游标
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-stone-500 font-mono">
            {messages.length} 条消息
          </span>
        </div>
      </footer>

      <ImageViewerModal
        isOpen={Boolean(viewingImageUrl)}
        imageUrl={viewingImageUrl}
        onClose={() => setViewingImageUrl(null)}
      />
    </main>
  );
}

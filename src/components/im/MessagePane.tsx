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
  Zap,
  Radio,
  ArrowDown,
  Image as ImageIcon
} from "lucide-react";
import { WeiboAvatar } from "./WeiboAvatar";
import { ImageViewerModal } from "./ImageViewerModal";
import { formatSmartTime } from "@/lib/utils";

interface MessagePaneProps {
  contact: WeiboContact | null;
  messages: WeiboMessage[];
  loadingHistory: boolean;
  hasMoreHistory: boolean;
  onLoadHistory: () => void;
  onToggleMute: (contactId: number | string) => void;
  onMarkRead: (contactId: number | string) => void;
  onSimulateMessage: (contactId: number | string, isMention: boolean) => void;
  isLive?: boolean;
}

export function MessagePane({
  contact,
  messages,
  loadingHistory,
  hasMoreHistory,
  onLoadHistory,
  onToggleMute,
  onMarkRead,
  onSimulateMessage,
  isLive = true,
}: MessagePaneProps) {
  const [bulletinExpanded, setBulletinExpanded] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [dismissedJumpId, setDismissedJumpId] = useState<string | number | null>(null);
  const [viewingImageUrl, setViewingImageUrl] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const streamContainerRef = useRef<HTMLDivElement>(null);
  const unreadDividerRef = useRef<HTMLDivElement>(null);
  const prevScrollHeightRef = useRef<number>(0);

  const unreadCount = contact?.unread_count || 0;
  const hasUnread = unreadCount > 0;
  const firstUnreadIndex = hasUnread ? Math.max(0, messages.length - unreadCount) : -1;
  const isJumpPillVisible = hasUnread && dismissedJumpId !== contact?.user.id;

  // Local storage message cache to archive recalled messages
  useEffect(() => {
    if (messages.length > 0 && typeof window !== "undefined") {
      try {
        const stored = JSON.parse(localStorage.getItem("weibo_cached_history") || "{}");
        let updated = false;
        for (const m of messages) {
          if (m.id && (m.content || m.text) && !m.isRecalled) {
            stored[String(m.id)] = {
              text: m.content || m.text,
              imageUrl: m.imageUrl,
              time: m.time,
              sender_screen_name: m.sender_screen_name,
            };
            updated = true;
          }
        }
        if (updated) {
          localStorage.setItem("weibo_cached_history", JSON.stringify(stored));
        }
      } catch {
        // ignore localStorage quota
      }
    }
  }, [messages]);

  // On contact switch or initial mount, auto-scroll to unread divider or bottom
  useEffect(() => {
    if (hasUnread && unreadDividerRef.current) {
      unreadDividerRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [contact?.user.id, hasUnread]);

  // Maintain scroll position when history messages prepend
  useEffect(() => {
    if (loadingHistory && streamContainerRef.current) {
      prevScrollHeightRef.current = streamContainerRef.current.scrollHeight;
    }
  }, [loadingHistory]);

  useEffect(() => {
    if (!loadingHistory && prevScrollHeightRef.current > 0 && streamContainerRef.current) {
      const diff = streamContainerRef.current.scrollHeight - prevScrollHeightRef.current;
      if (diff > 0) {
        streamContainerRef.current.scrollTop += diff;
      }
      prevScrollHeightRef.current = 0;
    }
  }, [messages.length, loadingHistory]);

  const handleScroll = () => {
    if (!streamContainerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = streamContainerRef.current;
    const distFromBottom = scrollHeight - scrollTop - clientHeight;
    setShowScrollBottom(distFromBottom > 240);

    if (distFromBottom < 100 && contact?.user.id) {
      setDismissedJumpId(contact.user.id);
    }
  };

  const handleJumpToUnread = () => {
    if (unreadDividerRef.current) {
      unreadDividerRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
      if (contact?.user.id) {
        setDismissedJumpId(contact.user.id);
      }
    }
  };

  const handleScrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  if (!contact) {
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
    <main className="flex-1 flex flex-col bg-[#FAF8F5] overflow-hidden relative">
      {/* Pane Header */}
      <header className="h-14 px-5 border-b border-[#E5DFD5] bg-[#FAF8F5]/90 backdrop-blur-md flex items-center justify-between z-10 select-none">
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
                  339 人
                </Badge>
              )}
              <Badge
                variant="outline"
                className="text-[9px] px-1.5 py-0 bg-emerald-50 text-emerald-700 border-emerald-300 flex items-center gap-1 font-mono"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                {isLive ? "实时数据已连接" : "离线缓存"}
              </Badge>
            </div>
            <p className="text-[11px] text-stone-500 truncate">
              {isGroup
                ? "管理员：河湾组员 等 3 人 · 实时同步微博接口数据中"
                : contact.user.description || "微博认证用户 · 真实私信接口会话"}
            </p>
          </div>
        </div>

        {/* Header Controls */}
        <div className="flex items-center gap-2">
          {/* Mute Toggle */}
          <button
            onClick={() => onToggleMute(contact.user.id)}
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

          {/* Mark Read */}
          {hasUnread && (
            <button
              onClick={() => onMarkRead(contact.user.id)}
              className="px-2.5 py-1 rounded-md text-xs font-medium bg-white hover:bg-stone-50 border border-[#E2DBD0] text-stone-700 flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
              title="消除会话已读游标"
            >
              <CheckCheck className="h-3.5 w-3.5 text-emerald-600" />
              <span>标为已读</span>
            </button>
          )}

          {/* Simulate New Message Trigger */}
          <div className="flex items-center rounded-md bg-white border border-[#E2DBD0] p-0.5 shadow-2xs">
            <button
              onClick={() => onSimulateMessage(contact.user.id, false)}
              className="px-2 py-0.8 rounded text-[11px] text-stone-700 hover:text-orange-600 hover:bg-orange-50 flex items-center gap-1 transition-colors cursor-pointer"
              title="测试普通消息到达与系统通知"
            >
              <Zap className="h-3 w-3 text-orange-500" />
              <span>模拟新消息</span>
            </button>
            <button
              onClick={() => onSimulateMessage(contact.user.id, true)}
              className="px-1.5 py-0.8 rounded text-[10px] text-orange-600 hover:bg-orange-100 font-bold transition-colors cursor-pointer"
              title="测试 @有人@我 强提醒消息"
            >
              @我
            </button>
          </div>
        </div>
      </header>

      {/* Pinned Bulletin / Announcement */}
      {contact.bulletin && (
        <div className="bg-[#FFFBEB] border-b border-[#FDE68A] px-4 py-2 text-xs text-amber-900 flex items-start justify-between gap-3 select-text shadow-2xs">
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

      {/* Floating Jump to Unread Pill */}
      {hasUnread && isJumpPillVisible && (
        <div className="sticky top-2 z-20 flex justify-center pointer-events-none mt-2">
          <button
            onClick={handleJumpToUnread}
            className="pointer-events-auto flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold shadow-md transition-all cursor-pointer hover:scale-105 active:scale-95"
          >
            <ArrowDown className="h-3.5 w-3.5 animate-bounce" />
            <span>有 {unreadCount} 条未读消息 · 点击直达</span>
          </button>
        </div>
      )}

      {/* Message Stream */}
      <div
        ref={streamContainerRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        className="flex-1 overflow-y-auto p-4 sm:p-6 select-text"
      >
        {/* Load More History Button (At the Top) */}
        <div className="flex justify-center pb-4">
          {hasMoreHistory ? (
            <button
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
                    (游标 mid: {messages[0]?.id || "0"})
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

        {/* Messages List */}
        {messages.map((msg, index) => {
          // Skip fan group notifications completely (Requirement 6)
          if (msg.text?.includes("粉丝群") || msg.content?.includes("粉丝群")) {
            return null;
          }

          // New member join notices: render centered in a subtle, quiet way (Requirement 5)
          if (msg.isJoinNotice) {
            return (
              <div key={String(msg.id || index)} className="flex justify-center my-2 select-none">
                <span className="text-[11px] text-stone-400 bg-[#EFEAE1]/70 px-3 py-0.5 rounded-full">
                  {msg.text || msg.content}
                </span>
              </div>
            );
          }

          const isSelf = Boolean(msg.isSelf);
          const prevMsg = index > 0 ? messages[index - 1] : null;

          // Check if same sender
          const currentSenderId =
            msg.sender_id || msg.from_uid || msg.from_user?.id || (isSelf ? "self" : "other");
          const prevSenderId = prevMsg
            ? prevMsg.sender_id || prevMsg.from_uid || prevMsg.from_user?.id || (prevMsg.isSelf ? "self" : "other")
            : null;
          const isSameSender = prevMsg && String(currentSenderId) === String(prevSenderId);

          // Check if same minute
          const currentMinute = msg.time ? Math.floor(msg.time / 60) : msg.created_at;
          const prevMinute = prevMsg ? (prevMsg.time ? Math.floor(prevMsg.time / 60) : prevMsg.created_at) : "";
          const isSameMinute = prevMsg && currentMinute === prevMinute;

          const isUnreadFirst = hasUnread && index === firstUnreadIndex;

          // Consecutive message clustering rule (Requirement 2):
          // No duplicate avatar/name in same minute from same sender
          const isGroupContinued = isSameSender && isSameMinute && !isUnreadFirst;

          const hasMentionMe =
            msg.text?.includes("@DemoMember") ||
            msg.content?.includes("@DemoMember") ||
            msg.group_chat_xinfo?.at === 1;

          // Check if this message was recalled (Requirement 4)
          const isRecalled = Boolean(msg.isRecalled || msg.recall_status === 1);

          // Resolve image URL (Requirement 2)
          let resolvedImageUrl = msg.imageUrl;
          if (!resolvedImageUrl && msg.fids && msg.fids.length > 0) {
            resolvedImageUrl = `https://upload.api.weibo.com/2/mss/msget?fid=${msg.fids[0]}&source=209678993`;
          }

          const smartTimeStr = formatSmartTime(msg.time || msg.created_at);

          return (
            <React.Fragment key={String(msg.id || index)}>
              {/* Unread Message Boundary Line */}
              {isUnreadFirst && (
                <div
                  ref={unreadDividerRef}
                  id="unread-divider"
                  className="my-4 flex items-center gap-3 select-none"
                >
                  <div className="h-px flex-1 bg-amber-400/60"></div>
                  <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 border border-amber-300 text-[11px] font-semibold text-amber-900 shadow-2xs">
                    <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse"></span>
                    以下为未读消息 ({unreadCount} 条新消息)
                  </div>
                  <div className="h-px flex-1 bg-amber-400/60"></div>
                </div>
              )}

              {/* Message Row */}
              <div
                className={`group flex items-start gap-2.5 max-w-[85%] sm:max-w-[75%] ${
                  isGroupContinued ? "mt-1" : "mt-3"
                } ${isSelf ? "ml-auto flex-row-reverse" : "mr-auto"}`}
              >
                {/* Avatar Column */}
                {!isGroupContinued ? (
                  <WeiboAvatar
                    src={
                      isSelf
                        ? "https://tva4.sinaimg.cn/crop.0.0.199.199.50/a8b75167gw1e6slhxc191j205k05kwen.jpg"
                        : msg.from_user?.avatar_large ||
                          msg.from_user?.profile_image_url ||
                          msg.sender?.avatar_large
                    }
                    name={
                      isSelf
                        ? "DemoMember"
                        : msg.sender_screen_name || msg.from_user?.name || "群成员"
                    }
                    size="sm"
                    className="mt-0.5"
                  />
                ) : (
                  <div className="w-8 flex-shrink-0 flex justify-center items-center">
                    <span className="text-[9px] text-stone-400 opacity-0 group-hover:opacity-100 transition-opacity font-mono select-none">
                      {smartTimeStr}
                    </span>
                  </div>
                )}

                {/* Message Content Stack */}
                <div className="flex flex-col min-w-0">
                  {/* Sender Name & Smart Time (Requirement 3) */}
                  {!isSelf && !isGroupContinued && (
                    <div className="flex items-center gap-1.5 mb-1 px-1">
                      <span className="text-[11px] font-semibold text-stone-800">
                        {msg.sender_screen_name ||
                          msg.from_user?.screen_name ||
                          "群成员"}
                      </span>
                      <span className="text-[10px] text-stone-400 font-mono">
                        {smartTimeStr}
                      </span>
                    </div>
                  )}

                  {/* Bubble */}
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
                    {/* Mention Tag */}
                    {hasMentionMe && (
                      <div className="text-[10px] font-bold text-orange-700 mb-0.5 flex items-center gap-1">
                        <span>@提到你</span>
                      </div>
                    )}

                    {/* Recalled Message Label (Requirement 4) */}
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

                    {/* Text content (if not just "分享图片" without image) */}
                    {msg.text !== "分享图片" && (
                      <div>{msg.text || msg.content}</div>
                    )}

                    {/* Real Image Rendering (Requirement 2: 分享图片渲染) */}
                    {resolvedImageUrl && (
                      <div className="mt-1.5 rounded-xl overflow-hidden border border-[#E7E1D8] max-w-sm bg-stone-50 shadow-2xs">
                        <img
                          src={`/api/avatar?url=${encodeURIComponent(resolvedImageUrl)}`}
                          alt="分享图片"
                          className="w-full max-h-72 object-contain hover:scale-101 transition-transform cursor-zoom-in"
                          onClick={() => setViewingImageUrl(resolvedImageUrl!)}
                        />
                        <div className="p-1.5 bg-stone-50/90 border-t border-stone-200 flex items-center justify-between text-[10px] text-stone-400">
                          <span className="flex items-center gap-1">
                            <ImageIcon className="h-3 w-3 text-orange-500" />
                            <span>微博图片</span>
                          </span>
                          <span className="hover:text-stone-700 cursor-pointer" onClick={() => setViewingImageUrl(resolvedImageUrl!)}>点击放大预览</span>
                        </div>
                      </div>
                    )}

                    {/* Rich URL Cards */}
                    {msg.url_objects && msg.url_objects.length > 0 && (
                      <div className="mt-2 space-y-1.5">
                        {msg.url_objects.map((obj, i) => {
                          const article = obj.object?.object;
                          if (!article && !obj.url_ori) return null;
                          return (
                            <a
                              key={i}
                              href={article?.target_url || obj.url_ori}
                              target="_blank"
                              rel="noreferrer"
                              className="p-2 rounded-lg bg-[#FAF8F5] border border-[#E7E1D8] flex items-center gap-2.5 hover:border-orange-300 transition-colors group/card block text-left"
                            >
                              {article?.image?.url && (
                                <img
                                  src={`/api/avatar?url=${encodeURIComponent(article.image.url)}`}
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

      {/* Scroll to Bottom Floating Button */}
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

      {/* MVP Mode Footer Notice */}
      <footer className="px-4 py-2 bg-[#F5F2EC] border-t border-[#E5DFD5] flex items-center justify-between text-xs text-stone-500 select-none">
        <div className="flex items-center gap-2">
          <Badge
            variant="outline"
            className="text-[10px] font-semibold text-orange-700 border-orange-300 bg-orange-50"
          >
            微博真实数据流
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

      {/* Fullscreen Interactive Image Viewer Modal */}
      <ImageViewerModal
        isOpen={!!viewingImageUrl}
        imageUrl={viewingImageUrl}
        onClose={() => setViewingImageUrl(null)}
      />
    </main>
  );
}

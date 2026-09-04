"use client";

import React from "react";
import { WeiboContact, IMFilterType } from "@/types/im";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Search,
  BellOff,
  Bell,
  Users,
  Sparkles,
  SlidersHorizontal,
  X
} from "lucide-react";
import { WeiboAvatar } from "./WeiboAvatar";
import { formatSmartTime } from "@/lib/utils";

interface ConversationListProps {
  isLive?: boolean;
  contacts: WeiboContact[];
  selectedId: number | string | null;
  onSelect: (contact: WeiboContact) => void;
  filter: IMFilterType;
  onFilterChange: (f: IMFilterType) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  globalDnd: boolean;
  onToggleGlobalDnd: () => void;
  onOpenSettings: () => void;
  onOpenFeasibility: () => void;
}

export function ConversationList({
  contacts,
  selectedId,
  onSelect,
  filter,
  onFilterChange,
  searchQuery,
  onSearchChange,
  globalDnd,
  onToggleGlobalDnd,
  onOpenSettings,
  onOpenFeasibility,
  isLive = true,
}: ConversationListProps) {
  // Counts
  const totalCount = contacts.length;
  const unreadCount = contacts.reduce((sum, c) => sum + (c.unread_count || 0), 0);

  const filteredContacts = contacts.filter((c) => {
    // 1. Search text
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchName = c.user.name?.toLowerCase().includes(q);
      const matchMsg = c.message?.text?.toLowerCase().includes(q);
      if (!matchName && !matchMsg) return false;
    }

    // 2. Tab filter
    if (filter === "unread") {
      return c.unread_count > 0 || c.hasMention;
    }
    if (filter === "group") {
      return c.user.type === 2;
    }
    if (filter === "dm") {
      return c.user.type === 1 || c.user.type === undefined;
    }
    return true;
  });

  return (
    <aside className="w-80 md:w-88 flex-shrink-0 border-r border-[#E5DFD5] bg-[#F5F2EC] flex flex-col h-full select-none">
      {/* Sidebar Header */}
      <div className="p-3.5 border-b border-[#E5DFD5] flex items-center justify-between bg-[#F5F2EC]">
        <div className="flex items-center gap-2.5">
          <div className="relative">
            <WeiboAvatar
              src="https://tva4.sinaimg.cn/crop.0.0.199.199.50/a8b75167gw1e6slhxc191j205k05kwen.jpg"
              name="DemoMember"
              size="sm"
            />
            <span className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2 ring-white" />
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-stone-900">DemoMember</span>
              <Badge variant="outline" className="text-[9px] px-1 py-0 h-3.5 text-orange-700 border-orange-300 bg-orange-50 font-semibold">
                在线
              </Badge>
            </div>
            <p className="text-[10px] text-stone-500 truncate max-w-[130px]">
              {isLive ? "● 微博真实数据已连通" : (globalDnd ? "🔕 全局免打扰已开启" : "微博私信桌面端")}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            onClick={onToggleGlobalDnd}
            title={globalDnd ? "关闭全局免打扰" : "开启全局免打扰"}
            className={`p-1.5 rounded-md text-xs transition-colors cursor-pointer ${
              globalDnd
                ? "bg-rose-100 text-rose-700 border border-rose-200"
                : "text-stone-500 hover:text-stone-800 hover:bg-[#EFEAE1]"
            }`}
          >
            {globalDnd ? <BellOff className="h-3.5 w-3.5" /> : <Bell className="h-3.5 w-3.5" />}
          </button>
          <button
            onClick={onOpenFeasibility}
            title="查看可行性调研与架构文档"
            className="p-1.5 rounded-md text-xs text-stone-500 hover:text-orange-600 hover:bg-[#EFEAE1] transition-colors cursor-pointer"
          >
            <Sparkles className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={onOpenSettings}
            title="通知与系统偏好设置"
            className="p-1.5 rounded-md text-xs text-stone-500 hover:text-stone-800 hover:bg-[#EFEAE1] transition-colors cursor-pointer"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Search Input with ESC Clear */}
      <div className="p-2.5 border-b border-[#E5DFD5]">
        <div className="relative flex items-center">
          <Search className="absolute left-2.5 h-3.5 w-3.5 text-stone-400 pointer-events-none" />
          <Input
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onSearchChange("");
            }}
            placeholder="搜索联系人、群聊或历史 (ESC 清空)..."
            className="h-8 pl-8 pr-7 text-xs bg-white border-[#E2DBD0] text-stone-800 placeholder:text-stone-400 focus-visible:ring-orange-500/40 rounded-lg shadow-2xs"
          />
          {searchQuery && (
            <button
              onClick={() => onSearchChange("")}
              className="absolute right-2 text-stone-400 hover:text-stone-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-1 px-3 py-1.5 border-b border-[#E5DFD5] bg-[#F5F2EC] text-[11px]">
        <button
          onClick={() => onFilterChange("all")}
          className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
            filter === "all"
              ? "bg-white text-stone-900 font-semibold shadow-2xs"
              : "text-stone-500 hover:text-stone-900"
          }`}
        >
          全部 ({totalCount})
        </button>
        <button
          onClick={() => onFilterChange("unread")}
          className={`px-2.5 py-1 rounded-md flex items-center gap-1 transition-all cursor-pointer ${
            filter === "unread"
              ? "bg-white text-stone-900 font-semibold shadow-2xs"
              : "text-stone-500 hover:text-stone-900"
          }`}
        >
          <span>未读</span>
          {unreadCount > 0 && (
            <span className="px-1.5 py-0.2 rounded-full text-[9px] bg-rose-500 text-white font-bold">
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          )}
        </button>
        <button
          onClick={() => onFilterChange("group")}
          className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
            filter === "group"
              ? "bg-white text-stone-900 font-semibold shadow-2xs"
              : "text-stone-500 hover:text-stone-900"
          }`}
        >
          群聊
        </button>
        <button
          onClick={() => onFilterChange("dm")}
          className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
            filter === "dm"
              ? "bg-white text-stone-900 font-semibold shadow-2xs"
              : "text-stone-500 hover:text-stone-900"
          }`}
        >
          私信
        </button>
      </div>

      {/* Contacts List */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#EAE4DB]">
        {filteredContacts.length === 0 ? (
          <div className="p-8 text-center text-xs text-stone-400">
            没有符合条件的会话
          </div>
        ) : (
          filteredContacts.map((contact) => {
            const isSelected = String(contact.user.id) === String(selectedId);
            const isGroup = contact.user.type === 2;
            const hasUnread = contact.unread_count > 0;

            return (
              <div
                key={String(contact.user.id)}
                onClick={() => onSelect(contact)}
                className={`flex items-start gap-3 p-3 cursor-pointer transition-colors relative border-l-3 ${
                  isSelected
                    ? "bg-white border-orange-500 shadow-2xs"
                    : "border-transparent hover:bg-[#EFEAE1]"
                }`}
              >
                {/* Avatar with Badges & Fallback */}
                <WeiboAvatar
                  src={
                    contact.user.avatar_large ||
                    contact.user.profile_image_url
                  }
                  name={contact.user.name}
                  isGroup={isGroup}
                  verified={contact.user.verified}
                  verifiedType={contact.user.verified_type}
                  size="lg"
                />

                {/* Content */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline justify-between gap-1 mb-1">
                    <div className="flex items-center gap-1 min-w-0">
                      {isGroup && (
                        <Users className="h-3 w-3 text-stone-500 flex-shrink-0" />
                      )}
                      <span className="text-xs font-semibold text-stone-900 truncate">
                        {contact.user.name}
                      </span>
                    </div>
                    <span className="text-[10px] text-stone-400 flex-shrink-0 font-mono">
                      {formatSmartTime(contact.message?.time || contact.message?.created_at)}
                    </span>
                  </div>

                  {/* Snippet + Badges */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0 text-[11px] text-stone-600 truncate">
                      {contact.hasMention && (
                        <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-orange-100 text-orange-800 border border-orange-300 flex-shrink-0">
                          @有人@我
                        </span>
                      )}
                      <span className="truncate">
                        {contact.message?.text || "发来了一条消息"}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      {contact.isMuted && (
                        <span title="免打扰已开启"><BellOff className="h-3 w-3 text-stone-400" /></span>
                      )}
                      {hasUnread && (
                        <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-rose-500 text-white min-w-4 text-center shadow-2xs">
                          {contact.unread_count > 99 ? "99+" : contact.unread_count}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}



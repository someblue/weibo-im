"use client";

import React, { useState, useEffect, useCallback } from "react";
import { WeiboContact, WeiboMessage, IMFilterType, IMSettings } from "@/types/im";
import {
  getInitialContacts,
  getInitialMessages,
  DEFAULT_SETTINGS,
  playMessageSound,
  sendDesktopNotification,
  fetchLiveContacts,
  fetchLiveMessages,
  pollLiveUpdates,
  markWeiboAsRead,
} from "@/lib/weibo-service";
import { ConversationList } from "@/components/im/ConversationList";
import { MessagePane } from "@/components/im/MessagePane";
import { SettingsModal } from "@/components/im/SettingsModal";
import { FeasibilityModal } from "@/components/im/FeasibilityModal";
import { NotificationToastContainer, ToastItem } from "@/components/im/NotificationToast";

export default function Home() {
  const [contacts, setContacts] = useState<WeiboContact[]>(() => getInitialContacts());
  const [selectedContact, setSelectedContact] = useState<WeiboContact | null>(() => {
    const init = getInitialContacts();
    return init.length > 0 ? init[0] : null;
  });
  const [messages, setMessages] = useState<WeiboMessage[]>(() => {
    const init = getInitialContacts();
    return init.length > 0 ? getInitialMessages(init[0].user.id) : [];
  });
  const [isLive, setIsLive] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [filter, setFilter] = useState<IMFilterType>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [settings, setSettings] = useState<IMSettings>(DEFAULT_SETTINGS);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [feasibilityOpen, setFeasibilityOpen] = useState(false);

  const addToast = useCallback((toast: Omit<ToastItem, "id">) => {
    const id = "t-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
    setToasts((prev) => [...prev, { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const handleDismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Fetch real live contacts and initial live messages on mount
  useEffect(() => {
    let cancelled = false;
    fetchLiveContacts().then(({ source, contacts: liveContacts }) => {
      if (cancelled || liveContacts.length === 0) return;
      setContacts(liveContacts);
      setIsLive(source === "live");

      const first = liveContacts[0];
      setSelectedContact(first);

      fetchLiveMessages(first.user.id, first.user.type === 2).then(({ messages: liveMsgs, hasMore }) => {
        if (cancelled) return;
        setMessages(liveMsgs);
        setHasMoreHistory(hasMore);
      });
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // Select a contact (Fetch real live conversation history)
  const handleSelectContact = useCallback((contact: WeiboContact) => {
    setSelectedContact(contact);
    fetchLiveMessages(contact.user.id, contact.user.type === 2).then(({ messages: liveMsgs, hasMore }) => {
      setMessages(liveMsgs);
      setHasMoreHistory(hasMore);
    });
  }, []);

  // Load history messages (Prepend older messages to top)
  const handleLoadHistory = useCallback(() => {
    if (!selectedContact || loadingHistory) return;
    setLoadingHistory(true);

    const oldestMid = messages[0]?.id || "0";
    fetchLiveMessages(selectedContact.user.id, selectedContact.user.type === 2, oldestMid).then(
      ({ messages: olderMsgs, hasMore }) => {
        if (olderMsgs.length === 0) {
          setHasMoreHistory(false);
        } else {
          setMessages((prev) => [...olderMsgs, ...prev]);
          setHasMoreHistory(hasMore);
        }
        setLoadingHistory(false);
      }
    );
  }, [selectedContact, loadingHistory, messages]);

  // Real-time polling for new messages (Every 4 seconds)
  useEffect(() => {
    if (!selectedContact) return;

    const interval = setInterval(async () => {
      const latestTime = messages.length > 0 ? messages[messages.length - 1].time || 0 : 0;
      const res = await pollLiveUpdates(selectedContact.user.id, selectedContact.user.type === 2, latestTime);

      if (res.newMessages && res.newMessages.length > 0) {
        setMessages((prev) => [...prev, ...res.newMessages]);

        // Trigger notifications for new real messages
        for (const msg of res.newMessages) {
          const isMention =
            msg.text?.includes("@DemoMember") ||
            msg.content?.includes("@DemoMember") ||
            msg.group_chat_xinfo?.at === 1;

          if (settings.doNotDisturb && !isMention) continue;
          if (selectedContact.isMuted && !isMention) continue;

          if (settings.soundEnabled) playMessageSound();
          if (settings.desktopNotification) {
            sendDesktopNotification(selectedContact.user.name || "微博实时新消息", {
              body: `${msg.sender_screen_name || "用户"}: ${msg.content || msg.text}`,
            });
          }
          addToast({
            title: selectedContact.user.name || "微博实时新消息",
            body: `${msg.sender_screen_name || "用户"}: ${msg.content || msg.text}`,
            isMention,
          });
        }
      }
    }, 4000);

    return () => clearInterval(interval);
  }, [selectedContact, messages, settings, addToast]);

  // Toggle single chat mute (Ensures exactly ONE toast outside state setter)
  const handleToggleMute = useCallback((contactId: number | string) => {
    const target = contacts.find((c) => String(c.user.id) === String(contactId));
    if (!target) return;
    const nextMute = !target.isMuted;

    addToast({
      title: target.user.name || "联系人",
      body: nextMute ? "🔕 已为此会话开启消息免打扰" : "🔔 已恢复此会话消息提醒",
    });

    setContacts((prev) =>
      prev.map((c) =>
        String(c.user.id) === String(contactId) ? { ...c, isMuted: nextMute } : c
      )
    );
    setSelectedContact((prev) =>
      prev && String(prev.user.id) === String(contactId)
        ? { ...prev, isMuted: nextMute }
        : prev
    );
  }, [contacts, addToast]);

  // Mark chat as read (Calls Weibo clear_unread API to remove remote cursor)
  const handleMarkRead = useCallback((contactId: number | string) => {
    const target = contacts.find((c) => String(c.user.id) === String(contactId));
    if (!target) return;

    // Call real Weibo API to eliminate unread cursor on Weibo server
    markWeiboAsRead(contactId, target.user.type === 2);

    addToast({
      title: "已读标记",
      body: "✓ 已消除「" + (target.user.name || "当前会话") + "」的未读游标并同步至微博服务器",
    });

    setContacts((prev) =>
      prev.map((c) =>
        String(c.user.id) === String(contactId)
          ? { ...c, unread_count: 0, hasMention: false }
          : c
      )
    );
    setSelectedContact((prev) =>
      prev && String(prev.user.id) === String(contactId)
        ? { ...prev, unread_count: 0, hasMention: false }
        : prev
    );
  }, [contacts, addToast]);

  // Simulate message (for testing notification and DND logic)
  const handleSimulateMessage = useCallback(
    (contactId: number | string, isMention: boolean) => {
      const targetContact = contacts.find((c) => String(c.user.id) === String(contactId));
      if (!targetContact) return;

      const now = new Date();
      const timeStr = now.toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      });

      const senderName = targetContact.user.type === 2 ? "样例成员18" : targetContact.user.name;
      const content = isMention
        ? `@DemoMember [模拟即时消息] 提醒你关注今日收盘盘面与群内讨论！`
        : `[模拟即时消息] 大家好，这是一条由客户端实时模拟接收的未读消息 (${timeStr})`;

      const newMsg: WeiboMessage = {
        id: "sim-" + Date.now(),
        text: content,
        content: content,
        created_at: timeStr,
        time: Math.floor(Date.now() / 1000),
        sender_id: 800000400,
        sender_screen_name: senderName,
        from_user: {
          id: 800000400,
          name: senderName,
          profile_image_url:
            "https://tvax1.sinaimg.cn/default/images/default_avatar_male_50.gif",
          verified: false,
        },
        group_chat_xinfo: {
          at: isMention ? 1 : 0,
        },
        isSelf: false,
      };

      if (selectedContact && String(selectedContact.user.id) === String(contactId)) {
        setMessages((prev) => [...prev, newMsg]);
      }

      setContacts((prev) => {
        const withoutTarget = prev.filter((c) => String(c.user.id) !== String(contactId));
        const updatedTarget: WeiboContact = {
          ...targetContact,
          message: newMsg,
          unread_count: targetContact.unread_count + 1,
          hasMention: isMention || targetContact.hasMention,
        };
        return [updatedTarget, ...withoutTarget];
      });

      const isMuted = targetContact.isMuted;
      const isGlobalDnd = settings.doNotDisturb;

      if (isGlobalDnd && !isMention) return;
      if (isMuted && !isMention) return;

      if (settings.soundEnabled) playMessageSound();
      if (settings.desktopNotification) {
        sendDesktopNotification(targetContact.user.name || "新消息", {
          body: `${senderName}: ${content}`,
          tag: String(targetContact.user.id),
        });
      }

      addToast({
        title: targetContact.user.name || "新消息",
        body: `${senderName}: ${content}`,
        isMention,
      });
    },
    [contacts, selectedContact, settings, addToast]
  );

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#FAF8F5] text-stone-800 font-sans selection:bg-orange-200 selection:text-orange-900">
      {/* Sidebar: Conversation List */}
      <ConversationList
        contacts={contacts}
        selectedId={selectedContact?.user.id ?? null}
        onSelect={handleSelectContact}
        filter={filter}
        onFilterChange={setFilter}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        globalDnd={settings.doNotDisturb}
        onToggleGlobalDnd={() => {
          const next = !settings.doNotDisturb;
          addToast({
            title: "全局免打扰设置",
            body: next
              ? "🔕 全局免打扰已开启，所有普通消息将静音并不再弹窗"
              : "🔔 全局免打扰已关闭，恢复正常系统通知",
          });
          setSettings((prev) => ({ ...prev, doNotDisturb: next }));
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenFeasibility={() => setFeasibilityOpen(true)}
        isLive={isLive}
      />

      {/* Main Area: Message Stream */}
      <MessagePane
        contact={selectedContact}
        messages={messages}
        loadingHistory={loadingHistory}
        hasMoreHistory={hasMoreHistory}
        onLoadHistory={handleLoadHistory}
        onToggleMute={handleToggleMute}
        onMarkRead={handleMarkRead}
        onSimulateMessage={handleSimulateMessage}
        isLive={isLive}
      />

      {/* Settings Modal */}
      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onUpdateSettings={setSettings}
      />

      {/* Feasibility & Architecture Modal */}
      <FeasibilityModal
        isOpen={feasibilityOpen}
        onClose={() => setFeasibilityOpen(false)}
      />

      {/* In-app Notification Toasts */}
      <NotificationToastContainer
        toasts={toasts}
        onDismiss={handleDismissToast}
      />
    </div>
  );
}

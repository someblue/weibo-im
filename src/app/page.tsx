"use client";

import React, { useState, useCallback } from "react";
import { IMFilterType, IMSettings } from "@/types/im";
import { DEFAULT_SETTINGS } from "@/client/im/notifications";
import { useImController } from "@/client/im/useImController";
import { ConversationList } from "@/components/im/ConversationList";
import { MessagePane } from "@/components/im/MessagePane";
import { SettingsModal } from "@/components/im/SettingsModal";
import { FeasibilityModal } from "@/components/im/FeasibilityModal";
import { NotificationToastContainer, ToastItem } from "@/components/im/NotificationToast";
import { AgentPanel } from "@/components/agent/AgentPanel";
import { AgentSplit } from "@/components/agent/AgentSplit";
import type { ConversationKey } from "@/types/api";

/** The IM controller carries the key as a plain string; the agent API wants the union. */
function toConversationKey(value: string | null): ConversationKey | null {
  if (!value) {
    return null;
  }
  return value.startsWith("group:") || value.startsWith("dm:") ? (value as ConversationKey) : null;
}

export default function Home() {
  const [filter, setFilter] = useState<IMFilterType>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [settings, setSettings] = useState<IMSettings>(DEFAULT_SETTINGS);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [feasibilityOpen, setFeasibilityOpen] = useState<boolean>(false);
  const [agentPanelOpen, setAgentPanelOpen] = useState<boolean>(false);

  const addToast = useCallback((toastData: Omit<ToastItem, "id">) => {
    const generatedId =
      "toast-" + String(Date.now()) + "-" + Math.random().toString(36).slice(2, 6);
    setToasts((previousToasts) => [...previousToasts, { ...toastData, id: generatedId }]);
    setTimeout(() => {
      setToasts((previousToasts) =>
        previousToasts.filter((existingToast) => existingToast.id !== generatedId)
      );
    }, 4000);
  }, []);

  const handleDismissToast = useCallback((toastId: string) => {
    setToasts((previousToasts) =>
      previousToasts.filter((existingToast) => existingToast.id !== toastId)
    );
  }, []);

  const {
    accountId,
    contacts,
    contactsLoading,
    contactsError,
    selectedKey,
    selectedContact,
    activeState,
    upstream,
    selectConversation,
    loadHistory,
    markCurrentConversationAsRead,
    retryActiveConversationMessages,
    retryContacts,
    toggleMute,
  } = useImController({
    settings,
    onToast: addToast,
  });

  const handleToggleGlobalDnd = useCallback(() => {
    const nextDndState = !settings.doNotDisturb;
    addToast({
      title: "全局免打扰设置",
      body: nextDndState
        ? "🔕 全局免打扰已开启，所有普通消息将静音并不再弹窗"
        : "🔔 全局免打扰已关闭，恢复正常系统通知",
    });
    setSettings((previousSettings) => ({
      ...previousSettings,
      doNotDisturb: nextDndState,
    }));
  }, [settings.doNotDisturb, addToast]);

  const paneKey = (accountId || "init") + ":" + (selectedKey || "none");
  const agentConversationKey = toConversationKey(selectedKey);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#FAF8F5] text-stone-800 font-sans selection:bg-orange-200 selection:text-orange-900">
      <ConversationList
        contacts={contacts}
        selectedKey={selectedKey}
        onSelectKey={selectConversation}
        filter={filter}
        onFilterChange={setFilter}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        globalDnd={settings.doNotDisturb}
        onToggleGlobalDnd={handleToggleGlobalDnd}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenFeasibility={() => setFeasibilityOpen(true)}
        isLive={Boolean(accountId) && !contactsError}
        accountId={accountId}
        contactsLoading={contactsLoading}
        contactsError={contactsError}
        upstreamOffline={upstream?.status === "unreachable"}
        onRetryContacts={retryContacts}
      />

      {/* The divider is only meaningful while the panel is open; collapsed, the rail is a fixed
          strip and a panel group would just add a drag target with nowhere to go. */}
      {agentPanelOpen ? (
        <AgentSplit
          main={
            <>
              <MessagePane
              key={paneKey}
              contact={selectedContact}
              conversationKey={selectedKey}
              messages={activeState.messages}
              loading={activeState.loading}
              loadingHistory={activeState.loadingHistory}
              hasMoreHistory={activeState.hasMoreHistory}
              error={activeState.error}
              readState={activeState.readState}
              readError={activeState.readError}
              initialUnreadCount={activeState.initialUnreadCount}
              unreadBoundaryId={activeState.unreadBoundaryId}
              onLoadHistory={loadHistory}
              onToggleMute={toggleMute}
              onMarkRead={markCurrentConversationAsRead}
              onRetryMessages={retryActiveConversationMessages}
              isLive={Boolean(accountId) && !activeState.error && !contactsError}
              />
            </>
          }
          panel={
            <>
              <AgentPanel
              open={agentPanelOpen}
              onToggle={() => setAgentPanelOpen((previousOpen) => !previousOpen)}
              conversationKey={agentConversationKey}
              conversationName={selectedContact?.user.name ?? null}
              />
            </>
          }
        />
      ) : (
        <>
        <MessagePane
          key={paneKey}
          contact={selectedContact}
          conversationKey={selectedKey}
          messages={activeState.messages}
          loading={activeState.loading}
          loadingHistory={activeState.loadingHistory}
          hasMoreHistory={activeState.hasMoreHistory}
          error={activeState.error}
          readState={activeState.readState}
          readError={activeState.readError}
          initialUnreadCount={activeState.initialUnreadCount}
          unreadBoundaryId={activeState.unreadBoundaryId}
          onLoadHistory={loadHistory}
          onToggleMute={toggleMute}
          onMarkRead={markCurrentConversationAsRead}
          onRetryMessages={retryActiveConversationMessages}
          isLive={Boolean(accountId) && !activeState.error && !contactsError}
        />
        <AgentPanel
          open={agentPanelOpen}
          onToggle={() => setAgentPanelOpen((previousOpen) => !previousOpen)}
          conversationKey={agentConversationKey}
          conversationName={selectedContact?.user.name ?? null}
        />
        </>
      )}

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onUpdateSettings={setSettings}
      />

      <FeasibilityModal
        isOpen={feasibilityOpen}
        onClose={() => setFeasibilityOpen(false)}
      />

      <NotificationToastContainer
        toasts={toasts}
        onDismiss={handleDismissToast}
      />
    </div>
  );
}

"use client";

import React, { useState, useCallback } from "react";
import { IMFilterType, IMSettings } from "@/types/im";
import { DEFAULT_SETTINGS } from "@/client/im/notifications";
import { useImController } from "@/client/im/useImController";
import { startWeiboLogin, weiboLogout } from "@/client/desktop/login";
import { ConversationList } from "@/components/im/ConversationList";
import { MessagePane } from "@/components/im/MessagePane";
import { SettingsModal } from "@/components/im/SettingsModal";
import { FeasibilityModal } from "@/components/im/FeasibilityModal";
import { NotificationToastContainer, ToastItem } from "@/components/im/NotificationToast";
import { AgentPanel } from "@/components/agent/AgentPanel";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import type { ConversationKey } from "@/types/api";

/** The IM controller carries the key as a plain string; the agent API wants the union. */
function toConversationKey(value: string | null): ConversationKey | null {
  if (!value) {
    return null;
  }
  return value.startsWith("group:") || value.startsWith("dm:") ? (value as ConversationKey) : null;
}

/**
 * Agent sidebar width, as a percentage of the message-pane / sidebar split.
 *
 * The bounds are readability limits, not decoration: below ~20% the transcript wraps every
 * sentence into a column too narrow to follow, and above ~60% the IM pane it is supposed to be
 * commenting on stops being legible.
 */
const AGENT_PANEL_MIN_PERCENT = 20;
const AGENT_PANEL_MAX_PERCENT = 60;
const AGENT_PANEL_DEFAULT_PERCENT = 30;
const AGENT_PANEL_WIDTH_STORAGE_KEY = "weibo-im.agent-panel.width-percent";
const IM_MAIN_PANEL_STYLE = { overflow: "hidden" } as const;

function readAgentPanelWidth(): number {
  if (typeof window === "undefined") {
    return AGENT_PANEL_DEFAULT_PERCENT;
  }
  try {
    const stored = window.localStorage.getItem(AGENT_PANEL_WIDTH_STORAGE_KEY);
    const parsed = stored === null ? Number.NaN : Number.parseFloat(stored);
    if (!Number.isFinite(parsed)) {
      return AGENT_PANEL_DEFAULT_PERCENT;
    }
    // A stored value from a build with different bounds must not be able to wedge the panel
    // outside them, so it is clamped rather than trusted.
    return Math.min(AGENT_PANEL_MAX_PERCENT, Math.max(AGENT_PANEL_MIN_PERCENT, parsed));
  } catch {
    return AGENT_PANEL_DEFAULT_PERCENT;
  }
}

function writeAgentPanelWidth(percent: number): void {
  try {
    window.localStorage.setItem(AGENT_PANEL_WIDTH_STORAGE_KEY, percent.toFixed(2));
  } catch {
    // Private-mode storage failures are not worth surfacing; the panel just forgets its width.
  }
}

export default function Home() {
  const [filter, setFilter] = useState<IMFilterType>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [settings, setSettings] = useState<IMSettings>(DEFAULT_SETTINGS);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [feasibilityOpen, setFeasibilityOpen] = useState<boolean>(false);
  const [agentPanelOpen, setAgentPanelOpen] = useState<boolean>(false);
  const [loginPending, setLoginPending] = useState<boolean>(false);
  // Restored on expand only. The panel mounts fresh every time it opens, so this is the width it
  // starts at; keeping it out of the resize callback is what stops a `defaultSize` that changes
  // mid-drag from fighting the pointer.
  const [agentPanelWidth, setAgentPanelWidth] = useState<number>(AGENT_PANEL_DEFAULT_PERCENT);

  const handleToggleAgentPanel = useCallback(() => {
    const nextOpen = !agentPanelOpen;
    if (nextOpen) {
      setAgentPanelWidth(readAgentPanelWidth());
    }
    setAgentPanelOpen(nextOpen);
  }, [agentPanelOpen]);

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

  const handleOpenSettings = useCallback(() => {
    setSettingsOpen(true);
  }, []);

  const handleOpenFeasibility = useCallback(() => {
    setFeasibilityOpen(true);
  }, []);

  const {
    accountId,
    contacts,
    contactsLoading,
    contactsError,
    contactsErrorCode,
    selectedKey,
    selectedContact,
    activeState,
    upstream,
    selectConversation,
    loadHistory,
    extendHistory,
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

  const handleLogin = useCallback(() => {
    setLoginPending(true);
    void startWeiboLogin()
      .then((outcome) => {
        if (outcome.status === "ok") {
          // The server re-reads the session file per request, so refreshing the list is the whole
          // of "apply the new login" — there is nothing to restart and nothing to hand over.
          retryContacts();
          return;
        }
        if (outcome.status === "unsupported") {
          addToast({ title: "登录微博", body: "请在桌面版应用中登录，浏览器无法读取微博登录态。" });
          return;
        }
        if (outcome.status === "failed") {
          addToast({ title: "登录未完成", body: outcome.message });
        }
      })
      .finally(() => {
        setLoginPending(false);
      });
  }, [addToast, retryContacts]);

  const handleLogout = useCallback(() => {
    void weiboLogout().then((outcome) => {
      if (outcome.status === "failed") {
        addToast({ title: "退出登录失败", body: outcome.message });
        return;
      }
      if (outcome.status === "unsupported") {
        addToast({ title: "退出登录", body: "请在桌面版应用中操作。" });
        return;
      }
      // The credential is gone; the next read turns the list into the login prompt by itself.
      retryContacts();
    });
  }, [addToast, retryContacts]);

  const paneKey = (accountId || "init") + ":" + (selectedKey || "none");
  const agentConversationKey = toConversationKey(selectedKey);
  const handleExtendHistory = useCallback(() => {
    void extendHistory();
  }, [extendHistory]);

  // Rendered inside the panel group when expanded and next to it when collapsed: a collapsed
  // sidebar is a 40px rail, which a percentage-based panel cannot express.
  const agentPanel = (
    <AgentPanel
      open={agentPanelOpen}
      onToggle={handleToggleAgentPanel}
      conversationKey={agentConversationKey}
      conversationName={selectedContact?.user.name ?? null}
    />
  );

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background font-sans text-secondary-foreground selection:bg-highlight selection:text-highlight-foreground">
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
        onOpenSettings={handleOpenSettings}
        onOpenFeasibility={handleOpenFeasibility}
        isLive={Boolean(accountId) && !contactsError}
        accountId={accountId}
        contactsLoading={contactsLoading}
        contactsError={contactsError}
        contactsErrorCode={contactsErrorCode}
        onLogin={handleLogin}
        loginPending={loginPending}
        upstreamOffline={upstream.offline}
        upstreamSessionExpired={upstream.sessionExpired}
        lastSyncedAt={upstream.lastSyncedAt}
        onRetryContacts={retryContacts}
      />

      {/*
        Only the message pane and the agent sidebar share the drag handle. The conversation list
        keeps its own fixed track on purpose: pulling it into the group would put every existing
        IM interaction behind a resizable layout for no gain here.
      */}
      <ResizablePanelGroup
        orientation="horizontal"
        className="min-w-0 flex-1"
        onLayoutChanged={(layout, metadata) => {
          // Storage is synchronous. Persist only a completed pointer/keyboard resize instead of
          // blocking the main thread once for every movement event while the divider is dragged.
          const completedWidth = layout["agent-side-panel"];
          if (metadata.isUserInteraction && typeof completedWidth === "number") {
            writeAgentPanelWidth(completedWidth);
          }
        }}
      >
        <ResizablePanel
          id="im-main-panel"
          className="flex min-w-0"
          // The panel's own wrapper defaults to `overflow: auto`, which would give the message
          // pane a second scrollbar outside the one it manages itself.
          style={IM_MAIN_PANEL_STYLE}
        >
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
            searchExtending={activeState.searchExtending}
            searchExtendError={activeState.searchExtendError}
            onLoadHistory={loadHistory}
            // `extendHistory` takes an optional target count, so the click event must not be
            // forwarded into it as one.
            onExtendHistory={handleExtendHistory}
            onToggleMute={toggleMute}
            onMarkRead={markCurrentConversationAsRead}
            onRetryMessages={retryActiveConversationMessages}
            isLive={Boolean(accountId) && !activeState.error && !contactsError}
          />
        </ResizablePanel>

        {agentPanelOpen && (
          <>
            <ResizableHandle
              withHandle
              // The library mirrors `id` onto `data-testid`, so this is also the Playwright hook.
              id="agent-panel-resize-handle"
              aria-label="调整 Agent 面板宽度"
              className="w-1 bg-border transition-colors hover:bg-primary/40 focus-visible:ring-ring"
            />
            <ResizablePanel
              id="agent-side-panel"
              defaultSize={`${String(agentPanelWidth)}%`}
              minSize={`${String(AGENT_PANEL_MIN_PERCENT)}%`}
              maxSize={`${String(AGENT_PANEL_MAX_PERCENT)}%`}
              className="flex min-w-0"
              style={{ overflow: "hidden" }}
            >
              {agentPanel}
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>

      {!agentPanelOpen && agentPanel}

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onUpdateSettings={setSettings}
        accountId={accountId || null}
        onLogin={handleLogin}
        onLogout={handleLogout}
        loginPending={loginPending}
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

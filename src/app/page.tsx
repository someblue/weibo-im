"use client";

import React, { useState, useCallback, useRef } from "react";
import { applyScale, readScale, saveScale, type DisplayScale } from "@/client/im/display-scale";
import { useFavorites } from "@/client/im/useFavorites";
import { Favorites, ReturnBar } from "@/components/im/Favorites";
import { getContactConversationKey } from "@/domain/im/conversation";
import { getMessageId, isMessageRecalled } from "@/domain/im/message";
import { fetchTimeline } from "@/client/im/transport";
import dynamic from "next/dynamic";
import { IMFilterType, IMSettings, type WeiboMessage } from "@/types/im";
import { DEFAULT_SETTINGS, watchNotificationClicks, type NotificationTarget } from "@/client/im/notifications";
import { useImController } from "@/client/im/useImController";
import { useAccountProfile } from "@/client/im/useAccountProfile";
import { isDesktopApp, renewWeiboSession, startWeiboLogin, weiboLogout } from "@/client/desktop/login";
import { ConversationList } from "@/components/im/ConversationList";
import { ReactionChoices } from "@/components/im/ReactionChoices";
import { MessagePane } from "@/components/im/MessagePane";
import { GroupSettings } from "@/components/im/GroupSettings";
import { desktopReminderDraft } from "@/domain/im/group-notifications";
import { RestoreOriginal } from "@/components/im/RecallFeedback";
import { MessageComposer, type ComposerActions } from "@/components/im/MessageComposer";
import { HistoryDialog } from "@/components/backup/HistoryDialog";
import { backupRequest } from "@/components/backup/api";
import { AccountConfirmation } from "@/components/im/Accounts";
import { SettingsModal } from "@/components/im/SettingsModal";
import { NotificationToastContainer, ToastItem } from "@/components/im/NotificationToast";
import type { ConversationKey } from "@/types/api";

// The first layout uses this device's saved widths and expanded state.
const WorkspacePanels = dynamic(() => import("@/components/im/WorkspacePanels"), { ssr: false });

type HomeToast = ToastItem & { toastSession?: symbol; accountAction?: boolean };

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
  const [toasts, setToasts] = useState<HomeToast[]>([]);
  const nextToastId = useRef(0);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [merging, setMerging] = useState(false);
  const [rowSettings, setRowSettings] = useState<{ account: string; id: string; button: HTMLButtonElement } | null>(null);
  const [loginPending, setLoginPending] = useState<boolean>(false);
  const [messageJump, setMessageJump] = useState<{ key: ConversationKey; messageId: string } | null>(null);
  const [archivedJump, setArchivedJump] = useState<{ account: string; key: string; id: string } | null>(null);
  const [notification, setNotification] = useState<NotificationTarget | null>(null);
  const messageJumpRequest = useRef(0);
  const composer = useRef<ComposerActions>(null);
  const [emptyDraft, setEmptyDraft] = useState(false);
  const restoreOriginal = useCallback((text: string) => composer.current?.restore(text), []);
  const replyToMessage = useCallback((message: WeiboMessage) => composer.current?.reply(message), []);
  const addToast = useCallback((toastData: Omit<HomeToast, "id">) => {
    const generatedId = "toast-" + ++nextToastId.current;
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

  const {
    accountId,
    toastSession,
    readVerification,
    contacts,
    contactsLoading,
    contactsError,
    contactsErrorCode,
    selectedKey,
    selectedContact,
    activeState,
    upstream,
    selectConversation,
    locateMessage,
    locateQuote,
    loadHistory,
    retryPollGap,
    reconcileSearchWindow,
    markCurrentConversationAsRead,
    readBlockedReason,
    retryActiveConversationMessages,
    retryContacts,
    sendMessage,
    recallMessage,
    setLike,
    sessionChanged,
    previewSound,
    toggleMute,
    saveDesktopReminder,
    bannerFilterSaved,
  } = useImController({
    settings,
    onToast: addToast,
    renewSession: renewWeiboSession,
  });

  const favorites = useFavorites(accountId,merging);
  const endFavorites = favorites.end;
  const [scale, setScale] = useState(readScale);
  const [unsaved, setUnsaved] = useState(false);
  React.useLayoutEffect(() => { applyScale(scale); }, [scale]);
  function changeScale(next: DisplayScale) {
    setScale(next);
    setUnsaved(!saveScale(next));
  }

  const handleLogin = useCallback(() => {
    setLoginPending(true);
    async function login() {
      if (!isDesktopApp()) return startWeiboLogin();
      const response = await fetch("/api/desktop/accounts", {cache:"no-store"});
      if (!response.ok) throw new Error();
      const { accounts } = await response.json();
      const current = accounts.find((row: {desktopCurrent:boolean}) => row.desktopCurrent);
      const target = current ?? (accounts.length === 1 ? accounts[0] : null);
      if (target?.login === "blocked" || (!target && accounts.length)) {
        setSettingsOpen(true);
        return {status:"cancelled"} as const;
      }
      return startWeiboLogin(target ? {uid:target.uid,revision:target.revision} : undefined);
    }
    void login()
      .then((outcome) => {
        if (outcome.status === "ok") {
          // Discard old account requests before loading the newly verified session.
          ++messageJumpRequest.current;
          setNotification(null);
          setSearchQuery("");
          setFilter("all");
          window.location.reload();
          return;
        }
        if (outcome.status === "unsupported") {
          addToast({ accountAction: true, title: "登录微博", body: "请在桌面版应用中登录，浏览器无法读取微博登录态。" });
          return;
        }
        if (outcome.status === "failed") {
          addToast({ accountAction: true, title: "登录未完成", body: outcome.message });
        }
      })
      .catch(() => addToast({ accountAction: true, title: "登录未完成", body: "请刷新账号列表后重试。" }))
      .finally(() => {
        setLoginPending(false);
      });
  }, [addToast]);

  const handleLogout = useCallback(() => {
    void weiboLogout().then((outcome) => {
      if (outcome.status === "failed") {
        addToast({ accountAction: true, title: "退出登录失败", body: outcome.message });
        return;
      }
      if (outcome.status === "unsupported") {
        addToast({ accountAction: true, title: "退出登录", body: "请在桌面版应用中操作。" });
        return;
      }
      // Clear visible account data now, even if the next request is offline.
      ++messageJumpRequest.current;
      setNotification(null);
      setSearchQuery("");
      setFilter("all");
      sessionChanged(true);
      window.location.reload();
    });
  }, [addToast, sessionChanged]);

  const currentUser = useAccountProfile(accountId);
  const rowGroup = rowSettings && rowSettings.account === accountId
    ? contacts.find(contact => contact.user.type === 2 && String(contact.user.id) === rowSettings.id) : undefined;
  const openRowSettings = useCallback((id: string, button: HTMLButtonElement) => {
    if (accountId) setRowSettings({ account: accountId, id, button });
  }, [accountId]);
  const paneKey = (accountId || "init") + ":" + (selectedKey || "none");
  // Only the active tool owns the right pane. Search belongs to this conversation.
  const [activeRightPanel, setActiveRightPanel] = useState<"agent" | "search" | null>(() => {
    try {
      return localStorage.getItem("weibo-im.agent-panel.open") === "true" ? "agent" : null;
    } catch {
      return null;
    }
  });
  const [panelOwner, setPanelOwner] = useState(paneKey);
  if (panelOwner !== paneKey) {
    setPanelOwner(paneKey);
    if (activeRightPanel === "search") setActiveRightPanel(null);
  }
  const setSearchOpen = useCallback((open: boolean) => setActiveRightPanel(open ? "search" : null), []);
  const agentConversationKey = toConversationKey(selectedKey);
  const handleOpenMessage = useCallback((key: ConversationKey, messageId: string) => {
    endFavorites();
    setNotification(null);
    const request = ++messageJumpRequest.current;
    setMessageJump(null);
    void locateMessage(key, messageId).then(async outcome => {
      if (messageJumpRequest.current !== request || outcome === "superseded") return;
      if (outcome === "found") {
        setMessageJump({ key, messageId });
      } else {
        if (outcome === "unavailable" && accountId) {
          const archived = await backupRequest<{ key: string }[]>(accountId, { action: "threads" }).catch(() => []);
          if (messageJumpRequest.current !== request) return;
          if (archived.some(thread => thread.key === key)) {
            setArchivedJump({ account: accountId, key, id: messageId });
            return;
          }
        }
        addToast({
          title: "定位原消息",
          body: outcome === "loading" ? "聊天记录正在加载，请稍后再点一次。" : "在可用的聊天记录中找不到这条消息。",
        });
      }
    });
  }, [accountId, addToast, locateMessage,endFavorites]);
  React.useEffect(() => watchNotificationClicks(target => {
    ++messageJumpRequest.current;
    setNotification(target);
  }), []);
  const waitingForHistory = activeState.loading || activeState.loadingHistory || activeState.searchExtending;
  React.useEffect(() => {
    if (merging || !notification || contactsLoading || readVerification === "checking") return;
    if (notification.key === selectedKey && waitingForHistory) return;
    const request = messageJumpRequest.current;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || request !== messageJumpRequest.current) return;
      if (!toastSession || readVerification || notification.accountId !== accountId) {
        setNotification(null);
        return;
      }
      setSettingsOpen(false);
      setRowSettings(null);
      setArchivedJump(null);
      handleOpenMessage(notification.key, notification.messageId);
    });
    return () => { cancelled = true; };
  }, [merging, notification, contactsLoading, readVerification, selectedKey, waitingForHistory, toastSession, accountId, handleOpenMessage]);

  const handleMessageJump = useCallback(() => setMessageJump(null), []);

  function resume() {
    const visit = favorites.visit;
    if (!visit) return;
    setArchivedJump(null);
    favorites.setList(visit.browse);
    favorites.setVisit(undefined);
    if (visit.parked) {
      setPanelOwner((accountId || "init") + ":" + (visit.origin || "none"));
      if (visit.parked.searchOpen) setActiveRightPanel("search");
      else if (activeRightPanel === "search") setActiveRightPanel(null);
      favorites.setGeneration(visit.parked.generation);
      favorites.setDestination(undefined);
      const restored =
        visit.origin && visit.origin !== selectedKey ? selectConversation(visit.origin) : undefined;
      const top = visit.parked.top;
      void Promise.resolve(restored).then(() =>
        requestAnimationFrame(() => {
          const stream = document.querySelector<HTMLElement>('[data-testid="message-pane"] [role="log"]');
          if (stream && stream.closest("main")?.dataset.conversationKey === visit.origin)
            stream.scrollTop = top;
        }),
      );
    }
  }
  const bar = favorites.visit && (
    <ReturnBar browse={favorites.visit.browse} resume={resume} end={endFavorites} />
  );
  const notice = favorites.notice && (
    <div
      role="status"
      className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-lg border bg-card px-4 py-2 text-sm shadow-md"
    >
      {favorites.notice.message}{" "}
      {favorites.notice.undo && (
        <button className="ml-3 text-primary" onClick={favorites.notice.undo}>
          撤销
        </button>
      )}
    </div>
  );
  const pane = (
    <MessagePane
      searchOpen={activeRightPanel === "search"}
      setSearchOpen={setSearchOpen}
      onRecall={recallMessage}
      recalls={activeState.recalls}
      key={paneKey}
      stars={favorites.stars}
      changeFavorite={favorites.change}
      favoritePage={favorites.destination?.key === selectedKey ? favorites.destination : undefined}
      favoriteBar={!favorites.visit?.archived && bar}
      endFavorite={favorites.end}
      onReply={replyToMessage}
      onLike={selectedKey?.startsWith("group:") ? setLike : undefined}
      locateQuote={locateQuote}
      accountId={accountId}
      contact={selectedContact}
      conversationKey={selectedKey}
      messages={activeState.messages}
      verifyHistoryMoves={activeState.verifyHistoryMoves}
      loading={activeState.loading}
      loadingHistory={activeState.loadingHistory}
      hasMoreHistory={activeState.hasMoreHistory}
      nextCursor={activeState.nextCursor}
      error={activeState.error}
      historyError={activeState.historyError}
      pollGap={activeState.pollGap}
      retryingGap={activeState.retryingGap}
      onRetryGap={retryPollGap}
      backfillRevision={activeState.backfillRevision}
      readState={activeState.readState}
      readError={activeState.readError}
      initialUnreadCount={activeState.initialUnreadCount}
      openingLatestId={activeState.openingLatestId}
      searchExtending={activeState.searchExtending}
      searchExtendError={activeState.searchExtendError}
      jumpToMessageId={messageJump?.key === selectedKey ? messageJump.messageId : undefined}
      onMessageJump={handleMessageJump}
      onLoadHistory={loadHistory}
      reconcileSearchWindow={reconcileSearchWindow}
      onSaveDesktopReminder={saveDesktopReminder}
      onBannerFilterSaved={bannerFilterSaved}
      onToggleMute={toggleMute}
      onMarkRead={markCurrentConversationAsRead}
      readBlockedReason={readBlockedReason}
      onRetryMessages={retryActiveConversationMessages}
      currentUser={currentUser}
    />
  );
  const accountNotice = settingsOpen ? toasts.findLast(toast => toast.accountAction) : undefined;
  function selectFromList(key: string) {
    ++messageJumpRequest.current;
    setNotification(null);
    if (key !== selectedKey) {
      endFavorites();
      favorites.setDestination(undefined);
    }
    selectConversation(key);
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background font-sans text-secondary-foreground selection:bg-highlight selection:text-highlight-foreground">
      <AccountConfirmation paused={merging}/>
      <WorkspacePanels
        activeRightPanel={activeRightPanel}
        onToggleAgent={() => setActiveRightPanel(activeRightPanel === "agent" ? null : "agent")}
        onSelectKey={selectFromList}
        pauseSearch={!!favorites.list || !!favorites.visit?.archived}
        accountId={accountId}
        scale={scale}
        key={accountId}
        contacts={contacts}
        conversationKey={agentConversationKey}
        conversationName={selectedContact?.user.name ?? null}
        onOpenMessage={handleOpenMessage}
        conversations={
          <ConversationList
            contacts={contacts}
            selectedKey={selectedKey}
            onSelectKey={selectFromList}
            onGroupSettings={openRowSettings}
            filter={filter}
            onFilterChange={setFilter}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            globalDnd={settings.doNotDisturb}
            onFavorites={() => {
              if (!accountId) {
                addToast({ title: "收藏消息", body: "请先登录微博" });
                return;
              }
              ++messageJumpRequest.current;
              setNotification(null);
              endFavorites();
              favorites.setList({ query: "", kind: "全部" });
            }}
            onOpenSettings={handleOpenSettings}
            currentUser={currentUser}
            contactsLoading={contactsLoading}
            contactsError={contactsError}
            contactsErrorCode={contactsErrorCode}
            onLogin={handleLogin}
            loginPending={loginPending}
            upstream={upstream}
            onRetryContacts={retryContacts}
          />
        }
      >
        <ReactionChoices account={accountId}>
          <RestoreOriginal.Provider value={emptyDraft ? restoreOriginal : null}>
            <React.Activity key={favorites.generation} mode="visible">
              {pane}
            </React.Activity>
            {favorites.visit?.parked && (
              <React.Activity key={favorites.visit.parked.generation} mode="hidden">
                {favorites.visit.parked.pane}
              </React.Activity>
            )}
          </RestoreOriginal.Provider>
        </ReactionChoices>
        {accountId && selectedKey && selectedContact && (
          <MessageComposer
            onEmptyChange={setEmptyDraft}
            ref={composer}
            key={accountId}
            accountId={accountId}
            conversationKey={selectedKey}
            onSend={sendMessage}
          />
        )}
      </WorkspacePanels>

      {favorites.list && (
        <Favorites
          account={accountId}
          name={currentUser?.screen_name || currentUser?.name || accountId}
          browse={favorites.list}
          close={() => {
            endFavorites();
            requestAnimationFrame(() => composer.current?.restoreCaret());
          }}
          change={favorites.change}
          notice={notice}
          revision={favorites.revision}
          updates={activeState.messages}
          locate={async ({ key, id }, browse, signal) => {
            const exists = contacts.some((c) => getContactConversationKey(c) === key);
            if (!exists) {
              const history = await backupRequest<{ items: { id: string; recalled: boolean }[] }>(
                accountId,
                { action: "history", thread: key, target: id, before: null, query: "" },
                signal,
              );
              if (signal.aborted || !history.items.some((m) => m.id === id && !m.recalled)) return false;
              favorites.setVisit({ browse, origin: selectedKey, archived: true });
              setArchivedJump({ account: accountId, key, id });
            } else {
              const page = await fetchTimeline(accountId, key, id, "around", signal, true);
              if (
                signal.aborted ||
                !page?.messages.some((m) => getMessageId(m) === id && !isMessageRecalled(m))
              )
                return false;
              const top =
                document.querySelector<HTMLElement>('[data-testid="message-pane"] [role="log"]')?.scrollTop ??
                0;
              favorites.setVisit({
                browse,
                origin: selectedKey,
                parked: { pane, searchOpen: activeRightPanel === "search", generation: favorites.generation, top },
              });
              if (activeRightPanel === "search") setActiveRightPanel(null);
              favorites.setGeneration((n) => n + 1);
              favorites.setDestination({ key, id, page });
              if (key !== selectedKey) selectConversation(key);
            }
            favorites.setList(undefined);
            return true;
          }}
        />
      )}
      {!favorites.list && notice}
      {rowGroup && rowSettings && (
        <GroupSettings
          key={rowSettings.account + ":" + rowSettings.id}
          accountId={rowSettings.account}
          id={rowSettings.id}
          name={rowGroup.user.name}
          fromRow={{ button: rowSettings.button, close: () => setRowSettings(null) }}
          filter={rowGroup.bannerFilter}
          onFilterSaved={bannerFilterSaved}
          onSaved={toggleMute}
          reminder={desktopReminderDraft(rowGroup)}
          onSaveDesktop={saveDesktopReminder}
        />
      )}

      <SettingsModal
        scale={scale}
        unsaved={unsaved}
        changeScale={changeScale}
        onMerging={setMerging}
        accountNotice={accountNotice?.body}
        isOpen={settingsOpen}
        onClose={() => {
          if (!merging) setSettingsOpen(false);
        }}
        settings={settings}
        onUpdateSettings={setSettings}
        onPreviewSound={previewSound}
        accountId={accountId || null}
        contactsErrorCode={contactsErrorCode}
        onLogin={handleLogin}
        onLogout={handleLogout}
        loginPending={loginPending}
      />

      {archivedJump && accountId === archivedJump.account && (
        <HistoryDialog
          account={accountId}
          initial={archivedJump}
          bar={bar}
          end={endFavorites}
          close={() => {
            endFavorites();
            setArchivedJump(null);
          }}
        />
      )}

      <NotificationToastContainer
        toasts={toasts.filter(
          (toast) =>
            toast !== accountNotice &&
            (toast.toastSession === undefined || toast.toastSession === toastSession),
        )}
        onDismiss={handleDismissToast}
      />
    </div>
  );
}

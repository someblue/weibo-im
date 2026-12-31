"use client";

import React, { useEffect, useState } from "react";
import { AccountList } from "./Accounts";
import { DesktopUpdateControl } from "./DesktopUpdateControl";
import { BackupControl } from "@/components/backup/BackupControl";
import { BuildStamp } from "./BuildStamp";
import { Bell, BellOff, LogIn, LogOut, Type, Database, Info, UserRound, Volume2, VolumeX } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FullscreenPage } from "./FullscreenPage";
import { DisplaySettings, type DisplayProps } from "./DisplaySettings";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  NotificationPermissionState,
  readNotificationPermission,
  requestNotificationPermission,
  sendDesktopNotification,
} from "@/client/im/notifications";
import { cn } from "@/lib/utils";
import { IMSettings } from "@/types/im";

const sections = [
  { id: "appearance", title: "外观与显示", icon: Type },
  { id: "notifications", title: "消息通知", icon: Bell },
  { id: "account", title: "微博账号", icon: UserRound },
  { id: "history", title: "聊天记录", icon: Database },
  { id: "version", title: "版本与反馈", icon: Info },
];

interface SettingsModalProps extends DisplayProps {
  onMerging: (busy: boolean) => void;
  isOpen: boolean;
  accountNotice?: string;
  onClose: () => void;
  settings: IMSettings;
  onUpdateSettings: (newSettings: IMSettings) => void;
  onPreviewSound: () => void;
  /** Null before the first successful contacts read; the account namespace once signed in. */
  accountId?: string | null;
  contactsErrorCode?: string | null;
  onLogin?: () => void;
  onLogout?: () => void;
  loginPending?: boolean;
}

const SETTING_CARD_CLASSES = "p-3.5";

const PERMISSION_BADGES: Record<NotificationPermissionState, { label: string; className: string }> = {
  granted: {
    label: "已授权 (Granted)",
    className: "border-success/40 bg-success/10 text-success",
  },
  denied: {
    label: "已拒绝 (Denied)",
    className: "border-destructive/40 bg-destructive/10 text-destructive",
  },
  default: {
    label: "待授权 (Default)",
    className: "border-warning-border bg-warning-surface text-warning",
  },
  "system-managed": {
    label: "系统管理 (System)",
    className: "border-primary/40 bg-primary/10 text-primary",
  },
};

const DELIVERY_MESSAGES = {
  delivered: "已发送，请查看系统通知中心。",
  submitted:
    "已调用系统通知接口，请查看通知中心。应用无法确认横幅是否显示。若没有记录，可在“系统设置 → 通知 → Weibo IM”中检查通知设置。",
  unsupported: "当前浏览器不支持系统通知，只能使用应用内提醒。",
  denied: "浏览器尚未授予通知权限。",
} as const;

function SettingRow({
  id,
  icon,
  title,
  description,
  checked,
  onCheckedChange,
}: {
  id: string;
  icon: React.ReactNode;
  title: string;
  description: string;
  checked: boolean;
  onCheckedChange: (nextChecked: boolean) => void;
}) {
  return (
    <div className={cn(SETTING_CARD_CLASSES, "flex items-center justify-between gap-4")}>
      <div className="space-y-0.5">
        <Label htmlFor={id} className="gap-1.5">
          {icon}
          {title}
        </Label>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} className="shrink-0" />
    </div>
  );
}

export function SettingsModal({
  scale,
  changeScale,
  unsaved,
  onMerging,
  isOpen,
  accountNotice,
  onClose,
  settings,
  onUpdateSettings,
  onPreviewSound,
  accountId = null,
  contactsErrorCode,
  onLogin,
  onLogout,
  loginPending = false,
}: SettingsModalProps) {
  const target = React.useRef<number | null>(null);
  const [permission, setPermission] = useState<NotificationPermissionState>(readNotificationPermission);
  const [deliveryNote, setDeliveryNote] = useState<string | null>(null);
  const [testPending, setTestPending] = useState(false);
  const [backupAccount, setBackupAccount] = useState<string | null>(null);
  useEffect(() => {
    if (!isOpen) target.current = null;
    if (!isOpen || accountId) return;
    const abort = new AbortController();
    // A new machine may already be authenticated locally while its first contacts request is offline.
    void fetch("/api/backup", { headers: { "X-Backup-Session": "1" }, signal: abort.signal })
      .then((r) => r.json())
      .then((r) => {
        if (!abort.signal.aborted) setBackupAccount(r.account);
      })
      .catch(() => {});
    return () => {
      abort.abort();
      setBackupAccount(null);
    };
  }, [accountId, isOpen]);
  const currentBackupAccount = accountId || backupAccount;
  const permissionBadge = PERMISSION_BADGES[permission];
  // On the desktop the plugin answers every permission request with "granted"; the switch that
  // decides whether a banner appears is in the operating system, so there is nothing to request.
  const canSendNotifications = permission === "granted" || permission === "system-managed";

  const handleRequestPermission = async () => {
    const result = await requestNotificationPermission();
    setPermission(result);
    if (result === "granted") {
      await sendDesktopNotification("微博私信桌面端", {
        body: "系统桌面通知已成功开启！新消息将实时推送提醒。",
      });
    }
  };

  /*
   * The only place a delivery failure can be seen. Everywhere else the in-app toast covers for it,
   * which is exactly how a broken notification channel stayed invisible before.
   */
  const handleTestNotification = async () => {
    if (testPending) return;
    if (settings.soundEnabled) {
      onPreviewSound();
    }
    setTestPending(true);
    setDeliveryNote("正在发送测试通知，请稍候…");
    try {
      const outcome = await sendDesktopNotification("微博即时通知", {
        body: "【测试通知】收到一条测试即时消息！",
      });
      if (outcome.status === "failed") {
        setDeliveryNote(outcome.reason === "bridge-timeout" ? outcome.message : `发送失败：${outcome.message}`);
      } else {
        setDeliveryNote(DELIVERY_MESSAGES[outcome.status]);
      }
    } finally {
      setTestPending(false);
    }
  };

  const viewport = React.useRef<HTMLDivElement>(null);
  const [active, setActive] = useState("appearance");
  const visible = sections.filter(({ id }) => id !== "history" || currentBackupAccount);

  // A notification click can also close the page without going through Back.
  if (!isOpen && active !== "appearance") setActive("appearance");

  function navigate(id: string) {
    const page = viewport.current;
    const section = page?.querySelector<HTMLElement>(`[data-section="${id}"]`);
    if (!page || !section) return;
    const top = Math.min(section.offsetTop - 16, page.scrollHeight - page.clientHeight);
    setActive(id);
    target.current = Math.abs(page.scrollTop - top) < 1 ? null : top;
    page.scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }

  function followScroll(event: React.UIEvent<HTMLDivElement>) {
    const page = event.currentTarget;
    if (target.current !== null) {
      if (Math.abs(target.current - page.scrollTop) < 1) target.current = null;
      return;
    }
    const blocks = Array.from(page.querySelectorAll<HTMLElement>("[data-section]"));
    const bottom = page.scrollHeight - page.clientHeight - page.scrollTop < 1;
    const current = bottom ? blocks.at(-1) : blocks.findLast((block) => block.offsetTop <= page.scrollTop + 32);
    setActive(current?.dataset.section ?? "appearance");
  }

  function interrupt() {
    target.current = null;
  }
  const content: Record<string, React.ReactNode> = {
    appearance: (
      <DisplaySettings
        scale={scale}
        unsaved={unsaved}
        changeScale={(next) => {
          interrupt();
          viewport.current?.scrollTo({ top: 0, behavior: "instant" });
          setActive("appearance");
          changeScale(next);
        }}
      />
    ),
    notifications: (
      <div className="divide-y rounded-xl border bg-card">
        <SettingRow
          id="setting-do-not-disturb"
          icon={<BellOff className="size-3.5 text-destructive" />}
          title="全局消息免打扰"
          description="普通消息不弹窗、不响铃。群设置允许的 @我 仍可能提醒。未读数字和 @我 标记照常显示。"
          checked={settings.doNotDisturb}
          onCheckedChange={(nextChecked) => {
            onUpdateSettings({ ...settings, doNotDisturb: nextChecked });
          }}
        />

        <SettingRow
          id="setting-sound-enabled"
          icon={
            settings.soundEnabled ? (
              <Volume2 className="size-3.5 text-success" />
            ) : (
              <VolumeX className="size-3.5 text-muted-foreground" />
            )
          }
          title="新消息提示音"
          description="收到未静音的新消息时播放轻柔声响提示。"
          checked={settings.soundEnabled}
          onCheckedChange={(nextChecked) => {
            // Play it on enable so the reader hears what they just turned on.
            if (nextChecked) {
              onPreviewSound();
            }
            onUpdateSettings({ ...settings, soundEnabled: nextChecked });
          }}
        />

        <div className={cn(SETTING_CARD_CLASSES, "space-y-2.5")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-medium text-foreground">
              <Bell className="size-3.5 text-primary" />
              系统原生桌面通知
            </span>
            <Badge
              variant="outline"
              className={cn("shrink-0 rounded-sm font-mono text-2xs", permissionBadge.className)}
            >
              {permissionBadge.label}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {permission === "system-managed"
              ? "在后台或窗口失焦时，通过系统通知中心弹出新消息横幅；是否允许由操作系统的通知设置决定。"
              : "在后台或窗口失焦时，通过操作系统通知中心弹出新消息横幅。"}
          </p>

          {canSendNotifications ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={testPending}
              onClick={() => {
                void handleTestNotification();
              }}
              data-testid="settings-test-notification"
            >
              {testPending ? <Spinner /> : <Bell className="size-3 text-primary" />}
              {testPending ? "正在发送…" : "发送测试通知"}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                void handleRequestPermission();
              }}
            >
              授予系统通知权限
            </Button>
          )}

          {deliveryNote && (
            <p
              className="text-xs text-muted-foreground"
              role="status"
              aria-live="polite"
              data-testid="settings-test-notification-status"
            >
              {deliveryNote}
            </p>
          )}
        </div>
      </div>
    ),
    account: <AccountList fallback={(
      <div className="rounded-xl border bg-card p-3.5" data-testid="settings-account">
        <p className="font-semibold">{currentBackupAccount ? "已登录微博账号" : "尚未登录微博账号"}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {currentBackupAccount
            ? "登录状态保存在当前用户的应用数据目录。退出后会清除登录凭证，本地历史会保留，重新登录同一账号可继续查看。"
            : "尚未登录。点击后会打开微博官方登录页，密码、扫码、短信都可以；本应用不经手你的密码。"}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" disabled={loginPending} onClick={onLogin} data-testid="settings-login">
            {loginPending ? <Spinner /> : <LogIn className="size-3" />}
            {currentBackupAccount ? "重新登录 / 切换账号" : "登录微博"}
          </Button>
          {currentBackupAccount && onLogout && (
            <Button type="button" size="sm" variant="outline" onClick={onLogout} data-testid="settings-logout">
              <LogOut className="size-3" />
              退出登录
            </Button>
          )}
        </div>
        {accountNotice && <p role="status" className="mt-2 text-xs">{accountNotice}</p>}
      </div>
    )}/>,
    history: currentBackupAccount && (
      <BackupControl key={currentBackupAccount} account={currentBackupAccount} onMerging={onMerging} />
    ),
    version: (
      <div className="overflow-hidden rounded-xl border bg-card">
        <DesktopUpdateControl />
        <div className="flex flex-wrap items-center gap-2 p-3.5">
          <BuildStamp contactsErrorCode={contactsErrorCode} />
        </div>
      </div>
    ),
  };
  return (
    <FullscreenPage
      open={isOpen}
      close={onClose}
      title="设置"
      navigation={visible.map(({ id, title, icon: Icon }) => (
        <button
          key={id}
          type="button"
          aria-current={active === id ? "location" : undefined}
          className="flex w-full items-center gap-2 rounded-lg border-l-2 border-transparent px-2 py-2 text-sm text-muted-foreground hover:bg-muted aria-[current=location]:border-primary aria-[current=location]:bg-accent aria-[current=location]:font-semibold aria-[current=location]:text-accent-foreground"
          onClick={() => navigate(id)}
        >
          <Icon className="size-4" />
          {title}
        </button>
      ))}
    >
      <div
        ref={viewport}
        onScroll={followScroll}
        onWheel={interrupt}
        onTouchStart={interrupt}
        onKeyDown={interrupt}
        onPointerDown={interrupt}
        className="relative min-w-0 flex-1 space-y-6 overflow-y-auto px-[3vw] py-4 text-sm wrap-anywhere"
      >
        {visible.map(({ id, title }) => (
          <section key={id} data-section={id} className="mx-auto max-w-5xl space-y-2">
            <h2 className="text-lg font-semibold">{title}</h2>
            {content[id]}
          </section>
        ))}
      </div>
    </FullscreenPage>
  );
}

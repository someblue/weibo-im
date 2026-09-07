"use client";

import React, { useState } from "react";
import { Bell, BellOff, LogIn, LogOut, SlidersHorizontal, Volume2, VolumeX } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  playMessageSound,
  requestNotificationPermission,
  sendDesktopNotification,
} from "@/client/im/notifications";
import { cn } from "@/lib/utils";
import { IMSettings } from "@/types/im";

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: IMSettings;
  onUpdateSettings: (newSettings: IMSettings) => void;
  /** Null before the first successful contacts read; the account namespace once signed in. */
  accountId?: string | null;
  onLogin?: () => void;
  onLogout?: () => void;
  loginPending?: boolean;
}

/** Every block in this dialog is the same inset card; only its contents differ. */
const SETTING_CARD_CLASSES = "rounded-xl border border-border bg-background p-3.5";

const PERMISSION_BADGES: Record<NotificationPermission, { label: string; className: string }> = {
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
};

function readNotificationPermission(): NotificationPermission {
  if (typeof window !== "undefined" && "Notification" in window) {
    return Notification.permission;
  }
  return "default";
}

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
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        className="shrink-0"
      />
    </div>
  );
}

export function SettingsModal({
  isOpen,
  onClose,
  settings,
  onUpdateSettings,
  accountId = null,
  onLogin,
  onLogout,
  loginPending = false,
}: SettingsModalProps) {
  const [permission, setPermission] = useState<NotificationPermission>(readNotificationPermission);
  const permissionBadge = PERMISSION_BADGES[permission];

  const handleRequestPermission = async () => {
    const result = await requestNotificationPermission();
    setPermission(result);
    if (result === "granted") {
      sendDesktopNotification("微博私信桌面端", {
        body: "系统桌面通知已成功开启！新消息将实时推送提醒。",
      });
    }
  };

  const handleTestNotification = () => {
    if (settings.soundEnabled) {
      playMessageSound();
    }
    sendDesktopNotification("微博即时通知", {
      body: "【测试通知】收到一条测试即时消息！",
    });
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <DialogContent className="gap-0 overflow-hidden p-0 select-none sm:max-w-md">
        <DialogHeader className="border-b border-border bg-background p-4">
          <DialogTitle className="flex items-center gap-2">
            <SlidersHorizontal className="size-4 text-primary" />
            通知与消息偏好设置
          </DialogTitle>
          <DialogDescription className="sr-only">
            设置全局免打扰、新消息提示音与系统原生桌面通知。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3.5 bg-card p-5 text-sm text-secondary-foreground">
          <SettingRow
            id="setting-do-not-disturb"
            icon={<BellOff className="size-3.5 text-destructive" />}
            title="全局消息免打扰 (Do Not Disturb)"
            description="开启后，所有会话不再推送桌面横幅通知与提示音（@我 消息仍保留视觉标记）。"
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
                playMessageSound();
              }
              onUpdateSettings({ ...settings, soundEnabled: nextChecked });
            }}
          />

          <div className={cn(SETTING_CARD_CLASSES, "space-y-2.5")}>
            <div className="flex items-center justify-between gap-2">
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
              在后台或窗口失焦时，通过操作系统通知中心弹出新消息横幅。
            </p>

            {permission === "granted" ? (
              <Button type="button" size="sm" variant="outline" onClick={handleTestNotification}>
                <Bell className="size-3 text-primary" />
                发送测试通知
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
          </div>
        </div>

        {(onLogin ?? onLogout) && (
          /*
           * The error banner offers a login when there is no session; this is the same action for
           * the other half of the lifecycle — signing out, and signing back in as someone else.
           * Without it `weibo_logout` would be a command nothing can reach.
           */
          <div className={SETTING_CARD_CLASSES} data-testid="settings-account">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <LogIn className="size-3.5 text-primary" />
              微博账号
            </p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {accountId
                ? "登录状态保存在应用数据目录，权限 600；退出只删除凭证，本地历史保留，重新登录同一账号后仍可读取。"
                : "尚未登录。点击后会打开微博官方登录页，密码、扫码、短信都可以；本应用不经手你的密码。"}
            </p>
            <div className="mt-2 flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={loginPending}
                onClick={onLogin}
                data-testid="settings-login"
              >
                {loginPending ? <Spinner /> : <LogIn className="size-3" />}
                {accountId ? "重新登录 / 切换账号" : "登录微博"}
              </Button>
              {accountId && onLogout && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onLogout}
                  data-testid="settings-logout"
                >
                  <LogOut className="size-3" />
                  退出登录
                </Button>
              )}
            </div>
          </div>
        )}

        <DialogFooter className="border-t border-border bg-background p-3.5">
          <DialogClose render={<Button type="button" size="sm" />}>完成</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

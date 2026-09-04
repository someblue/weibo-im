"use client";

import React, { useState, useEffect } from "react";
import { IMSettings } from "@/types/im";
import {
  Bell,
  BellOff,
  Volume2,
  VolumeX,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { requestNotificationPermission, sendDesktopNotification, playMessageSound } from "@/lib/weibo-service";

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: IMSettings;
  onUpdateSettings: (newSettings: IMSettings) => void;
}

export function SettingsModal({
  isOpen,
  onClose,
  settings,
  onUpdateSettings,
}: SettingsModalProps) {
  const [perm, setPerm] = useState<NotificationPermission>(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      return Notification.permission;
    }
    return "default";
  });

  // ESC key to close modal
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleRequestPerm = async () => {
    const res = await requestNotificationPermission();
    setPerm(res);
    if (res === "granted") {
      sendDesktopNotification("微博私信桌面端", {
        body: "系统桌面通知已成功开启！新消息将实时推送提醒。",
      });
    }
  };

  const handleTestNotification = () => {
    if (settings.soundEnabled) {
      playMessageSound();
    }
    sendDesktopNotification("河湾读书群", {
      body: "【测试通知】样例成员18：@DemoMember 收到一条测试即时消息！",
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 select-none animate-fade-in">
      <div className="w-full max-w-md bg-white border border-[#E5DFD5] rounded-2xl shadow-xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="p-4 border-b border-[#E5DFD5] bg-[#FAF8F5] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-orange-600" />
            <h3 className="text-sm font-semibold text-stone-900">通知与消息偏好设置</h3>
          </div>
          <button
            onClick={onClose}
            className="text-stone-400 hover:text-stone-700 p-1 rounded-md hover:bg-[#EFEAE1] transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-3.5 text-xs text-stone-700 bg-white">
          {/* Global DND */}
          <div className="flex items-center justify-between p-3.5 rounded-xl bg-[#FAF8F5] border border-[#E7E1D8]">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 font-medium text-stone-900">
                <BellOff className="h-3.5 w-3.5 text-rose-600" />
                <span>全局消息免打扰 (Do Not Disturb)</span>
              </div>
              <p className="text-[11px] text-stone-500">
                开启后，所有会话不再推送桌面横幅通知与提示音（@我 消息仍保留视觉标记）。
              </p>
            </div>
            <button
              onClick={() =>
                onUpdateSettings({ ...settings, doNotDisturb: !settings.doNotDisturb })
              }
              className={`w-11 h-6 flex items-center rounded-full p-1 cursor-pointer transition-colors ${
                settings.doNotDisturb ? "bg-rose-500 justify-end" : "bg-stone-300 justify-start"
              }`}
            >
              <span className="bg-white w-4 h-4 rounded-full shadow-xs" />
            </button>
          </div>

          {/* Sound Notification */}
          <div className="flex items-center justify-between p-3.5 rounded-xl bg-[#FAF8F5] border border-[#E7E1D8]">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 font-medium text-stone-900">
                {settings.soundEnabled ? (
                  <Volume2 className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5 text-stone-400" />
                )}
                <span>新消息提示音</span>
              </div>
              <p className="text-[11px] text-stone-500">
                收到未静音的新消息时播放轻柔声响提示。
              </p>
            </div>
            <button
              onClick={() => {
                const next = !settings.soundEnabled;
                if (next) playMessageSound();
                onUpdateSettings({ ...settings, soundEnabled: next });
              }}
              className={`w-11 h-6 flex items-center rounded-full p-1 cursor-pointer transition-colors ${
                settings.soundEnabled ? "bg-emerald-500 justify-end" : "bg-stone-300 justify-start"
              }`}
            >
              <span className="bg-white w-4 h-4 rounded-full shadow-xs" />
            </button>
          </div>

          {/* Desktop Notification System Permission */}
          <div className="p-3.5 rounded-xl bg-[#FAF8F5] border border-[#E7E1D8] space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-medium text-stone-900">
                <Bell className="h-3.5 w-3.5 text-blue-600" />
                <span>系统原生桌面通知</span>
              </div>
              <span
                className={`text-[10px] px-2 py-0.5 rounded font-mono ${
                  perm === "granted"
                    ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                    : perm === "denied"
                    ? "bg-rose-100 text-rose-800 border border-rose-300"
                    : "bg-amber-100 text-amber-800 border border-amber-300"
                }`}
              >
                {perm === "granted"
                  ? "已授权 (Granted)"
                  : perm === "denied"
                  ? "已拒绝 (Denied)"
                  : "待授权 (Default)"}
              </span>
            </div>
            <p className="text-[11px] text-stone-500">
              在后台或窗口失焦时，通过操作系统通知中心弹出新消息横幅。
            </p>

            <div className="flex items-center gap-2 pt-1">
              {perm !== "granted" ? (
                <button
                  onClick={handleRequestPerm}
                  className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer shadow-2xs"
                >
                  授予系统通知权限
                </button>
              ) : (
                <button
                  onClick={handleTestNotification}
                  className="px-3 py-1.5 rounded-md bg-white hover:bg-stone-50 text-stone-800 text-xs font-medium border border-[#E2DBD0] cursor-pointer flex items-center gap-1.5 shadow-2xs"
                >
                  <Bell className="h-3 w-3 text-orange-600" />
                  发送测试通知
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="p-3.5 bg-[#FAF8F5] border-t border-[#E5DFD5] flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold cursor-pointer shadow-xs"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
}

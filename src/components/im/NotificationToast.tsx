"use client";

import React from "react";
import { Bell, X } from "lucide-react";

export interface ToastItem {
  id: string;
  title: string;
  body: string;
  isMention?: boolean;
}

interface NotificationToastProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export function NotificationToastContainer({
  toasts,
  onDismiss,
}: NotificationToastProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="fixed top-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none select-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto p-3.5 rounded-xl shadow-lg border backdrop-blur-md flex items-start gap-3 transition-all duration-300 animate-in fade-in slide-in-from-top-3 ${
            t.isMention
              ? "bg-[#FFFBEB]/95 border-orange-400 text-stone-900 ring-2 ring-orange-200/60"
              : "bg-white/95 border-[#E2DBD0] text-stone-900"
          }`}
        >
          <div
            className={`p-2 rounded-lg ${
              t.isMention
                ? "bg-orange-100 text-orange-600"
                : "bg-blue-50 text-blue-600"
            }`}
          >
            <Bell className="h-4 w-4" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 mb-0.5">
              <span className="text-xs font-semibold truncate text-stone-900">{t.title}</span>
              {t.isMention && (
                <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-orange-500 text-white">
                  @有人@我
                </span>
              )}
            </div>
            <p className="text-[11px] text-stone-600 line-clamp-2 leading-relaxed">
              {t.body}
            </p>
          </div>
          <button
            onClick={() => onDismiss(t.id)}
            className="text-stone-400 hover:text-stone-700 p-1 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

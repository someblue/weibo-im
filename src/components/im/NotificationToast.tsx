"use client";

import React from "react";
import { Bell, X } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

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

export function NotificationToastContainer({ toasts, onDismiss }: NotificationToastProps) {
  if (toasts.length === 0) {
    return null;
  }

  return (
    <div
      // The stack is a pass-through overlay; only the cards themselves take pointer events, so a
      // toast never blocks a click on the conversation it is announcing.
      className="pointer-events-none fixed top-4 right-4 z-50 flex w-full max-w-sm flex-col gap-2 select-none"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role="status"
          className={cn(
            "pointer-events-auto flex items-start gap-3 rounded-xl border p-3.5 text-foreground shadow-lg backdrop-blur-md transition-all duration-300 animate-in fade-in slide-in-from-top-3",
            toast.isMention
              ? "border-primary/50 bg-warning-surface/95 ring-2 ring-primary/25"
              : "border-border bg-card/95"
          )}
        >
          <div
            className={cn(
              "rounded-lg p-2",
              toast.isMention ? "bg-accent text-primary" : "bg-secondary text-secondary-foreground"
            )}
          >
            <Bell className="size-4" />
          </div>

          <div className="min-w-0 flex-1">
            <div className="mb-0.5 flex items-center gap-1.5">
              <span className="truncate text-sm font-semibold">{toast.title}</span>
              {toast.isMention && (
                <Badge className="h-4 shrink-0 rounded-sm px-1.5 text-3xs font-bold">
                  @有人@我
                </Badge>
              )}
            </div>
            <p className="line-clamp-2 text-xs leading-relaxed text-secondary-foreground">
              {toast.body}
            </p>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="关闭通知"
            onClick={() => {
              onDismiss(toast.id);
            }}
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      ))}
    </div>
  );
}

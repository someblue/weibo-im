"use client";

import { Check, RotateCcw, Send, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { displaySizes, type DisplayScale } from "@/client/im/display-scale";

export interface DisplayProps {
  scale: DisplayScale;
  changeScale: (scale: DisplayScale) => void;
  unsaved: boolean;
}

export function DisplaySettings({ scale, changeScale, unsaved }: DisplayProps) {
  return (
    <div className="@container space-y-3 rounded-xl border bg-card p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">字体与界面大小</h3>
        <Button size="sm" variant="ghost" className="text-primary" onClick={() => changeScale(100)}>
          <RotateCcw />
          恢复默认
        </Button>
      </div>
      <div
        role="radiogroup"
        aria-label="字体与界面大小"
        className="grid grid-cols-2 gap-2 @min-[30rem]:grid-cols-4"
      >
        {displaySizes.map(({ label, percent }) => (
          <label
            key={percent}
            className="relative flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-lg border hover:bg-muted has-checked:border-primary has-checked:bg-accent has-checked:font-semibold has-checked:text-accent-foreground has-focus-visible:ring-2"
          >
            <input
              type="radio"
              name="display-scale"
              className="absolute inset-0 z-10 size-full cursor-pointer opacity-0"
              checked={scale === percent}
              onChange={() => changeScale(percent)}
            />
            <span aria-hidden style={{ fontSize: percent + "%" }}>
              Aa
            </span>
            {label}
            {scale === percent && <Check className="size-4 text-primary" />}
          </label>
        ))}
      </div>
      {unsaved && (
        <p role="alert" className="text-xs text-destructive">
          本次已生效，重启后可能需要重新设置
        </p>
      )}
      <p className="text-xs text-muted-foreground">实时预览 · 会话顶栏、列表和聊天</p>
      <div
        aria-hidden
        className="grid overflow-hidden rounded-lg border bg-background text-xs @min-[30rem]:grid-cols-[38%_1fr]"
      >
        <div className="bg-secondary">
          <div className="flex items-center gap-2 p-2">
            <span className="grid size-8 place-items-center rounded-full bg-teal-800 text-white">青</span>
            小青 <SlidersHorizontal className="ml-auto size-4" />
          </div>
          <div className="flex items-center gap-2 border-l-2 border-primary bg-card p-2">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-orange-800 text-white">
              林
            </span>
            <div className="min-w-0 flex-1">
              <span className="float-right text-2xs text-muted-foreground">09:12</span>
              <strong className="text-sm">林夏</strong>
              <p className="truncate">周六九点在东门集合。</p>
            </div>
          </div>
        </div>
        <div className="space-y-2 p-3">
          <p className="w-fit rounded-xl border bg-card px-2 py-1 text-sm">周六九点在东门集合。</p>
          <p className="rounded border-l-2 border-primary bg-muted p-1">林夏：周六九点在东门集合。</p>
          <p className="flex items-center justify-between rounded-lg border bg-card p-1 text-base">
            好，我提前十分钟到。
            <Send className="size-4 shrink-0 text-primary" />
          </p>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        整个应用立即调整，包括设置、菜单、助手、头像和按钮。本机所有微博账号共用，重启后保留。
      </p>
    </div>
  );
}

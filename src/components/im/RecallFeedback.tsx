"use client";

import { createContext, useContext, useState } from "react";
import type { RecallStatus } from "@/domain/im/recall";

export const RestoreOriginal = createContext<((text: string) => void) | null>(null);

export function RecallFeedback({ original, status, refresh }: {
  original?: string;
  status?: RecallStatus;
  refresh?: () => void;
}) {
  const restore = useContext(RestoreOriginal);
  const [feedback, setFeedback] = useState("");
  const action = "cursor-pointer text-primary underline-offset-2 hover:underline";
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("已复制");
    } catch {
      setFeedback("复制失败");
    }
  }
  if (!original && !status) return null;
  return <div role="status" className="mt-1 flex flex-wrap items-center justify-end gap-x-2 text-right text-xs wrap-anywhere text-muted-foreground">
    {original && (restore
      ? <button type="button" className={action} onClick={() => restore(original)}>重新编辑</button>
      : <><button type="button" className={action} onClick={() => void copy(original)}>复制原文</button>{feedback && <span className="basis-full">{feedback}</span>}</>)}
    {status?.state === "submitting" && "撤回中…"}
    {status?.state === "checking" && "正在刷新撤回状态…"}
    {status?.state === "expired" && "已超过微博允许的撤回时间，消息未撤回。"}
    {status?.state === "rejected" && (status.reason || "撤回失败") + "，消息未撤回。"}
    {status?.state === "pending" && <>撤回结果待确认<button type="button" className={action} onClick={refresh}>刷新状态</button></>}
  </div>;
}

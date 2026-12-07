import { useEffect, useState } from "react";
import type { WeiboMessage } from "@/types/im";
import { Button } from "@/components/ui/button";

export type LocateQuote = (reply: WeiboMessage, signal: AbortSignal) => Promise<string | null>;

export function QuoteLookup({ reply, locate, onChoose, onClose }: {
  reply: WeiboMessage;
  locate: LocateQuote;
  onChoose: (id: string) => void;
  onClose: () => void;
}) {
  const [error, setError] = useState("");
  useEffect(() => {
    if (!reply.quote?.id) return;
    const request = new AbortController();
    void locate(reply, request.signal).then(sourceId => {
      if (request.signal.aborted) return;
      if (sourceId) onChoose(sourceId);
      else setError("可用聊天记录中找不到这条原消息。");
    }).catch(reason => {
      if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : "无法加载聊天记录。");
    });
    return () => request.abort();
  }, [reply, locate, onChoose]);

  const notice = reply.quote?.id ? error : "这条引用缺少原消息 ID，无法定位。";
  return <div className="flex items-center justify-between border-b px-4 py-1 text-sm">
    <span role="status">{notice || "正在查找原消息…"}</span>
    <Button type="button" size="xs" variant="ghost" onClick={onClose}>{notice ? "关闭" : "取消查找"}</Button>
  </div>;
}

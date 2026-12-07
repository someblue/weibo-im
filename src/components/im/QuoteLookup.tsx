import { useEffect, useState } from "react";
import { getMessageId, getMessageSenderName } from "@/domain/im/message";
import { formatSmartTime } from "@/lib/utils";
import type { WeiboMessage } from "@/types/im";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

export type LocateQuote = (reply: WeiboMessage, signal: AbortSignal) => Promise<WeiboMessage[]>;

export function QuoteLookup({ reply, locate, onChoose, onClose }: {
  reply: WeiboMessage;
  locate: LocateQuote;
  onChoose: (id: string) => void;
  onClose: () => void;
}) {
  const [choices, setChoices] = useState<WeiboMessage[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const request = new AbortController();
    void locate(reply, request.signal).then(matches => {
      if (request.signal.aborted) return;
      if (matches.length === 1) onChoose(getMessageId(matches[0]));
      else if (matches.length) setChoices(matches);
      else setError("可用聊天记录中找不到这条原消息。");
    }).catch(reason => {
      if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : "无法加载聊天记录。");
    });
    return () => request.abort();
  }, [reply, locate, onChoose]);

  if (choices.length) return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent>
      <DialogTitle>选择原消息</DialogTitle>
      <DialogDescription>这条引用与多条较早的消息相符。</DialogDescription>
      <div className="max-h-72 overflow-y-auto">
        {choices.map(message => <button type="button" key={getMessageId(message)} onClick={() => onChoose(getMessageId(message))}
          className="block w-full cursor-pointer rounded-md px-2 py-2 text-left hover:bg-muted">
          <span className="flex justify-between gap-2 text-sm"><strong>{getMessageSenderName(message)}</strong>
            <time>{formatSmartTime(message.time || message.created_at)}</time></span>
          <span className="line-clamp-2 text-xs text-muted-foreground">{message.content || message.text || reply.quote?.text}</span>
        </button>)}
      </div>
    </DialogContent>
  </Dialog>;
  return <div className="flex items-center justify-between border-b px-4 py-1 text-sm">
    <span role="status">{error || "正在查找原消息…"}</span>
    <Button type="button" size="xs" variant="ghost" onClick={onClose}>{error ? "关闭" : "取消查找"}</Button>
  </div>;
}

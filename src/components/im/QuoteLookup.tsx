import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { getMessageId } from "@/domain/im/message";
import { samePlainReply, type QuoteResult } from "@/client/im/quote-navigation";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { QuoteFailureReason, WeiboMessage } from "@/types/im";
import { Button } from "@/components/ui/button";

export type LocateQuote = (reply: WeiboMessage, signal: AbortSignal, onUpstream: () => void, reading?: WeiboMessage[]) => Promise<QuoteResult>;
type Phase = "local" | "upstream" | "missing" | "failed";
const captions: Record<Phase, string> = {
  local: "正在查找原消息…", upstream: "正在查找更早的聊天记录…",
  missing: "无法定位原消息", failed: "聊天记录加载失败",
};

export function useQuoteLookup(messages: WeiboMessage[], locate: LocateQuote, choose: (
  id: string, source: HTMLButtonElement | undefined, signal: AbortSignal,
) => void) {
  const active = useRef<AbortController | null>(null);
  const [feedback, setFeedback] = useState<{ reply: WeiboMessage; phase: Phase; explanation?: QuoteFailureReason } | null>(null);
  if (feedback?.explanation) {
    const current = messages.find(row => getMessageId(row) === getMessageId(feedback.reply));
    if (!current || !samePlainReply(feedback.reply, current)) setFeedback(null);
  }
  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setFeedback(null);
  }, []);
  useLayoutEffect(() => () => active.current?.abort(), []);

  const open = useCallback((reply: WeiboMessage, keyboardSource?: HTMLButtonElement) => {
    cancel();
    const request = new AbortController();
    active.current = request;
    let keyboard = keyboardSource !== undefined && document.activeElement === keyboardSource;
    const relinquish = () => { keyboard = false; };
    keyboardSource?.addEventListener("blur", relinquish, { once: true, signal: request.signal });
    let phase: Phase = "local";
    let visible = false;
    const timer = window.setTimeout(() => {
      visible = true;
      if (!request.signal.aborted) setFeedback({ reply, phase });
    }, 100);
    void locate(reply, request.signal, () => {
      phase = "upstream";
      if (visible && !request.signal.aborted) setFeedback({ reply, phase });
    }).then(result => {
      if (request.signal.aborted) return;
      if (typeof result === "string") {
        setFeedback(null);
        choose(result, keyboard ? keyboardSource : undefined, request.signal);
      } else setFeedback({ reply, phase: "missing", explanation: result ?? undefined });
    }).catch(() => {
      if (!request.signal.aborted) setFeedback({ reply, phase: "failed" });
    }).finally(() => {
      window.clearTimeout(timer);
      keyboardSource?.removeEventListener("blur", relinquish);
    });
  }, [cancel, choose, locate]);
  return { feedback, open, cancel };
}

export function reasonDescription(confirmedWeb: boolean) {
  return confirmedWeb
    ? "这条回复来自微博网页版。引用内容只是普通文字，没有附上原消息的编号。桌面端可以还原引用样式，但无法确定它对应哪条消息。"
    : "这条回复的引用内容只是普通文字，没有附上原消息的编号。桌面端可以还原引用样式，但无法确定它对应哪条消息。";
}

function QuoteReason({ rawText, onOpenChange }: { rawText: string; onOpenChange: (open: boolean) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(rawText);
      setStatus("已复制");
    } catch {
      setStatus("复制失败，请手动复制");
    }
  }
  return <Dialog onOpenChange={open => { setStatus(""); onOpenChange(open); }}>
    <DialogTrigger ref={trigger} className="cursor-pointer text-blue-600 underline underline-offset-2 dark:text-blue-400">
      查看原因
    </DialogTrigger>
    <DialogContent className="max-h-[calc(100dvh-2rem)] gap-3 sm:max-w-[35rem]"
      onWheel={event => event.stopPropagation()}
      onKeyDown={event => { if (event.key !== "Escape") event.stopPropagation(); }}
      finalFocus={() => {
        if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
        return false;
      }}>
      <DialogTitle className="shrink-0 pr-6">为什么无法定位原消息</DialogTitle>
      {/* No verified sending-client field is available in the current protocol. */}
      <DialogDescription className="shrink-0 text-sm leading-relaxed">{reasonDescription(false)}</DialogDescription>
      <div className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border bg-muted/50">
        <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1 text-xs">
          <span className="mr-auto font-medium">收到的原始文本</span>
          <span role="status" className="text-muted-foreground">{status}</span>
          <Button size="xs" variant="ghost" type="button" onClick={copy}><Copy />复制</Button>
        </div>
        <pre tabIndex={0} className="min-h-0 overflow-y-auto overscroll-contain p-3 text-sm wrap-anywhere whitespace-pre-wrap select-text">{rawText}</pre>
      </div>
      <DialogFooter className="shrink-0">
        <DialogClose render={<Button type="button" size="sm" />}>关闭</DialogClose>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function QuoteFeedback({ phase, explanation, onOpenChange, cancel, retry }: {
  explanation?: QuoteFailureReason; onOpenChange: (open: boolean) => void;
  phase: Phase; cancel: () => void; retry: (keyboardSource?: HTMLButtonElement) => void;
}) {
  // The feedback buttons unmount immediately. Keep keyboard ownership on
  // the persistent quote button, including while a retry is in flight.
  function restoreQuote(event: React.MouseEvent<HTMLButtonElement>) {
    if (event.detail !== 0) return;
    const quote = event.currentTarget.closest("[data-message-kind]")
      ?.querySelector<HTMLButtonElement>('[data-slot="message-quote"]');
    quote?.focus({ preventScroll: true });
    return quote ?? undefined;
  }
  return <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
    <span role="status">{captions[phase]}</span>
    {explanation && <QuoteReason rawText={explanation.rawText} onOpenChange={onOpenChange} />}
    {phase === "failed" && <Button type="button" size="xs" variant="ghost" onClick={event => retry(restoreQuote(event))}>重试</Button>}
    <Button type="button" size="xs" variant="ghost" onClick={event => { restoreQuote(event); cancel(); }}>
      {phase === "local" || phase === "upstream" ? "取消" : "关闭"}
    </Button>
  </div>;
}

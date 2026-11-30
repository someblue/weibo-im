"use client";

import { useState, type FormEvent, type KeyboardEvent } from "react";
import { Send } from "lucide-react";
import type { SendTextRequest } from "@/client/im/transport";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

type Draft =
  | { status: "editing" | "sending"; text: string }
  | { status: "failed"; text: string; error: string };

interface MessageComposerProps {
  accountId: string;
  conversationKey: string;
  onSend: (message: SendTextRequest) => Promise<void>;
}

const EMPTY_DRAFT: Draft = { status: "editing", text: "" };

/** The host keys this component by account. Drafts stay in memory across conversation changes. */
export function MessageComposer({ accountId, conversationKey, onSend }: MessageComposerProps) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draft = drafts[conversationKey] ?? EMPTY_DRAFT;
  const sending = draft.status === "sending";

  function updateDraft(next: Draft) {
    setDrafts(previous => ({ ...previous, [conversationKey]: next }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || !draft.text.trim()) return;
    const text = draft.text;
    updateDraft({ status: "sending", text });
    try {
      await onSend({ accountId, conversationKey, text });
      updateDraft(EMPTY_DRAFT);
    } catch (error) {
      updateDraft({
        status: "failed", text,
        error: error instanceof Error ? error.message : "请检查网络连接",
      });
    }
  }

  function handleEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey ||
        event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) event.currentTarget.form?.requestSubmit();
  }

  return (
    <form key={conversationKey} onSubmit={submit} className="shrink-0 space-y-1.5 border-t border-border bg-background px-4 py-3">
      <div className="flex items-end gap-2">
        <Textarea
          aria-label="消息内容"
          placeholder="输入消息"
          title="Enter 发送，Shift+Enter 换行"
          rows={1}
          className="max-h-32 min-h-9 min-w-0 flex-1 resize-none bg-surface-raised"
          value={draft.text}
          readOnly={sending}
          onChange={event => updateDraft({ status: "editing", text: event.target.value })}
          onKeyDown={handleEnter}
        />
        <Button type="submit" size="lg" disabled={sending || !draft.text.trim()}>
          {sending ? <Spinner /> : <Send />}
          {sending ? "发送中" : "发送"}
        </Button>
      </div>
      {draft.status === "failed" && (
        <p role="alert" className="text-sm text-destructive">发送未确认：{draft.error}</p>
      )}
    </form>
  );
}

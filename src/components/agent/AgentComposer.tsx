"use client";

import type { KeyboardEvent, ReactNode, Ref } from "react";
import { AlertCircle, ArrowUp, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

interface AgentComposerProps {
  draft: string;
  inputRef: Ref<HTMLTextAreaElement>;
  canSend: boolean;
  creating: boolean;
  running: boolean;
  sendError: string | null;
  options: ReactNode;
  externalAction: ReactNode;
  onDraftChange: (draft: string) => void;
  onSend: () => void;
  onCancel: () => void;
}

export function AgentComposer({
  draft,
  inputRef,
  canSend,
  creating,
  running,
  sendError,
  options,
  externalAction,
  onDraftChange,
  onSend,
  onCancel,
}: AgentComposerProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (canSend && !running && draft.trim()) onSend();
  };

  return (
    <footer className="shrink-0 border-t border-border bg-background px-3 pt-2 pb-3">
      {sendError && (
        <p
          role="alert"
          data-testid="agent-send-error"
          className="mb-2 flex items-start gap-1.5 rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive"
        >
          <AlertCircle className="mt-0.5 size-3 shrink-0" />
          <span className="min-w-0 break-words">{sendError}</span>
        </p>
      )}
      <div className="rounded-xl border border-input bg-card focus-within:border-ring">
        <textarea
          ref={inputRef}
          rows={2}
          value={draft}
          readOnly={creating}
          aria-label="向 Agent 提问"
          data-testid="agent-composer-input"
          placeholder="问这段聊天…"
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={handleKeyDown}
          className="block max-h-36 min-h-16 w-full resize-y rounded-t-xl bg-transparent px-2.5 pt-2.5 pb-1 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground"
        />
        <div className="flex min-w-0 flex-wrap items-center gap-1 px-2 py-1.5">{options}</div>
        <div className="flex items-center justify-between gap-2 border-t border-border px-2 py-1.5">
          {externalAction}
          {creating ? (
            <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground">
              <Spinner className="size-3" /> 连接中
            </span>
          ) : running ? (
            <Button key="stop" type="button" size="icon-sm" variant="destructive" onClick={onCancel}
              data-testid="agent-stop" title="停止当前回合" aria-label="停止当前回合">
              <Square className="size-3 fill-current" />
            </Button>
          ) : (
            <Button key="send" type="button" size="icon-sm" onClick={onSend}
              disabled={!canSend || !draft.trim()} data-testid="agent-send" title="发送" aria-label="发送">
              <ArrowUp className="size-4" />
            </Button>
          )}
        </div>
      </div>
    </footer>
  );
}

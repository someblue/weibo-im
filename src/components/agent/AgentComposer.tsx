"use client";

import React from "react";
import { AlertCircle, Link2, Send, Square } from "lucide-react";

interface AgentComposerProps {
  draft: string;
  disabled: boolean;
  running: boolean;
  sendError: string | null;
  conversationLabel: string | null;
  onDraftChange: (draft: string) => void;
  onSend: () => void;
  onCancel: () => void;
}

export function AgentComposer({
  draft,
  disabled,
  running,
  sendError,
  conversationLabel,
  onDraftChange,
  onSend,
  onCancel,
}: AgentComposerProps) {
  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends, Shift+Enter keeps the newline; an IME composition must never send.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) {
      return;
    }
    event.preventDefault();
    if (!disabled && !running) {
      onSend();
    }
  };

  return (
    <div className="flex-shrink-0 border-t border-[#E5DFD5] bg-[#F5F2EC] px-3 py-2">
      <p className="mb-1.5 flex items-center gap-1 text-[10px] text-stone-500">
        <Link2 className="h-3 w-3 flex-shrink-0 text-stone-400" />
        <span className="truncate">
          {conversationLabel ? `上下文：${conversationLabel}` : "未绑定私信会话"}
        </span>
      </p>

      {sendError && (
        <p
          data-testid="agent-send-error"
          className="mb-1.5 flex items-start gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] text-rose-700"
        >
          <AlertCircle className="mt-0.5 h-3 w-3 flex-shrink-0" />
          <span className="break-words">{sendError}</span>
        </p>
      )}

      <div className="flex items-end gap-1.5">
        <textarea
          rows={2}
          value={draft}
          disabled={disabled}
          data-testid="agent-composer-input"
          placeholder="向 Agent 描述任务，Enter 发送，Shift+Enter 换行"
          onChange={(event) => {
            onDraftChange(event.target.value);
          }}
          onKeyDown={handleKeyDown}
          className="min-h-[42px] max-h-32 flex-1 resize-y rounded-md border border-[#E5DFD5] bg-white px-2 py-1.5 text-[12px] leading-relaxed text-stone-800 outline-none transition-colors placeholder:text-stone-400 focus:border-orange-400 disabled:cursor-not-allowed disabled:bg-[#F5F2EC]"
        />
        {running ? (
          // Distinct keys stop React from morphing one button into the other, which would
          // cross-fade send into stop and blur the moment the action changes meaning.
          <button
            key="stop"
            type="button"
            onClick={onCancel}
            data-testid="agent-stop"
            title="停止当前回合"
            className="flex h-[42px] w-10 flex-shrink-0 items-center justify-center rounded-md border border-rose-200 bg-rose-50 text-rose-600 transition-colors hover:bg-rose-100 cursor-pointer"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
          </button>
        ) : (
          <button
            key="send"
            type="button"
            onClick={onSend}
            disabled={disabled || draft.trim().length === 0}
            data-testid="agent-send"
            title="发送"
            className="flex h-[42px] w-10 flex-shrink-0 items-center justify-center rounded-md bg-orange-500 text-white transition-colors hover:bg-orange-600 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

"use client";

import React from "react";
import { AlertCircle, Link2, Send, Square } from "lucide-react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group";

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
      {sendError && (
        <p
          data-testid="agent-send-error"
          className="mb-1.5 flex items-start gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] text-rose-700"
        >
          <AlertCircle className="mt-0.5 h-3 w-3 flex-shrink-0" />
          <span className="break-words">{sendError}</span>
        </p>
      )}

      <InputGroup className="bg-white">
        <InputGroupAddon align="block-start" className="pt-1.5 pb-0">
          <InputGroupText className="min-w-0 gap-1 text-[10px] text-stone-500">
            <Link2 className="h-3 w-3 flex-shrink-0 text-stone-400" />
            <span className="truncate">
              {conversationLabel ? `上下文：${conversationLabel}` : "未绑定私信会话"}
            </span>
          </InputGroupText>
        </InputGroupAddon>

        <InputGroupTextarea
          rows={2}
          value={draft}
          disabled={disabled}
          data-testid="agent-composer-input"
          placeholder="向 Agent 描述任务，Enter 发送，Shift+Enter 换行"
          onChange={(event) => {
            onDraftChange(event.target.value);
          }}
          onKeyDown={handleKeyDown}
          className="max-h-32 min-h-[40px] py-1 text-[12px] leading-relaxed text-stone-800 placeholder:text-stone-400"
        />

        <InputGroupAddon align="block-end" className="justify-end pt-0 pb-1.5">
          {running ? (
            // Distinct keys stop React from morphing one button into the other, which would
            // cross-fade send into stop and blur the moment the action changes meaning.
            <InputGroupButton
              key="stop"
              size="icon-xs"
              variant="destructive"
              onClick={onCancel}
              data-testid="agent-stop"
              title="停止当前回合"
              aria-label="停止当前回合"
            >
              <Square className="h-3 w-3 fill-current" />
            </InputGroupButton>
          ) : (
            <InputGroupButton
              key="send"
              size="icon-xs"
              variant="default"
              onClick={onSend}
              disabled={disabled || draft.trim().length === 0}
              data-testid="agent-send"
              title="发送"
              aria-label="发送"
            >
              <Send className="h-3 w-3" />
            </InputGroupButton>
          )}
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

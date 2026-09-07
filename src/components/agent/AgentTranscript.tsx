"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  Bot,
  Brain,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  Info,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { stripInjectedContext, type TranscriptEntry } from "@/client/agent/transcript";
import { AgentMarkdown } from "@/components/agent/AgentMarkdown";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "@/components/ui/empty";
import { Message, MessageAvatar, MessageContent } from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Spinner } from "@/components/ui/spinner";

/**
 * First transcript: text stream, collapsible thinking, tool call titles with their status.
 * Diff views and terminal scrollback are deliberately out of scope (ADR-0003 stage 3).
 *
 * The shell is shadcn's chat primitives — `message` / `bubble` for the rows and
 * `message-scroller` for the stick-to-bottom behaviour, which used to be a hand-rolled
 * scroll listener here. The entry semantics are unchanged: everything still comes from the
 * reducer in `@/client/agent/transcript`, this file only decides how each kind is painted.
 */

interface AgentTranscriptProps {
  entries: TranscriptEntry[];
  busy: boolean;
  replaying: boolean;
  replayProgress: number;
  emptyHint: string;
}

const TOOL_STATUS_LABEL: Record<string, string> = {
  pending: "等待中",
  in_progress: "执行中",
  completed: "已完成",
  failed: "失败",
};

function ToolStatusIcon({ status }: { status: string }) {
  if (status === "completed") {
    return <CircleCheck className="h-3.5 w-3.5 text-emerald-600" />;
  }
  if (status === "failed") {
    return <AlertTriangle className="h-3.5 w-3.5 text-rose-600" />;
  }
  if (status === "in_progress") {
    return <Spinner className="size-3.5 text-orange-600" />;
  }
  return <CircleDashed className="h-3.5 w-3.5 text-stone-400" />;
}

/**
 * Agent-side row. The avatar only marks the agent's own words; thinking, tool calls and the
 * one-line records keep the same gutter so the whole left column stays on one edge.
 */
function AgentRow({ avatar, children }: { avatar?: boolean; children: React.ReactNode }) {
  return (
    <Message align="start" className="gap-1.5">
      {avatar ? (
        <MessageAvatar className="size-5 min-w-5 self-start bg-orange-100 text-orange-600">
          <Bot className="h-3 w-3" />
        </MessageAvatar>
      ) : (
        <div aria-hidden className="w-5 shrink-0" />
      )}
      <MessageContent className="gap-1">{children}</MessageContent>
    </Message>
  );
}

function ThinkingEntry({ entry }: { entry: TranscriptEntry }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <AgentRow>
      <Bubble variant="muted" className="max-w-full">
        <BubbleContent
          data-testid="agent-entry-thinking"
          className="w-full border-[#E5DFD5] bg-[#F5F2EC] p-0"
        >
          <button
            type="button"
            onClick={() => {
              setExpanded((previous) => !previous);
            }}
            aria-expanded={expanded}
            className="flex w-full cursor-pointer items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-stone-600 select-none hover:text-stone-900"
          >
            {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            <Brain className="h-3.5 w-3.5 text-violet-500" />
            <span>思考过程</span>
            <span className="ml-auto font-mono text-[10px] text-stone-400">
              {entry.text.length} 字
            </span>
          </button>
          {expanded && (
            <div className="px-3 pb-2 break-words text-stone-600">
              <AgentMarkdown content={entry.text} variant="thinking" />
            </div>
          )}
        </BubbleContent>
      </Bubble>
    </AgentRow>
  );
}

function EntryBody({ entry }: { entry: TranscriptEntry }) {
  switch (entry.kind) {
    case "user":
      return (
        <Message align="end" className="gap-1.5">
          <MessageContent>
            <Bubble align="end">
              <BubbleContent
                data-testid="agent-entry-user"
                className="rounded-br-sm px-2.5 py-1.5 text-[12px] leading-relaxed break-words whitespace-pre-wrap"
              >
                {stripInjectedContext(entry.text)}
              </BubbleContent>
            </Bubble>
          </MessageContent>
        </Message>
      );
    case "agent":
      return (
        <AgentRow avatar>
          <Bubble variant="outline" className="w-full max-w-full">
            <BubbleContent
              data-testid="agent-entry-text"
              // `w-full` rather than the default `w-fit`: a bubble sized to its content would be
              // pushed to `max-w-full` by the first long code line anyway, and then snap back
              // narrow on the next chunk. A fixed track keeps the stream from jittering, and it
              // is what lets the code block scroll horizontally instead of widening the panel.
              className="w-full rounded-bl-sm border-[#E5DFD5] px-2.5 py-1.5 text-[12px] leading-relaxed break-words text-stone-800"
            >
              <AgentMarkdown content={entry.text} />
            </BubbleContent>
          </Bubble>
        </AgentRow>
      );
    case "thinking":
      return <ThinkingEntry entry={entry} />;
    case "tool":
      return (
        <AgentRow>
          <Bubble variant="outline" className="max-w-full">
            <BubbleContent
              data-testid="agent-entry-tool"
              data-status={entry.tool?.status ?? "pending"}
              className="flex w-full flex-row items-center gap-1.5 border-[#E5DFD5] px-2.5 py-1.5"
            >
              <Terminal className="h-3.5 w-3.5 flex-shrink-0 text-stone-400" />
              <span
                // The avatar gutter narrows the row, so the full command has to stay reachable.
                title={entry.tool?.title}
                className="min-w-0 flex-1 truncate text-[11px] font-medium text-stone-700"
              >
                {entry.tool?.title}
              </span>
              <span className="flex flex-shrink-0 items-center gap-1 text-[10px] text-stone-500">
                <ToolStatusIcon status={entry.tool?.status ?? "pending"} />
                {TOOL_STATUS_LABEL[entry.tool?.status ?? "pending"] ?? entry.tool?.status}
              </span>
            </BubbleContent>
          </Bubble>
        </AgentRow>
      );
    case "permission":
      return (
        <AgentRow>
          <p
            data-testid="agent-entry-permission"
            className="flex items-center gap-1.5 px-0.5 text-[10px] text-stone-500"
          >
            <ShieldCheck className="h-3 w-3 flex-shrink-0 text-emerald-600" />
            <span className="truncate">{entry.text}</span>
          </p>
        </AgentRow>
      );
    case "notice":
      return (
        <AgentRow>
          <p
            data-testid="agent-entry-notice"
            className="flex items-center gap-1.5 px-0.5 text-[10px] text-stone-500"
          >
            <Info className="h-3 w-3 flex-shrink-0 text-stone-400" />
            <span>{entry.text}</span>
          </p>
        </AgentRow>
      );
    default:
      return (
        <AgentRow>
          <Bubble variant="destructive" className="max-w-full">
            <BubbleContent
              data-testid="agent-entry-error"
              className="flex w-full flex-row items-start gap-1.5 border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700"
            >
              <AlertTriangle className="mt-0.5 h-3 w-3 flex-shrink-0" />
              <span className="break-words">{entry.text}</span>
            </BubbleContent>
          </Bubble>
        </AgentRow>
      );
  }
}

export function AgentTranscript({
  entries,
  busy,
  replaying,
  replayProgress,
  emptyHint,
}: AgentTranscriptProps) {
  return (
    // `autoScroll` follows the stream only while the reader is already pinned at the bottom,
    // which is the behaviour the hand-rolled scroll listener used to approximate.
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      <MessageScroller data-testid="agent-transcript" className="flex-1">
        {replaying && (
          <div
            data-testid="agent-replay-progress"
            className="absolute inset-x-2 top-1.5 z-10 flex items-center gap-1.5 rounded-md border border-[#E5DFD5] bg-[#F5F2EC]/95 px-2 py-1 text-[10px] text-stone-600 backdrop-blur"
          >
            <Spinner className="size-3 text-orange-600" />
            正在回放历史，已接收 {replayProgress} 条事件
          </div>
        )}

        <MessageScrollerViewport className="px-3 py-2.5">
          <MessageScrollerContent className="gap-2">
            {entries.length === 0 && !replaying ? (
              <Empty className="gap-2 py-8">
                <EmptyHeader>
                  <EmptyMedia variant="icon" className="bg-[#F0EBE2] text-orange-600">
                    <Bot />
                  </EmptyMedia>
                  <EmptyDescription className="text-[11px] leading-relaxed text-stone-400">
                    {emptyHint}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              entries.map((entry) => (
                <MessageScrollerItem
                  key={entry.id}
                  messageId={entry.id}
                  className="[contain-intrinsic-size:auto_2rem]"
                >
                  <EntryBody entry={entry} />
                </MessageScrollerItem>
              ))
            )}

            {busy && (
              <MessageScrollerItem className="[contain-intrinsic-size:auto_1rem]">
                <p
                  data-testid="agent-busy"
                  className="flex items-center gap-1.5 px-0.5 text-[10px] text-orange-700"
                >
                  <Spinner className="size-3" />
                  Agent 正在处理…
                </p>
              </MessageScrollerItem>
            )}
          </MessageScrollerContent>
        </MessageScrollerViewport>

        <MessageScrollerButton className="border" />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

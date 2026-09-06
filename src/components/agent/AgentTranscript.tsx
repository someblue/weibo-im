"use client";

import React, { useLayoutEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Brain,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  Info,
  Loader2,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { stripInjectedContext, type TranscriptEntry } from "@/client/agent/transcript";

/**
 * First transcript: text stream, collapsible thinking, tool call titles with their status.
 * Diff views and terminal scrollback are deliberately out of scope (ADR-0003 stage 3).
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
    return <Loader2 className="h-3.5 w-3.5 text-orange-600 animate-spin" />;
  }
  return <CircleDashed className="h-3.5 w-3.5 text-stone-400" />;
}

function ThinkingEntry({ entry }: { entry: TranscriptEntry }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="rounded-lg border border-[#E5DFD5] bg-[#F5F2EC]" data-testid="agent-entry-thinking">
      <button
        type="button"
        onClick={() => {
          setExpanded((previous) => !previous);
        }}
        aria-expanded={expanded}
        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-stone-600 hover:text-stone-900 cursor-pointer select-none"
      >
        {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <Brain className="h-3.5 w-3.5 text-violet-500" />
        <span>思考过程</span>
        <span className="ml-auto font-mono text-[10px] text-stone-400">
          {entry.text.length} 字
        </span>
      </button>
      {expanded && (
        <p className="px-3 pb-2 text-[11px] leading-relaxed text-stone-600 whitespace-pre-wrap break-words">
          {entry.text}
        </p>
      )}
    </div>
  );
}

function EntryBody({ entry }: { entry: TranscriptEntry }) {
  switch (entry.kind) {
    case "user":
      return (
        <div className="flex justify-end" data-testid="agent-entry-user">
          <p className="max-w-[85%] rounded-lg rounded-br-sm bg-orange-500 px-2.5 py-1.5 text-[12px] leading-relaxed text-white whitespace-pre-wrap break-words">
            {stripInjectedContext(entry.text)}
          </p>
        </div>
      );
    case "agent":
      return (
        <p
          data-testid="agent-entry-text"
          className="text-[12px] leading-relaxed text-stone-800 whitespace-pre-wrap break-words"
        >
          {entry.text}
        </p>
      );
    case "thinking":
      return <ThinkingEntry entry={entry} />;
    case "tool":
      return (
        <div
          data-testid="agent-entry-tool"
          data-status={entry.tool?.status ?? "pending"}
          className="flex items-center gap-1.5 rounded-lg border border-[#E5DFD5] bg-white px-2.5 py-1.5"
        >
          <Terminal className="h-3.5 w-3.5 flex-shrink-0 text-stone-400" />
          <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-stone-700">
            {entry.tool?.title}
          </span>
          <span className="flex flex-shrink-0 items-center gap-1 text-[10px] text-stone-500">
            <ToolStatusIcon status={entry.tool?.status ?? "pending"} />
            {TOOL_STATUS_LABEL[entry.tool?.status ?? "pending"] ?? entry.tool?.status}
          </span>
        </div>
      );
    case "permission":
      return (
        <p
          data-testid="agent-entry-permission"
          className="flex items-center gap-1.5 text-[10px] text-stone-500"
        >
          <ShieldCheck className="h-3 w-3 flex-shrink-0 text-emerald-600" />
          <span className="truncate">{entry.text}</span>
        </p>
      );
    case "notice":
      return (
        <p
          data-testid="agent-entry-notice"
          className="flex items-center gap-1.5 text-[10px] text-stone-500"
        >
          <Info className="h-3 w-3 flex-shrink-0 text-stone-400" />
          <span>{entry.text}</span>
        </p>
      );
    default:
      return (
        <p
          data-testid="agent-entry-error"
          className="flex items-start gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700"
        >
          <AlertTriangle className="mt-0.5 h-3 w-3 flex-shrink-0" />
          <span className="break-words">{entry.text}</span>
        </p>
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
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  // Only follow the stream while the user is already at the bottom, so reading history is
  // not interrupted by an active turn.
  const handleScroll = () => {
    const node = scrollRef.current;
    if (!node) {
      return;
    }
    pinnedRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
  };

  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (node && pinnedRef.current) {
      node.scrollTop = node.scrollHeight;
    }
  }, [entries, busy]);

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      data-testid="agent-transcript"
      className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-2"
    >
      {replaying && (
        <div
          data-testid="agent-replay-progress"
          className="sticky top-0 z-10 flex items-center gap-1.5 rounded-md border border-[#E5DFD5] bg-[#F5F2EC]/95 px-2 py-1 text-[10px] text-stone-600 backdrop-blur"
        >
          <Loader2 className="h-3 w-3 animate-spin text-orange-600" />
          正在回放历史，已接收 {replayProgress} 条事件
        </div>
      )}

      {entries.length === 0 && !replaying ? (
        <p className="px-1 py-6 text-center text-[11px] leading-relaxed text-stone-400">{emptyHint}</p>
      ) : (
        entries.map((entry) => <EntryBody key={entry.id} entry={entry} />)
      )}

      {busy && (
        <p
          data-testid="agent-busy"
          className="flex items-center gap-1.5 text-[10px] text-orange-700"
        >
          <Loader2 className="h-3 w-3 animate-spin" />
          Agent 正在处理…
        </p>
      )}
    </div>
  );
}

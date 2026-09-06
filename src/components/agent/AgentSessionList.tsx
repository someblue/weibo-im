"use client";

import React from "react";
import { AlertCircle, Loader2, MessageSquare, RefreshCw, Trash2 } from "lucide-react";
import { formatSmartTime } from "@/lib/utils";
import type { AgentDescriptor, AgentSessionRecord } from "@/types/agent";

interface AgentSessionListProps {
  sessions: AgentSessionRecord[];
  agents: AgentDescriptor[];
  loading: boolean;
  error: string | null;
  selectedId: string | null;
  onSelect: (sessionId: string) => void;
  onDelete: (sessionId: string) => void;
  onRetry: () => void;
}

export function AgentSessionList({
  sessions,
  agents,
  loading,
  error,
  selectedId,
  onSelect,
  onDelete,
  onRetry,
}: AgentSessionListProps) {
  const agentName = (id: string) => agents.find((agent) => agent.id === id)?.name ?? id;

  if (error) {
    return (
      <div className="px-3 py-3 text-[11px] text-rose-700" data-testid="agent-sessions-error">
        <p className="flex items-center gap-1.5">
          <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="truncate">{error}</span>
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-1.5 flex items-center gap-1 rounded-md border border-[#E5DFD5] bg-white px-2 py-1 text-[10px] text-stone-600 hover:bg-[#F5F2EC] cursor-pointer"
        >
          <RefreshCw className="h-3 w-3" />
          重试
        </button>
      </div>
    );
  }

  if (loading && sessions.length === 0) {
    return (
      <p className="flex items-center gap-1.5 px-3 py-3 text-[11px] text-stone-500">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        正在读取会话索引…
      </p>
    );
  }

  if (sessions.length === 0) {
    return (
      <p className="px-3 py-3 text-[11px] leading-relaxed text-stone-400">
        还没有会话。点击「新建会话」选择本机 Agent 开始。
      </p>
    );
  }

  return (
    <ul className="max-h-56 overflow-y-auto py-1" data-testid="agent-session-list">
      {sessions.map((session) => {
        const active = session.id === selectedId;
        return (
          <li key={session.id}>
            <div
              className={`group flex items-center gap-2 px-3 py-1.5 cursor-pointer transition-colors ${
                active ? "bg-orange-50 border-l-2 border-orange-500" : "border-l-2 border-transparent hover:bg-[#EFEAE1]"
              }`}
              data-testid={`agent-session-${session.id}`}
              onClick={() => {
                onSelect(session.id);
              }}
            >
              <MessageSquare
                className={`h-3.5 w-3.5 flex-shrink-0 ${active ? "text-orange-600" : "text-stone-400"}`}
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12px] font-medium text-stone-800">
                  {session.title ?? "未命名会话"}
                </p>
                <p className="truncate text-[10px] text-stone-500">
                  {agentName(session.agentId)}
                  {session.model ? ` · ${session.model}` : ""}
                  {session.effort ? ` · ${session.effort}` : ""}
                  {" · "}
                  {formatSmartTime(session.updatedAt)}
                </p>
              </div>
              <button
                type="button"
                title="删除会话"
                aria-label="删除会话"
                data-testid={`agent-session-delete-${session.id}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onDelete(session.id);
                }}
                className="flex-shrink-0 rounded p-1 text-stone-400 opacity-0 transition-opacity hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

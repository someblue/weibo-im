"use client";

import React from "react";
import { AlertCircle, MessageSquare, RefreshCw, Trash2 } from "lucide-react";
import { formatSmartTime } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "@/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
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
      <div className="px-3 py-3 text-xs text-destructive" data-testid="agent-sessions-error">
        <p className="flex items-center gap-1.5">
          <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="truncate">{error}</span>
        </p>
        <Button size="xs" variant="outline" onClick={onRetry} className="mt-1.5 text-2xs">
          <RefreshCw className="h-3 w-3" />
          重试
        </Button>
      </div>
    );
  }

  if (loading && sessions.length === 0) {
    return (
      <p className="flex items-center gap-1.5 px-3 py-3 text-xs text-muted-foreground">
        <Spinner className="size-3.5" />
        正在读取会话索引…
      </p>
    );
  }

  if (sessions.length === 0) {
    return (
      <Empty className="gap-1 py-5">
        <EmptyHeader>
          <EmptyMedia variant="icon" className="bg-muted text-muted-foreground">
            <MessageSquare />
          </EmptyMedia>
          <EmptyDescription className="text-xs leading-relaxed text-muted-foreground">
            还没有会话。点击「新建会话」选择本机 Agent 开始。
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <ItemGroup className="max-h-56 gap-0 overflow-y-auto py-1" data-testid="agent-session-list">
      {sessions.map((session) => {
        const active = session.id === selectedId;
        return (
          <Item
            key={session.id}
            size="xs"
            role="listitem"
            data-testid={`agent-session-${session.id}`}
            onClick={() => {
              onSelect(session.id);
            }}
            className={`cursor-pointer rounded-none border-l-2 px-3 ${
              active
                ? "border-l-primary bg-accent"
                : "border-l-transparent hover:bg-surface-hover"
            }`}
          >
            <ItemMedia variant="icon">
              <MessageSquare
                className={`h-3.5 w-3.5 ${active ? "text-primary" : "text-muted-foreground"}`}
              />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="max-w-full text-sm text-foreground">
                {session.title ?? "未命名会话"}
              </ItemTitle>
              <ItemDescription className="line-clamp-1 text-2xs text-muted-foreground">
                {agentName(session.agentId)}
                {session.model ? ` · ${session.model}` : ""}
                {session.effort ? ` · ${session.effort}` : ""}
                {" · "}
                {formatSmartTime(session.updatedAt)}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                size="icon-xs"
                variant="ghost"
                title="删除会话"
                aria-label="删除会话"
                data-testid={`agent-session-delete-${session.id}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onDelete(session.id);
                }}
                className="size-5 text-muted-foreground opacity-0 transition-opacity group-hover/item:opacity-100 hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </ItemActions>
          </Item>
        );
      })}
    </ItemGroup>
  );
}

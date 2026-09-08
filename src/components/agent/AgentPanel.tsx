"use client";

import React, { useMemo } from "react";
import dynamic from "next/dynamic";
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronRight,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RefreshCw,
} from "lucide-react";
import { useAgentController } from "@/client/agent/useAgentController";
import { AgentComposer } from "@/components/agent/AgentComposer";
import { AgentSessionList } from "@/components/agent/AgentSessionList";
import { NewAgentSession } from "@/components/agent/NewAgentSession";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import type { AcpConfigOption } from "@/types/agent";
import type { ConversationKey } from "@/types/api";
import type { AgentSessionView, SessionPhase } from "@/client/agent/controller";

// Markdown parsing and transcript rendering are the heaviest parts of the sidebar. The panel is
// collapsed on first load, so fetch that client chunk only if the reader actually opens it.
const AgentTranscript = dynamic(
  () => import("@/components/agent/AgentTranscript").then((module) => module.AgentTranscript),
  { loading: () => <div className="min-h-0 flex-1" /> }
);

/**
 * Collapsible agent sidebar (ADR-0003 D9). All state and side effects live in the controller;
 * this component only renders the snapshot and reports intent.
 */

interface AgentPanelProps {
  open: boolean;
  onToggle: () => void;
  /** IM conversation currently selected; bound to new sessions and to every prompt. */
  conversationKey: ConversationKey | null;
  conversationName: string | null;
}

/**
 * Phases worth telling the reader about.
 *
 * `recycled` is deliberately absent. The server drops an idle adapter after ten minutes and the
 * next prompt transparently respawns it and replays the history — nothing the reader does or
 * sees changes, so announcing it only asks them to worry about our process management (S-45).
 * `live` is the ordinary state and needs no chip either; the phases left here are the ones where
 * the panel is not, right now, able to answer.
 */
const PHASE_LABEL: Partial<Record<SessionPhase, string>> = {
  connecting: "连接中",
  replaying: "回放中",
  live: "已连接",
  reconnecting: "重连中",
  disconnected: "连接已断开",
  unavailable: "无法加载",
};

const PHASE_TONE: Partial<Record<SessionPhase, string>> = {
  connecting: "text-muted-foreground",
  replaying: "text-primary",
  live: "text-success",
  reconnecting: "text-warning",
  disconnected: "text-destructive",
  unavailable: "text-destructive",
};

function findOption(options: AcpConfigOption[] | null, category: string, ids: string[]) {
  if (!options) {
    return null;
  }
  return (
    options.find((option) => option.category === category) ??
    options.find((option) => ids.includes(option.id)) ??
    null
  );
}

function ConfigSelect({
  option,
  pending,
  onChange,
  testId,
}: {
  option: AcpConfigOption;
  pending: boolean;
  onChange: (value: string) => void;
  testId: string;
}) {
  const choices = useMemo(() => option.options ?? [], [option.options]);
  // `items` lets the trigger render the selected choice's label instead of its opaque value.
  const items = useMemo(() => {
    const labels: Record<string, React.ReactNode> = {};
    for (const choice of choices) {
      labels[choice.value] = choice.group ? `${choice.group} · ${choice.name}` : choice.name;
    }
    return labels;
  }, [choices]);
  const value = typeof option.currentValue === "string" ? option.currentValue : "";

  return (
    <Select
      size="sm"
      items={items}
      value={value}
      disabled={pending}
      onValueChange={(next) => {
        if (typeof next === "string" && next !== value) {
          onChange(next);
        }
      }}
    >
      <SelectTrigger
        data-testid={testId}
        title={option.name}
        aria-label={option.name}
        className="max-w-[46%] flex-1 bg-card"
      >
        <SelectValue placeholder={option.name} />
      </SelectTrigger>
      <SelectContent>
        {choices.map((choice) => (
          <SelectItem key={choice.value} value={choice.value}>
            {choice.group ? `${choice.group} · ${choice.name}` : choice.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function SessionHeader({
  view,
  onSetConfig,
  onReconnect,
}: {
  view: AgentSessionView;
  onSetConfig: (configId: string, value: string) => void;
  onReconnect: () => void;
}) {
  const model = findOption(view.configOptions, "model", ["model"]);
  const effort = findOption(view.configOptions, "thought_level", [
    "thought_level",
    "effort",
    "reasoning_effort",
  ]);
  // `reconnecting` is included on purpose: a stream that keeps failing to come back would
  // otherwise leave reselecting the session as the only way out of the panel. `recycled` is not
  // here — it recovers by itself on the next prompt, so offering a button implies a problem.
  const recoverable = view.phase === "disconnected" || view.phase === "reconnecting";
  const phaseLabel = PHASE_LABEL[view.phase];

  return (
    <div className="flex-shrink-0 border-b border-border bg-card px-3 py-1.5">
      <div className="flex items-center gap-1.5">
        <p className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {view.record?.title ?? "未命名会话"}
        </p>
        {phaseLabel && (
          <span
            data-testid="agent-phase"
            data-phase={view.phase}
            className={`flex-shrink-0 text-2xs ${PHASE_TONE[view.phase] ?? "text-muted-foreground"}`}
          >
            {view.phase === "reconnecting" || view.phase === "connecting" ? (
              <Spinner className="mr-0.5 inline size-2.5" />
            ) : null}
            {phaseLabel}
          </span>
        )}
        {recoverable && (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            onClick={onReconnect}
            data-testid="agent-reconnect"
            title="重新连接"
            aria-label="重新连接"
            className="flex-shrink-0 text-muted-foreground hover:text-primary"
          >
            <RefreshCw className="h-3 w-3" />
          </Button>
        )}
      </div>

      {(model ?? effort) && (
        <div className="mt-1 flex items-center gap-1.5">
          {model && model.type === "select" && (
            <ConfigSelect
              option={model}
              testId="agent-model-select"
              pending={view.configPending === model.id}
              onChange={(value) => {
                onSetConfig(model.id, value);
              }}
            />
          )}
          {effort && effort.type === "select" && (
            <ConfigSelect
              option={effort}
              testId="agent-effort-select"
              pending={view.configPending === effort.id}
              onChange={(value) => {
                onSetConfig(effort.id, value);
              }}
            />
          )}
          {view.configPending && <Spinner className="size-3 text-muted-foreground" />}
        </div>
      )}

      {view.configError && <p className="mt-1 text-2xs text-destructive">{view.configError}</p>}
    </div>
  );
}

export function AgentPanel({ open, onToggle, conversationKey, conversationName }: AgentPanelProps) {
  const { controller, snapshot } = useAgentController({ conversationKey, enabled: open });
  const [listOpen, setListOpen] = React.useState(true);

  const conversationLabel = useMemo(() => {
    if (!conversationKey) {
      return null;
    }
    return conversationName ? `${conversationName}（${conversationKey}）` : conversationKey;
  }, [conversationKey, conversationName]);

  if (!open) {
    return (
      <div
        data-agent-surface=""
        className="flex w-10 flex-shrink-0 flex-col items-center border-l border-border bg-secondary py-2 select-none"
      >
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          onClick={onToggle}
          data-testid="agent-panel-toggle"
          title="展开 Agent 面板"
          aria-label="展开 Agent 面板"
          className="text-muted-foreground hover:text-primary"
        >
          <PanelRightOpen className="h-4 w-4" />
        </Button>
        <Bot className="mt-2 h-4 w-4 text-muted-foreground" />
        <span
          className="mt-2 text-2xs tracking-widest text-muted-foreground"
          style={{ writingMode: "vertical-rl" }}
        >
          Agent
        </span>
      </div>
    );
  }

  const view = snapshot.view;
  const running = Boolean(view && (view.busy || view.sending));

  return (
    <aside
      data-testid="agent-panel"
      // Scopes the sidebar's own surface onto the shadcn tokens (see `[data-agent-surface]` in
      // globals.css), so the shared primitives sit on white paper in here.
      data-agent-surface=""
      // The width comes from the surrounding `ResizablePanel` (see `src/app/page.tsx`), so the
      // panel fills whatever the drag handle gave it. `min-w-0` is what keeps a long tool title
      // or a wide code block from pushing the panel past its track.
      //
      // Text is selectable: the transcript is something the reader copies out of (S-45). Only
      // the chrome — header, session list, fold triggers — opts back out of selection, so a
      // double-click on a button label does not paint half the sidebar blue.
      className="flex h-full w-full min-w-0 flex-col bg-background"
    >
      <header className="flex flex-shrink-0 items-center gap-1.5 border-b border-border bg-secondary px-3 py-2 select-none">
        <Bot className="h-4 w-4 flex-shrink-0 text-primary" />
        <span className="text-sm font-semibold text-foreground">Agent</span>
        <span className="truncate text-2xs text-muted-foreground">本机 ACP 会话</span>
        <div className="ml-auto flex flex-shrink-0 items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={controller.openComposer}
            data-testid="agent-new-session"
            title="新建会话"
            className="border-primary/40 bg-accent text-accent-foreground hover:bg-accent/70"
          >
            <Plus className="h-3 w-3" />
            新建会话
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            onClick={onToggle}
            data-testid="agent-panel-toggle"
            title="收起 Agent 面板"
            aria-label="收起 Agent 面板"
            className="text-muted-foreground hover:text-primary"
          >
            <PanelRightClose className="h-4 w-4" />
          </Button>
        </div>
      </header>

      <div className="flex-shrink-0 border-b border-border bg-card select-none">
        <button
          type="button"
          onClick={() => {
            setListOpen((previous) => !previous);
          }}
          aria-expanded={listOpen}
          className="flex w-full cursor-pointer items-center gap-1 px-3 py-1.5 text-2xs font-semibold tracking-wide text-muted-foreground uppercase hover:text-foreground"
        >
          {listOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          会话 ({snapshot.sessions.length})
        </button>
        {listOpen && (
          <AgentSessionList
            sessions={snapshot.sessions}
            agents={snapshot.agents}
            loading={snapshot.sessionsLoading}
            error={snapshot.sessionsError}
            selectedId={snapshot.selectedId}
            onSelect={controller.selectSession}
            onDelete={(sessionId) => {
              void controller.deleteSession(sessionId);
            }}
            onRetry={() => {
              void controller.refreshSessions();
            }}
          />
        )}
      </div>

      {snapshot.composing || !view ? (
        <NewAgentSession
          agents={snapshot.agents}
          agentsLoading={snapshot.agentsLoading}
          agentsError={snapshot.agentsError}
          draft={snapshot.draftSession}
          knownOptions={controller.optionsForAgent(snapshot.draftSession.agentId)}
          creating={snapshot.creating}
          createError={snapshot.createError}
          conversationLabel={conversationLabel}
          onDraftChange={controller.updateDraftSession}
          onCreate={() => {
            void controller.createSession();
          }}
          onCancel={snapshot.view ? controller.closeComposer : null}
          onRefreshAgents={() => {
            void controller.refreshAgents(true);
          }}
        />
      ) : (
        <>
          <SessionHeader
            view={view}
            onReconnect={controller.reconnect}
            onSetConfig={(configId, value) => {
              void controller.setConfig(configId, value);
            }}
          />

          {view.phase === "unavailable" ? (
            <div
              className="flex min-h-0 flex-1 overflow-y-auto px-3 py-4"
              data-testid="agent-unavailable"
            >
              <Empty className="border border-dashed border-border bg-card/60">
                <EmptyHeader>
                  <EmptyMedia variant="icon" className="bg-destructive/10 text-destructive">
                    <AlertTriangle />
                  </EmptyMedia>
                  <EmptyTitle className="text-sm text-foreground">会话无法加载</EmptyTitle>
                  <EmptyDescription className="text-xs leading-relaxed break-words text-destructive">
                    {view.error ?? "未知原因"}
                    {view.errorCode ? `（${view.errorCode}）` : ""}
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button size="sm" onClick={controller.openComposer} className="text-xs">
                    <Plus className="h-3 w-3" />
                    新建会话
                  </Button>
                </EmptyContent>
              </Empty>
            </div>
          ) : (
            <AgentTranscript
              // Remount per session so scroll position and pinning never carry over.
              key={view.sessionId}
              entries={view.entries}
              busy={view.busy}
              replaying={view.replaying}
              replayProgress={view.replayProgress}
              emptyHint="会话已就绪。描述任务后，Agent 会用 weibo-im CLI 读取私信数据。"
            />
          )}

          {view.phase === "disconnected" && view.error && (
            <p
              data-testid="agent-disconnected"
              className="flex-shrink-0 border-t border-border bg-destructive/10 px-3 py-1.5 text-2xs text-destructive"
            >
              {view.error}
            </p>
          )}

          <AgentComposer
            draft={view.draft}
            disabled={view.phase === "unavailable"}
            running={running}
            sendError={view.sendError}
            conversationLabel={conversationLabel}
            onDraftChange={controller.updateDraft}
            onSend={() => {
              void controller.send();
            }}
            onCancel={() => {
              void controller.cancel();
            }}
          />
        </>
      )}
    </aside>
  );
}

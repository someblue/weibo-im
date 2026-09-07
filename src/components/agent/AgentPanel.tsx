"use client";

import React, { useMemo } from "react";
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
import { AgentTranscript } from "@/components/agent/AgentTranscript";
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
import { Spinner } from "@/components/ui/spinner";
import type { AcpConfigOption } from "@/types/agent";
import type { ConversationKey } from "@/types/api";
import type { AgentSessionView, SessionPhase } from "@/client/agent/controller";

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

const PHASE_LABEL: Record<SessionPhase, string> = {
  connecting: "连接中",
  replaying: "回放中",
  live: "已连接",
  reconnecting: "重连中",
  recycled: "进程已回收",
  disconnected: "连接已断开",
  unavailable: "无法加载",
};

const PHASE_TONE: Record<SessionPhase, string> = {
  connecting: "text-stone-500",
  replaying: "text-orange-700",
  live: "text-emerald-700",
  reconnecting: "text-amber-700",
  recycled: "text-stone-500",
  disconnected: "text-rose-700",
  unavailable: "text-rose-700",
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
  return (
    <select
      data-testid={testId}
      disabled={pending}
      value={typeof option.currentValue === "string" ? option.currentValue : ""}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      title={option.name}
      className="max-w-[46%] flex-1 truncate rounded border border-[#E5DFD5] bg-white px-1.5 py-0.5 text-[10px] text-stone-700 outline-none focus:border-orange-400 disabled:opacity-50 cursor-pointer"
    >
      {(option.options ?? []).map((choice) => (
        <option key={choice.value} value={choice.value}>
          {choice.group ? `${choice.group} · ${choice.name}` : choice.name}
        </option>
      ))}
    </select>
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
  // otherwise leave reselecting the session as the only way out of the panel.
  const recoverable =
    view.phase === "disconnected" || view.phase === "recycled" || view.phase === "reconnecting";

  return (
    <div className="flex-shrink-0 border-b border-[#E5DFD5] bg-white px-3 py-1.5">
      <div className="flex items-center gap-1.5">
        <p className="min-w-0 flex-1 truncate text-[11px] font-medium text-stone-800">
          {view.record?.title ?? "未命名会话"}
        </p>
        <span
          data-testid="agent-phase"
          data-phase={view.phase}
          className={`flex-shrink-0 text-[10px] ${PHASE_TONE[view.phase]}`}
        >
          {view.phase === "reconnecting" || view.phase === "connecting" ? (
            <Spinner className="mr-0.5 inline size-2.5" />
          ) : null}
          {PHASE_LABEL[view.phase]}
        </span>
        {recoverable && (
          <button
            type="button"
            onClick={onReconnect}
            data-testid="agent-reconnect"
            title="重新连接"
            className="flex-shrink-0 rounded p-0.5 text-stone-500 hover:bg-[#F5F2EC] hover:text-orange-600 cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" />
          </button>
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
          {view.configPending && <Spinner className="size-3 text-stone-400" />}
        </div>
      )}

      {view.configError && (
        <p className="mt-1 text-[10px] text-rose-700">{view.configError}</p>
      )}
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
        className="flex w-10 flex-shrink-0 flex-col items-center border-l border-[#E5DFD5] bg-[#F5F2EC] py-2"
      >
        <button
          type="button"
          onClick={onToggle}
          data-testid="agent-panel-toggle"
          title="展开 Agent 面板"
          aria-label="展开 Agent 面板"
          className="rounded-md p-1.5 text-stone-500 transition-colors hover:bg-[#EFEAE1] hover:text-orange-600 cursor-pointer"
        >
          <PanelRightOpen className="h-4 w-4" />
        </button>
        <Bot className="mt-2 h-4 w-4 text-stone-400" />
        <span
          className="mt-2 text-[10px] tracking-widest text-stone-500"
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
      // Scopes the warm IM palette onto the shadcn tokens (see `[data-agent-surface]` in
      // globals.css), so the shared primitives stop painting themselves neutral in here.
      data-agent-surface=""
      // The width comes from the surrounding `ResizablePanel` (see `src/app/page.tsx`), so the
      // panel fills whatever the drag handle gave it. `min-w-0` is what keeps a long tool title
      // or a wide code block from pushing the panel past its track.
      className="flex h-full w-full min-w-0 flex-col bg-[#FAF8F5] select-none"
    >
      <header className="flex flex-shrink-0 items-center gap-1.5 border-b border-[#E5DFD5] bg-[#F5F2EC] px-3 py-2">
        <Bot className="h-4 w-4 flex-shrink-0 text-orange-600" />
        <span className="text-[12px] font-semibold text-stone-900">Agent</span>
        <span className="truncate text-[10px] text-stone-500">本机 ACP 会话</span>
        <div className="ml-auto flex flex-shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={controller.openComposer}
            data-testid="agent-new-session"
            title="新建会话"
            className="flex items-center gap-1 rounded-md border border-orange-300 bg-orange-50 px-1.5 py-0.5 text-[10px] font-medium text-orange-700 transition-colors hover:bg-orange-100 cursor-pointer"
          >
            <Plus className="h-3 w-3" />
            新建会话
          </button>
          <button
            type="button"
            onClick={onToggle}
            data-testid="agent-panel-toggle"
            title="收起 Agent 面板"
            aria-label="收起 Agent 面板"
            className="rounded-md p-1 text-stone-500 transition-colors hover:bg-[#EFEAE1] hover:text-orange-600 cursor-pointer"
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div className="flex-shrink-0 border-b border-[#E5DFD5] bg-white">
        <button
          type="button"
          onClick={() => {
            setListOpen((previous) => !previous);
          }}
          aria-expanded={listOpen}
          className="flex w-full items-center gap-1 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-stone-500 hover:text-stone-800 cursor-pointer"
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
            <div className="flex min-h-0 flex-1 overflow-y-auto px-3 py-4" data-testid="agent-unavailable">
              <Empty className="border border-dashed border-[#E5DFD5] bg-white/60">
                <EmptyHeader>
                  <EmptyMedia variant="icon" className="bg-rose-50 text-rose-600">
                    <AlertTriangle />
                  </EmptyMedia>
                  <EmptyTitle className="text-[12px] text-stone-800">会话无法加载</EmptyTitle>
                  <EmptyDescription className="text-[11px] leading-relaxed break-words text-rose-700">
                    {view.error ?? "未知原因"}
                    {view.errorCode ? `（${view.errorCode}）` : ""}
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button size="sm" onClick={controller.openComposer} className="text-[11px]">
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
              emptyHint={
                view.phase === "recycled"
                  ? "Agent 进程已在空闲后回收，发送新消息会重新拉起并回放历史。"
                  : "会话已就绪。描述任务后，Agent 会用 weibo-im CLI 读取私信数据。"
              }
            />
          )}

          {view.phase === "disconnected" && view.error && (
            <p
              data-testid="agent-disconnected"
              className="flex-shrink-0 border-t border-[#E5DFD5] bg-rose-50 px-3 py-1.5 text-[10px] text-rose-700"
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

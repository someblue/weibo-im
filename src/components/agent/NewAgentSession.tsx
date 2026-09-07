"use client";

import React, { useMemo } from "react";
import { AlertCircle, Bot, Check, Loader2, RefreshCw } from "lucide-react";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { AcpConfigChoice, AcpConfigOption, AgentDescriptor } from "@/types/agent";
import type { AgentDraftSession } from "@/client/agent/controller";

/** The value a `Select` carries for "let the agent decide"; `""` is not a legal item value. */
const AGENT_DEFAULT = "__default__";

function choiceLabel(choice: AcpConfigChoice): string {
  return choice.group ? `${choice.group} · ${choice.name}` : choice.name;
}

/**
 * A draft-time config choice. Unlike the session header's switcher this one has a real "unset"
 * state — the agent has not been asked yet, so its own default is a legitimate answer.
 */
function DraftSelect({
  label,
  testId,
  choices,
  value,
  onChange,
}: {
  label: string;
  testId: string;
  choices: AcpConfigChoice[];
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const items = useMemo(() => {
    const labels: Record<string, React.ReactNode> = { [AGENT_DEFAULT]: "使用 Agent 默认" };
    for (const choice of choices) {
      labels[choice.value] = choiceLabel(choice);
    }
    return labels;
  }, [choices]);

  return (
    <div className="space-y-1">
      <Label className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
        {label}
      </Label>
      <Select
        size="sm"
        items={items}
        value={value ?? AGENT_DEFAULT}
        onValueChange={(next) => {
          onChange(typeof next === "string" && next !== AGENT_DEFAULT ? next : null);
        }}
      >
        <SelectTrigger data-testid={testId} className="w-full bg-card" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={AGENT_DEFAULT}>使用 Agent 默认</SelectItem>
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value}>
              {choiceLabel(choice)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

interface NewAgentSessionProps {
  agents: AgentDescriptor[];
  agentsLoading: boolean;
  agentsError: string | null;
  draft: AgentDraftSession;
  /** Config options remembered from an earlier session of the selected agent, if any. */
  knownOptions: AcpConfigOption[] | null;
  creating: boolean;
  createError: string | null;
  conversationLabel: string | null;
  onDraftChange: (patch: Partial<AgentDraftSession>) => void;
  onCreate: () => void;
  /** Null when there is no session to go back to, which hides the cancel button. */
  onCancel: (() => void) | null;
  onRefreshAgents: () => void;
}

function selectChoices(options: AcpConfigOption[] | null, ids: string[], category: string) {
  const option =
    options?.find((entry) => entry.category === category) ??
    options?.find((entry) => ids.includes(entry.id)) ??
    null;
  if (!option || option.type !== "select") {
    return null;
  }
  return option.options ?? null;
}

export function NewAgentSession({
  agents,
  agentsLoading,
  agentsError,
  draft,
  knownOptions,
  creating,
  createError,
  conversationLabel,
  onDraftChange,
  onCreate,
  onCancel,
  onRefreshAgents,
}: NewAgentSessionProps) {
  const modelChoices = selectChoices(knownOptions, ["model"], "model");
  const effortChoices = selectChoices(
    knownOptions,
    ["thought_level", "effort", "reasoning_effort"],
    "thought_level"
  );
  const selected = agents.find((agent) => agent.id === draft.agentId) ?? null;
  const canCreate = Boolean(draft.agentId) && !creating && (selected?.available ?? false);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3" data-testid="agent-new-session-form">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-foreground">新建 Agent 会话</h3>
        <button
          type="button"
          onClick={onRefreshAgents}
          title="重新探测本机 Agent"
          className="flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-2xs text-secondary-foreground hover:bg-secondary cursor-pointer"
        >
          <RefreshCw className={`h-3 w-3 ${agentsLoading ? "animate-spin" : ""}`} />
          重新探测
        </button>
      </div>

      {agentsError && (
        <p className="flex items-center gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
          <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="break-words">{agentsError}</span>
        </p>
      )}

      <div className="space-y-1.5">
        <p className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">Agent</p>
        {agentsLoading && agents.length === 0 && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            正在探测本机 Agent…
          </p>
        )}
        {agents.map((agent) => {
          const active = agent.id === draft.agentId;
          return (
            <button
              key={agent.id}
              type="button"
              disabled={!agent.available}
              data-testid={`agent-choice-${agent.id}`}
              onClick={() => {
                onDraftChange({ agentId: agent.id });
              }}
              className={`w-full rounded-lg border px-2.5 py-2 text-left transition-colors ${
                active
                  ? "border-primary/50 bg-accent"
                  : "border-border bg-card hover:bg-secondary"
              } ${agent.available ? "cursor-pointer" : "cursor-not-allowed opacity-60"}`}
            >
              <span className="flex items-center gap-1.5">
                <Bot className={`h-3.5 w-3.5 ${active ? "text-primary" : "text-muted-foreground"}`} />
                <span className="text-sm font-medium text-foreground">{agent.name}</span>
                {agent.agentVersion && (
                  <span className="font-mono text-2xs text-muted-foreground">{agent.agentVersion}</span>
                )}
                {active && <Check className="ml-auto h-3.5 w-3.5 text-primary" />}
              </span>
              <span className="mt-0.5 block text-2xs leading-relaxed text-muted-foreground">
                {agent.available ? "可用 · 全权限模式" : (agent.reason ?? "不可用")}
              </span>
            </button>
          );
        })}
      </div>

      {modelChoices ? (
        <DraftSelect
          label="模型"
          testId="agent-draft-model"
          choices={modelChoices}
          value={draft.model ?? null}
          onChange={(value) => {
            onDraftChange({ model: value });
          }}
        />
      ) : (
        <p className="text-2xs leading-relaxed text-muted-foreground">
          模型与思考强度的可选值由 Agent 在会话建立后给出；创建完成即可在会话头部切换。
        </p>
      )}

      {effortChoices && (
        <DraftSelect
          label="思考强度"
          testId="agent-draft-effort"
          choices={effortChoices}
          value={draft.effort ?? null}
          onChange={(value) => {
            onDraftChange({ effort: value });
          }}
        />
      )}

      <p className="rounded-md border border-border bg-secondary px-2 py-1.5 text-2xs leading-relaxed text-secondary-foreground">
        {conversationLabel
          ? `会话上下文：${conversationLabel}，首轮提示会附带该会话标识。`
          : "当前没有选中的私信会话，Agent 不会收到会话上下文。"}
      </p>

      {createError && (
        <p
          data-testid="agent-create-error"
          className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-xs text-destructive"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
          <span className="break-words">{createError}</span>
        </p>
      )}

      <div className="flex items-center gap-2 pt-0.5">
        <button
          type="button"
          disabled={!canCreate}
          data-testid="agent-create-submit"
          onClick={onCreate}
          className="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-primary disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
        >
          {creating && <Loader2 className="h-3 w-3 animate-spin" />}
          {creating ? "正在拉起 Agent…" : "创建会话"}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-border bg-card px-3 py-1.5 text-xs text-secondary-foreground hover:bg-secondary cursor-pointer"
          >
            取消
          </button>
        )}
      </div>
    </div>
  );
}

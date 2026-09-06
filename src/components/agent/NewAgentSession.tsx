"use client";

import React from "react";
import { AlertCircle, Bot, Check, Loader2, RefreshCw } from "lucide-react";
import type { AcpConfigOption, AgentDescriptor } from "@/types/agent";
import type { AgentDraftSession } from "@/client/agent/controller";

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
        <h3 className="text-[12px] font-semibold text-stone-800">新建 Agent 会话</h3>
        <button
          type="button"
          onClick={onRefreshAgents}
          title="重新探测本机 Agent"
          className="flex items-center gap-1 rounded-md border border-[#E5DFD5] bg-white px-1.5 py-0.5 text-[10px] text-stone-600 hover:bg-[#F5F2EC] cursor-pointer"
        >
          <RefreshCw className={`h-3 w-3 ${agentsLoading ? "animate-spin" : ""}`} />
          重新探测
        </button>
      </div>

      {agentsError && (
        <p className="flex items-center gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5 text-[11px] text-rose-700">
          <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="break-words">{agentsError}</span>
        </p>
      )}

      <div className="space-y-1.5">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">Agent</p>
        {agentsLoading && agents.length === 0 && (
          <p className="flex items-center gap-1.5 text-[11px] text-stone-500">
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
                  ? "border-orange-400 bg-orange-50"
                  : "border-[#E5DFD5] bg-white hover:bg-[#F5F2EC]"
              } ${agent.available ? "cursor-pointer" : "cursor-not-allowed opacity-60"}`}
            >
              <span className="flex items-center gap-1.5">
                <Bot className={`h-3.5 w-3.5 ${active ? "text-orange-600" : "text-stone-400"}`} />
                <span className="text-[12px] font-medium text-stone-800">{agent.name}</span>
                {agent.agentVersion && (
                  <span className="font-mono text-[10px] text-stone-400">{agent.agentVersion}</span>
                )}
                {active && <Check className="ml-auto h-3.5 w-3.5 text-orange-600" />}
              </span>
              <span className="mt-0.5 block text-[10px] leading-relaxed text-stone-500">
                {agent.available ? "可用 · 全权限模式" : (agent.reason ?? "不可用")}
              </span>
            </button>
          );
        })}
      </div>

      {modelChoices ? (
        <label className="block space-y-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">模型</span>
          <select
            data-testid="agent-draft-model"
            value={draft.model ?? ""}
            onChange={(event) => {
              onDraftChange({ model: event.target.value || null });
            }}
            className="w-full rounded-md border border-[#E5DFD5] bg-white px-2 py-1 text-[11px] text-stone-800 outline-none focus:border-orange-400 cursor-pointer"
          >
            <option value="">使用 Agent 默认</option>
            {modelChoices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.group ? `${choice.group} · ${choice.name}` : choice.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="text-[10px] leading-relaxed text-stone-400">
          模型与思考强度的可选值由 Agent 在会话建立后给出；创建完成即可在会话头部切换。
        </p>
      )}

      {effortChoices && (
        <label className="block space-y-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">
            思考强度
          </span>
          <select
            data-testid="agent-draft-effort"
            value={draft.effort ?? ""}
            onChange={(event) => {
              onDraftChange({ effort: event.target.value || null });
            }}
            className="w-full rounded-md border border-[#E5DFD5] bg-white px-2 py-1 text-[11px] text-stone-800 outline-none focus:border-orange-400 cursor-pointer"
          >
            <option value="">使用 Agent 默认</option>
            {effortChoices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.name}
              </option>
            ))}
          </select>
        </label>
      )}

      <p className="rounded-md border border-[#E5DFD5] bg-[#F5F2EC] px-2 py-1.5 text-[10px] leading-relaxed text-stone-600">
        {conversationLabel
          ? `会话上下文：${conversationLabel}，首轮提示会附带该会话标识。`
          : "当前没有选中的私信会话，Agent 不会收到会话上下文。"}
      </p>

      {createError && (
        <p
          data-testid="agent-create-error"
          className="flex items-start gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5 text-[11px] text-rose-700"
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
          className="flex items-center gap-1.5 rounded-md bg-orange-500 px-3 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-orange-600 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
        >
          {creating && <Loader2 className="h-3 w-3 animate-spin" />}
          {creating ? "正在拉起 Agent…" : "创建会话"}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-[#E5DFD5] bg-white px-3 py-1.5 text-[11px] text-stone-600 hover:bg-[#F5F2EC] cursor-pointer"
          >
            取消
          </button>
        )}
      </div>
    </div>
  );
}

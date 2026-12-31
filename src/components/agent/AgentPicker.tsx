"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Popover } from "@base-ui/react/popover";
import { Asterisk, Bot, Check, ChevronUp, CodeXml, RefreshCw, Search, Waves, X } from "lucide-react";
import type { AcpConfigOption, AgentDescriptor } from "@/types/agent";
import { agentModelOptions, type AgentDraftSession, type AgentSessionView } from "@/client/agent/controller";
import { Spinner } from "@/components/ui/spinner";

export interface PickerProps {
  agents: AgentDescriptor[];
  view: AgentSessionView | null;
  draft: AgentDraftSession;
  draftOptions: AcpConfigOption[] | null;
  draftOptionsLoading: boolean;
  failure?: string;
  loading: boolean;
  locked: boolean;
  onRefresh(): void;
  onDraftChange(patch: Partial<AgentDraftSession>): void;
  onSetConfig(id: string, value: string | boolean): void;
}

function AgentIcon({ name }: { name: string }) {
  if (/claude/i.test(name)) return <Asterisk className="size-5 shrink-0 text-orange-600" aria-hidden />;
  if (/codex/i.test(name)) return <CodeXml className="size-4 shrink-0" aria-hidden />;
  if (/deepseek/i.test(name)) return <Waves className="size-4 shrink-0 text-blue-600" aria-hidden />;
  if (/copilot/i.test(name)) return <Bot className="size-4 shrink-0" aria-hidden />;
  if (/antigravity/i.test(name)) return <span aria-hidden className="font-bold text-blue-600">A</span>;
  return <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-md bg-secondary text-2xs font-semibold">
    {Array.from(name)[0]?.toUpperCase()}
  </span>;
}

function Effort({ option, value, select, draft }: {
  option: AcpConfigOption; value: string | null; select(value: string | null): void; draft: boolean;
}) {
  const ticks = useId();
  const choices = option.options ?? [];
  if (!choices.length) return null;
  const index = choices.findIndex(choice => choice.value === (value ?? option.currentValue));
  const current = choices[index];
  const ordered = choices.every(choice => /^(none|minimal|low|medium|high|xhigh|max|ultrahigh)$/i.test(choice.value));
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-3 py-2">
      <span className="min-w-0 truncate" title={current?.description ?? undefined}>
        思考程度　<strong>{current?.name ?? "请选择"}</strong>{draft && value === null && current && "（默认）"}
      </span>
      {choices.length > 1 && (ordered && current ? (
        <>
        <input list={ticks} type="range" aria-label="思考程度" aria-valuetext={current.name} min={0} max={choices.length - 1}
          step={1} value={index} onChange={event => select(choices[event.target.valueAsNumber].value)}
          className="h-6 min-w-20 flex-1 cursor-pointer accent-primary" />
        <datalist id={ticks}>{choices.map((choice, i) => <option key={choice.value} value={i} />)}</datalist>
        </>
      ) : (
        <select aria-label="思考程度" className="min-w-0 max-w-full rounded-md border border-border bg-background p-1"
          value={current?.value ?? ""} onChange={event => select(event.target.value)}>
          {!current && <option disabled value="">请选择</option>}
          {choices.map(choice => <option key={choice.value} value={choice.value}>{choice.name}</option>)}
        </select>
      ))}
      {draft && value !== null && <button type="button" className="text-accent-foreground hover:underline"
        onClick={() => select(null)}>恢复默认档</button>}
    </div>
  );
}

export function AgentPicker({ agents, view, draft, draftOptions, draftOptionsLoading, failure,
  loading, locked, onDraftChange, onSetConfig, onRefresh }: PickerProps) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { model, effort } = agentModelOptions(view ? view.configOptions : draftOptions);
  const agentId = view ? view.record?.agentId : draft.agentId;
  const active = agents.find(agent => agent.id === agentId);
  const name = active?.name ?? agentId ?? "Agent";
  const modelValue = view ? String(model?.currentValue ?? "") : draft.model;
  const effortValue = view ? String(effort?.currentValue ?? "") : draft.effort;
  const modelName = model?.options?.find(choice => choice.value === modelValue)?.name ?? modelValue;
  const effortName = effort?.options?.find(choice => choice.value === (effortValue ?? effort.currentValue))?.name;
  const filter = query.trim().toLowerCase();
  const choices = model?.options?.filter(choice => [choice.name, choice.value, choice.group]
    .some(text => text?.toLowerCase().includes(filter))) ?? [];
  const waiting = !view && (loading || draftOptionsLoading);
  const busy = waiting || !!view?.configPending;
  const label = !view && !agents.length && !agentId ? (loading ? "正在检查 Agent" : "未安装 ACP Agent")
    : !view && !active ? `${name}（不可用）` : modelName || `${name} · ${waiting ? "读取中…" : "跟随 Agent 默认"}`;
  const disabled = locked || !!view?.configPending;
  const move = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    const target = event.target as HTMLButtonElement;
    if (target !== document.activeElement || (event.target !== search.current && !buttons.includes(target))) return;
    if (event.key === "Enter" && event.target === search.current) {
      event.preventDefault();
      if (filter) buttons[0]?.click();
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const next = buttons.indexOf(target) + (event.key === "ArrowDown" ? 1 : -1);
    (next < 0 ? search.current : buttons[Math.min(next, buttons.length - 1)])?.focus();
  };
  const row = "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-secondary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-accent aria-pressed:text-accent-foreground";
  return (
    <Popover.Root onOpenChange={(open, details) => {
      if (open) return;
      if (details.reason === "escape-key" && query) {
        details.cancel();
        search.current?.focus();
      }
      setQuery("");
    }}>
      <Popover.Trigger data-testid="agent-select" disabled={locked || (!view && !agents.length && !agentId)}
        title={`${name} · ${label} ${effortName ?? ""}`} aria-label={`选择模型，${name}，${label} ${effortName ?? ""}`}
        className="ml-auto flex min-w-0 max-w-full items-center gap-1.5 rounded-lg bg-secondary px-2 py-1 text-xs hover:bg-muted data-popup-open:bg-accent data-popup-open:text-accent-foreground">
        {busy ? <Spinner className="size-4" /> : <AgentIcon name={name} />}
        <span className="truncate">{label}</span>
        {!waiting && effortName && <span className="max-w-24 truncate text-muted-foreground">{effortName}</span>}
        <ChevronUp className="size-3.5 shrink-0" aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={6} collisionPadding={8} className="z-50">
          <Popover.Popup initialFocus={search} onKeyDown={move} aria-label="选择模型和思考程度" data-agent-surface=""
            className="flex max-h-[var(--available-height)] w-[min(25rem,var(--available-width))] flex-col overflow-hidden rounded-xl border border-border bg-popover text-xs text-popover-foreground shadow-xl">
            <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
              <Search aria-hidden className="size-4 text-muted-foreground" />
              <input ref={search} aria-label="搜索当前 Agent 的模型" placeholder={`搜索 ${name} 的模型`}
                value={query} onChange={event => setQuery(event.target.value)}
                className="min-w-0 flex-1 bg-transparent outline-none" />
              {query && <button type="button" aria-label="清空搜索" onClick={() => { setQuery(""); search.current?.focus(); }}><X className="size-4" /></button>}
              <button type="button" aria-label={view ? "刷新会话选项" : "刷新模型"} onClick={onRefresh}
                disabled={disabled || busy} className="rounded p-1 hover:bg-secondary">
                {busy ? <Spinner className="size-4" /> : <RefreshCw className="size-4" />}
              </button>
            </div>
            <div className="flex h-56 min-h-0">
              <div className="flex shrink-0 flex-col gap-1 overflow-y-auto border-r border-border p-1.5">
                {view ? <span title={name} aria-label={`${name}，当前会话不可更换 Agent`} className="grid size-8 place-items-center"><AgentIcon name={name} /></span>
                  : agents.map(agent => <button type="button" key={agent.id} aria-pressed={agent.id === agentId}
                    title={agent.reason || agent.name} aria-label={agent.name} disabled={disabled || !agent.available}
                    data-testid={`agent-choice-${agent.id}`} className="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-muted aria-pressed:bg-secondary disabled:opacity-50"
                    onClick={() => { setQuery(""); onDraftChange({ agentId: agent.id }); search.current?.focus(); }}>
                    <AgentIcon name={agent.name} />
                  </button>)}
              </div>
              <div ref={list} className="min-w-0 flex-1 overflow-y-auto p-1.5">
                {failure && <p role="alert" className="p-2 text-destructive">{failure} <button type="button" onClick={onRefresh} className="underline">重试</button></p>}
                {waiting && <p role="status" className="p-2 text-muted-foreground">正在读取模型和思考程度…</p>}
                {!view && !filter && active && !active.unchecked && <button type="button" aria-pressed={!modelValue}
                  className={row} disabled={busy || locked} onClick={() => onDraftChange({ model: null, effort: null })}>
                  跟随 Agent 默认 {!modelValue && <Check className="ml-auto size-4" />}
                </button>}
                {choices.map(choice => (
                  <button type="button" className={row} key={choice.value} disabled={disabled || waiting}
                    aria-pressed={choice.value === modelValue} title={[choice.group, choice.name, choice.value, choice.description].filter(Boolean).join(" · ")}
                    onClick={() => {
                      if (view && model) onSetConfig(model.id, choice.value);
                      else onDraftChange({ model: choice.value });
                    }}>
                    <span className="truncate">{choice.group && <span className="text-muted-foreground">{choice.group} · </span>}{choice.name}</span>
                    {choice.value === modelValue && <Check className="ml-auto size-4 shrink-0" />}
                  </button>
                ))}
                {!choices.length && !busy && !failure && <p className="p-2 text-muted-foreground">
                  {filter ? "没有匹配的模型" : !active && !view ? "原 Agent 已不可用，请重新选择。" : "此 Agent 未提供可切换的模型"}
                </p>}
              </div>
            </div>
            {!waiting && !failure && effort && <fieldset className="min-w-0" disabled={disabled}>
              <Effort option={effort} value={effortValue}
                select={value => view ? value && onSetConfig(effort.id, value) : onDraftChange({ effort: value })} draft={!view} />
            </fieldset>}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

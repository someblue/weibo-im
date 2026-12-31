"use client";

import { useMemo } from "react";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { AgentPicker, type PickerProps } from "./AgentPicker";
import type { AcpConfigOption } from "@/types/agent";
import { agentModelOptions } from "@/client/agent/controller";


function ConfigSelect({
  option,
  pending,
  value,
  onChange,
  testId,
}: {
  option: AcpConfigOption;
  pending: boolean;
  value: string | null;
  onChange(value: string | null): void;
  testId?: string;
}) {
  const items = useMemo(() => {
    const labels = Object.fromEntries((option.options ?? []).map(({ value, group, name }) => [
      value,
      group ? `${group} · ${name}` : name,
    ]));
    if (value && !Object.hasOwn(labels, value)) labels[value] = `${value}（当前不可用）`;
    return labels;
  }, [option.options, value]);
  const hasCurrentChoice = option.options?.some((choice) => choice.value === value);

  return (
    <Select
      size="sm"
      items={items}
      value={value}
      disabled={pending}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next);
      }}
    >
      <SelectTrigger
        data-testid={testId}
        title={option.name}
        aria-label={option.name}
        className="w-auto max-w-full min-w-0 gap-1 border-transparent bg-secondary px-1.5 text-xs"
      >
        <SelectValue placeholder={option.name} className="max-w-36" />
      </SelectTrigger>
      <SelectContent>
        {value && !hasCurrentChoice && <SelectItem value={value} disabled>{items[value]}</SelectItem>}
        {option.options?.map((choice) => (
          <SelectItem key={choice.value} value={choice.value}>{items[choice.value]}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function AgentOptions(props: PickerProps) {
  const { view, draftOptions, locked, onSetConfig, agents } = props;
  const options = view ? view.configOptions : draftOptions;
  const { model, effort } = agentModelOptions(options);
  const other = view ? options?.filter((option) => option !== model && option !== effort) : [];
  const activeAgentId = view?.record?.agentId;
  const activeAgentName = agents.find((agent) => agent.id === activeAgentId)?.name ?? activeAgentId ?? "ACP";
  const selectValue = (option: AcpConfigOption) => typeof option.currentValue === "string" ? option.currentValue : null;
  const setChoice = (option: AcpConfigOption, value: string | null) => {
    if (value !== null) onSetConfig(option.id, value);
  };

  return (
    <>
      {view && other && other.length > 0 && (
        <Dialog>
          <DialogTrigger render={<Button type="button" size="xs" variant="ghost" />}>
            <Settings2 className="size-3.5" aria-hidden /> 会话设置
          </DialogTrigger>
          <DialogContent className="max-h-[85dvh] overflow-auto">
            <DialogHeader>
              <DialogTitle>会话设置</DialogTitle>
              <DialogDescription className="text-sm">调整当前会话的运行方式。选项由 {activeAgentName} 提供。</DialogDescription>
            </DialogHeader>
            {other.map((option) => (
              <div key={option.id} className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{option.category === "mode" ? "执行模式" : option.name}</p>
                  {option.description && <p className="text-xs text-muted-foreground">{option.description}</p>}
                </div>
                {option.type === "boolean" ? (
                  <Switch
                    aria-label={option.name}
                    checked={option.currentValue === true}
                    disabled={locked || Boolean(view.configPending)}
                    onCheckedChange={(value) => onSetConfig(option.id, value)}
                  />
                ) : (
                  <ConfigSelect
                    option={option}
                    pending={locked || Boolean(view.configPending)}
                    value={selectValue(option)}
                    onChange={(value) => setChoice(option, value)}
                  />
                )}
              </div>
            ))}
          </DialogContent>
        </Dialog>
      )}
      {view?.configPending && (
        <span role="status" className="flex items-center gap-1 px-1 text-xs text-muted-foreground">
          <Spinner className="size-3" /> 正在应用设置
        </span>
      )}
      <AgentPicker {...props} />
    </>
  );
}

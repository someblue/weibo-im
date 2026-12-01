"use client";

import { useEffect, useState } from "react";
import { ChevronDown, RefreshCw, Settings } from "lucide-react";
import {
  getDesktopAgentSettings, installRegistryAgent, listRegistryAgents, removeDesktopAgent,
  saveCodexPath, saveCustomAgent, type DesktopAgentSettings, type RegistryAgent,
} from "@/client/desktop/agent-settings";
import { isDesktopApp } from "@/client/desktop/login";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { AgentDescriptor } from "@/types/agent";

function errorMessage(error: unknown) {
  if (typeof error === "string") return error;
  return error instanceof Error ? error.message : "操作失败，请重试。";
}

interface AgentSettingsDialogProps {
  agents: AgentDescriptor[];
  onChanged: () => void;
}

export function AgentSettingsDialog({ agents, onChanged }: AgentSettingsDialogProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button type="button" variant="ghost" size="icon-xs" />}
        aria-label="Agent 设置" title="Agent 设置" data-testid="agent-settings">
        <Settings className="size-3.5" />
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Agent 设置</DialogTitle>
          <DialogDescription className="text-sm">管理 Weibo IM 可通过 ACP 连接的 Agent。</DialogDescription>
        </DialogHeader>
        {open && <SettingsBody agents={agents} onChanged={onChanged} />}
      </DialogContent>
    </Dialog>
  );
}

function SettingsBody({ agents, onChanged }: AgentSettingsDialogProps) {
  const desktop = isDesktopApp();
  const [settings, setSettings] = useState<DesktopAgentSettings>({ agents: [], codexPath: null });
  const [catalog, setCatalog] = useState<RegistryAgent[] | null>(null);
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [codexPath, setCodexPath] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const codex = agents.find((agent) => agent.id === "codex");

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void getDesktopAgentSettings().then((result) => {
      if (!active) return;
      setSettings(result);
      setCodexPath(result.codexPath ?? "");
    }).catch((failure: unknown) => {
      if (active) setError(errorMessage(failure));
    });
    return () => { active = false; };
  }, [desktop]);

  const run = async (key: string, operation: () => Promise<void>, status = "") => {
    setPending(key);
    setStatus("");
    setError("");
    try {
      await operation();
      setStatus(status);
    } catch (failure: unknown) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  };

  const save = async (action: () => Promise<void>) => {
    await action();
    onChanged();
    const next = await getDesktopAgentSettings();
    setSettings(next);
  };

  const refreshCatalog = () => run("catalog", async () => {
    setCatalog(await listRegistryAgents());
  });

  if (!desktop) {
    return <p className="text-sm text-muted-foreground">请在 Weibo IM 桌面 App 中添加 Agent 或更改运行路径。</p>;
  }

  const shownCatalog = catalog?.filter((agent) => {
    const lower = query.trim().toLocaleLowerCase();
    return !lower || `${agent.name} ${agent.id} ${agent.description}`.toLocaleLowerCase().includes(lower);
  });

  return (
    <div className="space-y-3">
      {error && <p role="alert" className="break-words rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      {status && <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm text-foreground">{status}</p>}
      <section className="space-y-2 rounded-lg border border-border p-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium">已接入的 Agent</h3>
          <Button type="button" size="xs" variant="ghost" disabled={pending !== null}
            onClick={onChanged} data-testid="agent-settings-refresh">
            <RefreshCw className="size-3" /> 重新检查
          </Button>
        </div>
        {agents.length === 0 && <p className="text-xs text-muted-foreground">正在读取 Agent 状态。</p>}
        {agents.map((agent) => (
          <div key={agent.id} className="flex min-w-0 items-center justify-between gap-2 text-sm">
            <div className="min-w-0">
              <p className="truncate">{agent.name}</p>
              <p className="break-words text-xs text-muted-foreground">
                {agent.available ? (agent.runtimeVersion ?? agent.agentVersion ?? "可用") : (agent.reason ?? "不可用")}
              </p>
            </div>
            {settings.agents.some((item) => item.id === agent.id) && (
              <Button type="button" size="xs" variant="ghost" disabled={pending !== null}
                onClick={() => void run(agent.id, () => save(() => removeDesktopAgent(agent.id)), "已移除 Agent。")}>
                移除
              </Button>
            )}
          </div>
        ))}
      </section>

      <details className="group rounded-lg border border-border">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium [&::-webkit-details-marker]:hidden"
          data-testid="agent-settings-registry">
          从 ACP Registry 添加 <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
        </summary>
        <div className="space-y-2 px-3 pb-3">
          <div className="flex gap-2">
            <Input aria-label="搜索 ACP Registry" placeholder="搜索 Agent" value={query}
              onChange={(event) => setQuery(event.target.value)} />
            <Button type="button" size="default" variant="outline" disabled={pending !== null}
              onClick={() => void refreshCatalog()} data-testid="agent-registry-load">
              {pending === "catalog" && <Spinner className="size-3.5" />}
              {catalog ? "刷新目录" : "加载目录"}
            </Button>
          </div>
          {shownCatalog && (
            <ul className="max-h-52 divide-y divide-border overflow-y-auto">
              {shownCatalog.length === 0 && <li className="py-2 text-sm text-muted-foreground">没有匹配的 Agent。</li>}
              {shownCatalog.map((agent) => {
                const existing = settings.agents.find((item) => item.id === `registry-${agent.id}`);
                const installed = existing?.version === agent.version;
                return (
                  <li key={agent.id} className="flex min-w-0 items-start justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{agent.name} <span className="text-xs text-muted-foreground">{agent.version}</span></p>
                      {agent.description && <p className="break-words text-xs text-muted-foreground">{agent.description}</p>}
                      {agent.installHint && <p className="mt-0.5 text-xs text-muted-foreground">{agent.installHint}</p>}
                    </div>
                    <Button type="button" size="xs" variant="outline"
                      disabled={!agent.installable || installed || pending !== null}
                      onClick={() => void run(agent.id, () => save(() => installRegistryAgent(agent.id, agent.version)), `已添加 ${agent.name}。`)}>
                      {pending === agent.id && <Spinner className="size-3" />}
                      {installed ? "已添加" : existing ? "更新" : "添加"}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </details>

      <details className="group rounded-lg border border-border">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium [&::-webkit-details-marker]:hidden"
          data-testid="agent-settings-custom">
          添加自定义 ACP Agent <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
        </summary>
        <form className="space-y-2 px-3 pb-3" onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim() || !command.trim() || pending !== null) return;
          void run("custom", async () => {
            await save(() => saveCustomAgent({
              name: name.trim(),
              command: command.trim(),
              args: args.split(/\r?\n/).filter((line) => line.trim().length > 0),
            }));
            setName("");
            setCommand("");
            setArgs("");
          }, "已添加自定义 Agent。");
        }}>
          <label className="block space-y-1 text-xs font-medium">
            <span>名称</span>
            <Input value={name} onChange={(event) => setName(event.target.value)} required
              data-testid="agent-custom-name" />
          </label>
          <label className="block space-y-1 text-xs font-medium">
            <span>启动命令</span>
            <Input placeholder="例如 /opt/homebrew/bin/opencode" value={command}
              onChange={(event) => setCommand(event.target.value)} required data-testid="agent-custom-command" />
          </label>
          <label className="block space-y-1 text-xs font-medium">
            <span>参数，每行一项</span>
            <Textarea rows={2} placeholder="acp" value={args} onChange={(event) => setArgs(event.target.value)}
              data-testid="agent-custom-args" />
          </label>
          <Button type="submit" size="sm" disabled={!name.trim() || !command.trim() || pending !== null}
            data-testid="agent-custom-save">
            {pending === "custom" && <Spinner className="size-3" />} 添加并连接
          </Button>
        </form>
      </details>

      <details className="group rounded-lg border border-border">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium [&::-webkit-details-marker]:hidden"
          data-testid="agent-settings-codex">
          Codex 运行路径 <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
        </summary>
        <form className="space-y-2 px-3 pb-3" onSubmit={(event) => {
          event.preventDefault();
          if (pending !== null) return;
          void run("codex", () => save(() => saveCodexPath(codexPath.trim() || null)), "已保存，新会话将使用此配置。");
        }}>
          {codex?.runtimeVersion && <p className="text-xs text-muted-foreground">检测到的 Codex 版本：{codex.runtimeVersion}</p>}
          <label className="block space-y-1 text-xs font-medium">
            <span>本机 Codex 可执行文件</span>
            <Input value={codexPath} placeholder="留空自动选择本机新版 Codex"
              onChange={(event) => setCodexPath(event.target.value)} data-testid="agent-codex-path" />
          </label>
          <p className="text-xs text-muted-foreground">未找到合适的本机版本时，会使用随包 Codex。</p>
          <Button type="submit" size="sm" disabled={pending !== null || codexPath.trim() === (settings.codexPath ?? "")}
            data-testid="agent-codex-save">
            {pending === "codex" && <Spinner className="size-3" />} 保存
          </Button>
        </form>
      </details>
    </div>
  );
}

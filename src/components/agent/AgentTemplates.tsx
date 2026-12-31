"use client";

import { useRef, useState } from "react";
import { Plus, RotateCcw, Trash2 } from "lucide-react";
import {
  type AgentTemplate, checkTemplate, defaultTemplates, planRestore, promptLimit, readTemplates,
  templateLimit, titleLimit, writeTemplates,
} from "@/client/agent/templates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Action = { kind: "add" | "restore" | "reset" }
  | { kind: "delete" | "replace"; item: AgentTemplate };

interface Props {
  accountId: string;
  draft: string;
  creating: boolean;
  onPrompt(prompt: string): void;
}

export function AgentTemplates({ accountId, draft, creating, onPrompt }: Props) {
  const [state, setState] = useState(() => readTemplates(accountId));
  const [notice, setNotice] = useState("");
  const [managing, setManaging] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const add = useRef<HTMLButtonElement>(null);
  const manage = useRef<HTMLButtonElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const items = state.status === "ready" ? state.items : [];
  const full = items.length >= templateLimit;
  const restore = planRestore(items);

  function save(next: AgentTemplate[], focusId?: string) {
    const result = writeTemplates(accountId, state, next);
    if (result.status === "failed") return "模板未保存，请重试。";
    if (result.status === "changed") {
      const latest = readTemplates(accountId);
      if (latest.status === "unavailable") return "模板读取失败，请重试。";
      setState(latest);
      setManaging(false);
      if (action?.kind === "add" && latest.status === "damaged") {
        return "模板记录已损坏，请先保留填写的内容，再取消并处理损坏记录。";
      }
      if (action?.kind === "add") {
        return latest.status === "ready" && latest.items.length >= templateLimit
          ? "模板已满，请先保留填写的内容，再取消并删除一个模板。"
          : "模板已变化，已刷新列表，请核对后重新保存。";
      }
      setAction(null);
      setNotice("模板已变化，本次操作未生效，请重新选择。");
      return;
    }
    setNotice("");
    setState(result);
    setAction(null);
    if (!next.length) setManaging(false);
    requestAnimationFrame(() => {
      // A user may already be typing in the composer before the dialog's next paint.
      if (document.activeElement !== document.body && document.activeElement !== add.current &&
        document.activeElement !== manage.current) return;
      const button = focusId ? buttons.current.get(focusId) : null;
      (button ?? manage.current ?? add.current)?.focus();
    });
  }

  function applyPrompt(item: AgentTemplate) {
    if (draft.trim() && draft !== item.prompt) setAction({ kind: "replace", item });
    else onPrompt(item.prompt);
  }

  function complete(action: Action, added?: AgentTemplate) {
    switch (action.kind) {
      case "add":
        if (added) return save([...items, added], added.id);
        break;
      case "replace":
        setAction(null);
        onPrompt(action.item.prompt);
        break;
      case "delete": {
        const next = items.filter(item => item.id !== action.item.id);
        return save(next, (next[items.indexOf(action.item)] ?? next.at(-1))?.id);
      }
      case "restore":
        return save([...items, ...restore.missing]);
      case "reset":
        return save(defaultTemplates);
    }
  }

  return (
    <section aria-label="常用提问" className="space-y-2 text-sm" onKeyDown={event => {
      if (!action && managing && event.key === "Escape") {
        setManaging(false);
        manage.current?.focus();
      }
    }}>
      <div className="flex flex-wrap items-center gap-1">
        <h3 className="mr-auto text-xs text-muted-foreground">常用提问</h3>
        {state.status !== "ready" ? (
          <Button size="xs" variant="outline" disabled={creating} onClick={() => setState(readTemplates(accountId))}>重试</Button>
        ) : (
          <>
            {!managing && <Button ref={add} size="xs" variant="ghost" className="text-primary"
              disabled={creating || full} onClick={() => setAction({ kind: "add" })}><Plus />添加模板</Button>}
            {!!items.length && <Button ref={manage} size="xs" variant="ghost" disabled={creating}
              onClick={() => setManaging(!managing)}>{managing ? "完成" : "管理"}</Button>}
          </>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      {state.status !== "ready" ? (
        <div className="space-y-2">
          <p role="alert">模板读取失败，仍可直接提问。</p>
          {state.status === "damaged" && <Button size="sm" variant="outline" disabled={creating}
            onClick={() => setAction({ kind: "reset" })}>清除损坏记录并恢复默认</Button>}
        </div>
      ) : (
        <>
          {full && <p role="status" className="text-xs text-muted-foreground">已满 {templateLimit} 条，请先删除一个模板。</p>}
          {!items.length && <p className="text-muted-foreground">还没有模板，可以添加常用提问。</p>}
          <div className={managing ? "divide-y divide-border rounded-xl border border-border bg-card" : "flex flex-wrap gap-1.5"}>
            {items.map(item => {
              const ref = (node: HTMLButtonElement | null) => {
                if (node) buttons.current.set(item.id, node);
                else buttons.current.delete(item.id);
              };
              return managing ? (
                <div key={item.id} className="flex items-center justify-between gap-1 p-1.5 pl-3">
                  <span className="min-w-0 wrap-anywhere">{item.title}</span>
                  <Button ref={ref} size="xs" variant="ghost" className="text-destructive" disabled={creating}
                    aria-label={`删除「${item.title}」`} onClick={() => setAction({ kind: "delete", item })}>
                    <Trash2 />删除
                  </Button>
                </div>
              ) : (
                <Button key={item.id} ref={ref} size="xs" variant="outline" disabled={creating}
                  className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
                  onClick={() => applyPrompt(item)}>{item.title}</Button>
              );
            })}
          </div>
          {(managing || !items.length) && !!restore.missing.length && (
            <Button size="xs" variant="ghost" className="text-primary" disabled={creating}
              onClick={() => setAction({ kind: "restore" })}><RotateCcw />恢复默认模板</Button>
          )}
        </>
      )}
      {action && <TemplateDialog action={action} items={items} restore={restore}
        disabled={creating || (action.kind === "add" && state.status !== "ready")}
        close={() => setAction(null)} complete={complete} />}
    </section>
  );
}

function TemplateDialog({ action, items, restore, disabled, close, complete }: {
  action: Action;
  items: AgentTemplate[];
  restore: ReturnType<typeof planRestore>;
  disabled: boolean;
  close(): void;
  complete(action: Action, added?: AgentTemplate): string | undefined;
}) {
  const titleInput = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [titleTouched, setTitleTouched] = useState(false);
  const [promptTouched, setPromptTouched] = useState(false);
  const [error, setError] = useState("");
  const { name, text, valid } = checkTemplate(items, title, prompt);
  const nameError = (titleTouched || title) && name.error;
  const textError = (promptTouched || prompt) && text.error;
  const adding = action.kind === "add";
  const destructive = action.kind === "delete" || action.kind === "reset";
  const confirm = { add: "保存", replace: "替换", delete: "删除", restore: "恢复", reset: "清除并恢复" }[action.kind];

  return (
    <Dialog open disablePointerDismissal onOpenChange={open => { if (!open) close(); }}>
      <DialogContent data-agent-surface="" className="max-h-[calc(100dvh-2rem)] sm:max-w-md"
        initialFocus={adding ? titleInput : cancel}
        onKeyDownCapture={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.stopPropagation();
        }}>
        <DialogTitle className="pr-6 wrap-anywhere">
          {action.kind === "replace" ? `用『${action.item.title}』替换当前提问？`
            : action.kind === "delete" ? `删除模板『${action.item.title}』？`
            : action.kind === "restore" ? "恢复默认模板"
            : action.kind === "reset" ? "清除损坏记录并恢复默认？" : "添加模板"}
        </DialogTitle>
        <div className="min-h-0 space-y-3 overflow-y-auto p-1 text-sm wrap-anywhere">
          {adding && <>
            <label className="block space-y-1">
              <span className="flex justify-between">标题<span aria-hidden>{name.count} / {titleLimit}</span></span>
              <Input ref={titleInput} required value={title} aria-label="标题" aria-invalid={!!nameError}
                aria-describedby={nameError ? "template-title-error" : undefined}
                onBlur={() => setTitleTouched(true)} onChange={event => setTitle(event.target.value)} />
              {nameError && <span id="template-title-error" className="text-xs text-destructive" role="alert">{nameError}</span>}
            </label>
            <label className="block space-y-1">
              <span className="flex justify-between">提问内容<span aria-hidden>{text.count} / {promptLimit}</span></span>
              <Textarea className="min-h-26 max-h-44 resize-none" required value={prompt} aria-label="提问内容"
                aria-invalid={!!textError} aria-describedby={textError ? "template-text-error" : undefined}
                onBlur={() => setPromptTouched(true)} onChange={event => setPrompt(event.target.value)} />
              {textError && <span id="template-text-error" className="text-xs text-destructive" role="alert">{textError}</span>}
            </label>
          </>}
          {action.kind === "delete" && <>
            <p>只删除这个模板，已填入的提问和聊天记录都会保留。</p>
            {!defaultTemplates.some(item => item.id === action.item.id) && <p>恢复默认模板无法找回这条自定义模板。</p>}
            <p className="whitespace-pre-wrap text-muted-foreground">{action.item.prompt}</p>
          </>}
          {action.kind === "replace" && <p className="whitespace-pre-wrap">{action.item.prompt}</p>}
          {action.kind === "restore" && <>
            <p>保留现有模板，补回以下提问</p>
            <ul className="list-inside list-disc">{restore.missing.map(item => <li key={item.id}>{item.title}</li>)}</ul>
            {restore.conflicts.map(message => <p key={message} role="alert" className="text-destructive">{message}</p>)}
          </>}
          {action.kind === "reset" && <p>这会清除本账号在这台设备上的损坏记录，自定义模板可能丢失。聊天记录会保留。</p>}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <DialogClose render={<Button ref={cancel} variant="outline" />}>取消</DialogClose>
          <Button variant={destructive ? "destructive" : "default"}
            disabled={disabled || (adding && !valid) || (action.kind === "restore" && !!restore.conflicts.length)}
            onClick={() => {
              const added = adding ? { id: crypto.randomUUID(), title: name.value, prompt: text.value } : undefined;
              setError(complete(action, added) ?? "");
            }}>{confirm}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

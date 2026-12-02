"use client";

import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { WeiboAvatar } from "./WeiboAvatar";
import { defaultGroupRules, type GroupMember, type GroupMode, type GroupRules } from "@/domain/im/group-notifications";
import { savedRules, storeRules } from "@/client/im/group-notifications";

type GroupData = { accountId: string; id: string; members: GroupMember[]; setting: string; truncated: boolean };
type Props = { accountId: string; id: string; name: string; muted: boolean; onSaved: (key: string, muted: boolean) => void };

const modes: [GroupMode, string][] = [["all", "接收全部消息"], ["custom", "自定义接收类型"], ["mute", "消息免打扰"]];
const MEMBER_PAGE_SIZE = 50;

async function requestGroup(accountId: string, id: string, signal?: AbortSignal, setting?: string): Promise<GroupData> {
  const path = "/api/weibo/group-notifications";
  const response = setting === undefined
    ? await fetch(path + "?" + new URLSearchParams({ accountId, id }), { signal })
    : await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId, id, setting }) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "微博暂时无法读取群设置");
  if (data.accountId !== accountId || data.id !== id) throw new Error("会话已切换，请重新打开");
  return data;
}

export function GroupNotificationSettings(props: Props) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  return <Dialog open={open} onOpenChange={value => { if (!saving) setOpen(value); }}>
    <DialogTrigger render={<Button size="sm" variant="outline" />}><Bell />群通知</DialogTrigger>
    {open && <GroupEditor {...props} saving={saving} setSaving={setSaving} close={() => setOpen(false)} />}
  </Dialog>;
}

function GroupEditor({ accountId, id, name, muted, onSaved, saving, setSaving, close }: Props & {
  saving: boolean; setSaving: (value: boolean) => void; close: () => void;
}) {
  const key = "group:" + id;
  const [rules, setRules] = useState<GroupRules>(() => savedRules(accountId, key) ?? defaultGroupRules(muted));
  const [group, setGroup] = useState<GroupData | null>(null);
  const [search, setSearch] = useState("");
  const [memberLimit, setMemberLimit] = useState(MEMBER_PAGE_SIZE);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [needsChoice, setNeedsChoice] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    requestGroup(accountId, id, request.signal).then(data => {
      if (request.signal.aborted) return;
      setGroup(data);
      setNeedsChoice(!["0", "1"].includes(data.setting) && savedRules(accountId, key)?.mode !== "custom");
      setRules(current => current.mode === "custom" ? current : { ...current,
        mode: data.setting === "0" ? "all" : data.setting === "1" ? "mute" : current.mode });
    }).catch(err => { if (!request.signal.aborted) setError(err.message); });
    return () => request.abort();
  }, [accountId, id, key, attempt]);

  const update = (patch: Partial<GroupRules>) => setRules(current => ({ ...current, ...patch }));
  async function save() {
    if (!group || saving || needsChoice) return;
    setError("");
    setSaving(true);
    try {
      if (rules.mode !== "custom") {
        const setting = rules.mode === "all" ? "0" : "1";
        if (group.setting !== setting) await requestGroup(accountId, id, undefined, setting);
      }
      storeRules(accountId, key, { ...rules, keyword: rules.keyword.trim() });
      onSaved(key, rules.mode !== "all");
      close();
    } catch (err) { setError(err instanceof Error ? err.message : "保存失败，请重试"); }
    finally { setSaving(false); }
  }
  const members = new Map(rules.members.map(m => [m.id, m]));
  group?.members.forEach(m => members.set(m.id, m));
  const visible = [...members.values()].filter(m => m.name.toLowerCase().includes(search.trim().toLowerCase()));
  return <DialogContent className="max-h-[88vh] overflow-y-auto" showCloseButton={!saving}>
    <div><DialogTitle>群通知</DialogTitle><DialogDescription>{name}</DialogDescription></div>
    <fieldset disabled={!group || saving} className="grid gap-2">
      <legend className="sr-only">群消息提醒</legend>
      {modes.map(([mode, label]) => <label key={mode} className="flex items-center gap-2 rounded-md border px-3 py-2">
        <input type="radio" name="group-notification-mode" checked={!needsChoice && rules.mode === mode} onChange={() => { setNeedsChoice(false); update({ mode }); }} />{label}
      </label>)}
    </fieldset>
    {needsChoice && <p className="text-sm">微博返回了其他接收设置。请选择要使用的模式。</p>}
    {!needsChoice && rules.mode === "custom" && <fieldset disabled={!group || saving} className="grid gap-3">
      <label className="flex items-center gap-2"><input type="checkbox" checked={rules.special}
        onChange={e => update({ special: e.target.checked })} />接收特别提醒</label>
      {rules.special && <div className="grid gap-2 border-l-2 pl-3">
        <div className="text-sm font-medium">特别关注成员 · 已选 {rules.members.length}/10</div>
        <input className="rounded-md border px-2 py-1.5 text-sm" aria-label="搜索群成员" placeholder="搜索群成员"
          value={search} onChange={e => { setSearch(e.target.value); setMemberLimit(MEMBER_PAGE_SIZE); }} />
        <div className="max-h-36 overflow-y-auto">
          {visible.slice(0, memberLimit).map(m => {
            const checked = rules.members.some(selected => selected.id === m.id);
            return <label key={m.id} className="flex items-center gap-2 rounded px-1 py-1 hover:bg-muted">
              <input type="checkbox" checked={checked} disabled={!checked && rules.members.length >= 10}
                onChange={() => update({ members: checked ? rules.members.filter(s => s.id !== m.id) : [...rules.members, m] })} />
              <WeiboAvatar src={m.avatar} name={m.name} size="xs" /><span>{m.name}</span>
            </label>;
          })}
          {visible.length > memberLimit && <Button type="button" variant="link" size="sm"
            onClick={() => setMemberLimit(limit => limit + MEMBER_PAGE_SIZE)}>显示更多成员</Button>}
          {group && !visible.length && <p className="text-sm text-muted-foreground">没有匹配的群成员</p>}
        </div>
        {group?.truncated && <p className="text-xs text-muted-foreground">微博仅返回了部分群成员</p>}
        <label className="grid gap-1 text-sm">提醒关键词<input className="rounded-md border px-2 py-1.5"
          placeholder="可选，输入一个关键词" value={rules.keyword} onChange={e => update({ keyword: e.target.value })} /></label>
      </div>}
      <label className="flex items-center gap-2"><input type="checkbox" checked={rules.redPackets}
        onChange={e => update({ redPackets: e.target.checked })} />接收红包通知</label>
    </fieldset>}
    <p className="text-xs text-muted-foreground">{rules.mode === "custom" ? "自定义规则仅在本机生效。成员和关键词可随时修改。" : "此模式保存到微博，也会影响手机的群消息提醒。"}</p>
    {!group && !error && <p role="status">正在读取群设置…</p>}
    {error && <div role="alert" className="text-sm text-destructive">{error}
      {!group && <Button variant="link" onClick={() => { setError(""); setAttempt(a => a + 1); }}>重试</Button>}</div>}
    <DialogFooter><Button variant="outline" disabled={saving} onClick={close}>取消</Button>
      <Button disabled={!group || saving || needsChoice} onClick={save}>{saving ? "保存中…" : "保存"}</Button></DialogFooter>
  </DialogContent>;
}

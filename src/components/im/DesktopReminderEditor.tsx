"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { emptyDesktopReminder } from "@/domain/im/group-notifications";
import type { DesktopGroupReminder, ReminderMember } from "@/types/im";
import { WeiboAvatar } from "./WeiboAvatar";

type Props = {
  accountId: string; id: string; name: string; reminder?: DesktopGroupReminder;
  onSaveDesktop: (accountId: string, id: string, rule: DesktopGroupReminder) => void;
  close: () => void; openAccountSettings: () => void;
};
type Member = ReminderMember & { avatar?: string };

function MemberPicker({ accountId, id, selected, change }: {
  accountId: string; id: string; selected: ReminderMember[]; change: (members: ReminderMember[]) => void;
}) {
  const [roster, setRoster] = useState<Member[]>([]);
  const [status, setStatus] = useState("正在读取群成员…");
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(40);
  useEffect(() => {
    const request = new AbortController();
    async function load() {
      setFailed(false);
      setStatus("正在读取群成员…");
      try {
        const response = await fetch("/api/weibo/group-members?" + new URLSearchParams({ accountId, id }), { signal: request.signal });
        const data = await response.json();
        if (!response.ok || data.accountId !== accountId || data.id !== id || !Array.isArray(data.members)) throw new Error();
        if (request.signal.aborted) return;
        setRoster(data.members);
        setStatus(data.truncated ? "微博仅返回了部分群成员。" : "");
      } catch {
        if (request.signal.aborted) return;
        setStatus("暂时无法读取群成员。仍可编辑已选成员和关键词。");
        setFailed(true);
      }
    }
    void load();
    return () => request.abort();
  }, [accountId, id, retry]);

  const query = search.trim().toLowerCase();
  const visible = roster.filter(m => m.name.toLowerCase().includes(query));
  const remove = (id: string) => change(selected.filter(m => m.id !== id));
  return <div className="grid gap-2">
    <span className="text-sm font-medium">特别关注成员 · 已选 {selected.length}</span>
    {selected.length > 0 && <div className="flex flex-wrap gap-1">{selected.map(m =>
      <Button key={m.id} size="xs" variant="secondary" aria-label={"移除成员 " + m.name}
        onClick={() => remove(m.id)}>{m.name} ×</Button>)}</div>}
    <input aria-label="搜索群成员" placeholder="搜索群成员昵称" className="rounded-md border px-2 py-1.5 text-sm"
      value={search} onChange={e => { setSearch(e.target.value); setLimit(40); }} />
    <div className="max-h-32 overflow-y-auto">
      {visible.slice(0, limit).map(m => {
        const checked = selected.some(s => s.id === m.id);
        return <label key={m.id} className="flex items-center gap-2 rounded px-1 py-1 hover:bg-muted">
          <input type="checkbox" checked={checked} onChange={() => checked ? remove(m.id) : change([...selected, { id: m.id, name: m.name }])} />
          <WeiboAvatar src={m.avatar || ""} name={m.name} size="xs" />{m.name}
        </label>;
      })}
      {visible.length > limit && <Button size="sm" variant="link" onClick={() => setLimit(limit + 40)}>显示更多成员</Button>}
    </div>
    {(status || !visible.length) && <p role="status" className="text-xs text-muted-foreground">{status || "没有匹配的群成员"}
      {failed && <Button size="xs" variant="link" onClick={() => setRetry(retry + 1)}>重试</Button>}</p>}
  </div>;
}

export function DesktopReminderEditor({ accountId, id, name, reminder, onSaveDesktop, close, openAccountSettings }: Props) {
  const [rule, setRule] = useState(() => reminder ?? emptyDesktopReminder());
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const change = (patch: Partial<DesktopGroupReminder>) => { setRule(r => ({ ...r, ...patch })); setError(""); };
  const word = input.trim();
  const keywords = word && !rule.keywords.some(k => k.toLowerCase() === word.toLowerCase()) ? [...rule.keywords, word] : rule.keywords;
  const dirty = !!word || JSON.stringify(rule) !== JSON.stringify(reminder ?? emptyDesktopReminder());
  function save() {
    if (rule.enabled && !rule.members.length && !keywords.length && !rule.mentions && !rule.redPackets && !rule.airborne) {
      setError("请选择成员、添加关键词或勾选一种消息类型。"); return;
    }
    try {
      onSaveDesktop(accountId, id, { ...rule, keywords });
      close();
    } catch { setError("未能保存本机设置，请重新打开群通知后再试。"); }
  }
  return <DialogContent className="max-h-[88vh] overflow-y-auto">
    <div><DialogTitle>群通知</DialogTitle><DialogDescription>{name}</DialogDescription></div>
    <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={rule.enabled}
      onChange={e => change({ enabled: e.target.checked })} />只接收本机特别提醒</label>
    <p className="text-xs text-muted-foreground">{rule.enabled ? "普通群消息静音。所选成员发言、正文包含任一关键词或命中勾选的消息类型时，在这台设备提醒。" : "关闭时沿用现有群通知设置。这里的改动只保存在这台设备，不影响手机。"}</p>
    {rule.enabled && <>
      <MemberPicker accountId={accountId} id={id} selected={rule.members} change={members => change({ members })} />
      <div className="grid gap-2">
        <label htmlFor="local-reminder-keyword" className="text-sm font-medium">提醒关键词</label>
        <div className="flex gap-2"><input id="local-reminder-keyword" className="min-w-0 flex-1 rounded-md border px-2 py-1.5 text-sm"
          value={input} placeholder="输入关键词，按回车添加" onChange={e => setInput(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); change({ keywords }); setInput(""); } }} />
          <Button size="sm" variant="outline" disabled={!word} onClick={() => { change({ keywords }); setInput(""); }}>添加</Button></div>
        <div className="flex flex-wrap gap-1">{rule.keywords.map(k => <Button key={k} size="xs" variant="secondary" aria-label={"移除关键词 " + k}
          onClick={() => change({ keywords: rule.keywords.filter(w => w !== k) })}>{k} ×</Button>)}</div>
      </div>
      <fieldset className="flex flex-wrap gap-3 text-sm"><legend className="mb-2 font-medium">同时接收</legend>
        {([["mentions", "@我的消息"], ["redPackets", "红包通知"], ["airborne", "空降通知"]] as const).map(([key, label]) =>
          <label key={key} className="flex items-center gap-1.5"><input type="checkbox" checked={rule[key]} onChange={e => change({ [key]: e.target.checked })} />{label}</label>)}
      </fieldset>
    </>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <DialogFooter><Button variant="link" className="mr-auto" disabled={dirty} onClick={openAccountSettings}>微博账号通知设置</Button>
      <Button variant="outline" onClick={close}>取消</Button><Button onClick={save}>保存本机设置</Button></DialogFooter>
  </DialogContent>;
}

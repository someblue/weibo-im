import { useEffect, useRef, useState } from "react";
import type { SearchFilter } from "@/types/api";
import type { GroupMember } from "@/domain/im/group-mention";
import { fetchGroupMembers } from "@/client/im/group-members";
import { dayFilter, monthDays } from "@/domain/im/search-calendar";
import { smallButton } from "./SearchLoad";

export function Calendar({
  filter,
  available,
  incomplete,
  change,
  pick,
  load,
}: {
  filter: SearchFilter;
  available?: number[];
  incomplete: boolean;
  change: (value: SearchFilter) => void;
  pick: (value: SearchFilter) => void;
  load: (trigger: HTMLButtonElement) => void;
}) {
  const days = filter.days!;
  const first = new Date(days[0] * 1000);
  const year = first.getFullYear(),
    month = first.getMonth();
  const now = new Date();
  const move = (delta: number) => change({ ...filter, days: monthDays(new Date(year, month + delta, 1)) });
  return (
    <div className="mb-2 rounded-lg border bg-card p-3 text-xs shadow-sm">
      <div className="flex items-center justify-between">
        <b>
          {year} 年 {month + 1} 月
        </b>
        <div>
          <button aria-label="上个月" className="px-3 text-lg" onClick={() => move(-1)}>
            ‹
          </button>
          <button
            aria-label="下个月"
            className="px-3 text-lg disabled:opacity-30"
            disabled={new Date(year, month + 1, 1) > now}
            onClick={() => move(1)}
          >
            ›
          </button>
        </div>
      </div>
      <div className="my-2 grid grid-cols-7 justify-items-center gap-y-1 text-center">
        {[..."一二三四五六日"].map((d) => (
          <span key={d} className="text-muted-foreground">
            {d}
          </span>
        ))}
        {days.slice(0, -1).map((t, i) => (
          <button
            key={t}
            style={!i ? { gridColumnStart: ((first.getDay() + 6) % 7) + 1 } : undefined}
            className="size-8 rounded-full hover:bg-muted disabled:pointer-events-none disabled:opacity-30 aria-pressed:bg-primary aria-pressed:text-primary-foreground"
            aria-pressed={filter.start === t}
            aria-label={year + "年" + (month + 1) + "月" + (i + 1) + "日"}
            disabled={!available?.includes(i + 1) || t * 1000 > now.getTime()}
            onClick={() => pick(dayFilter(new Date(t * 1000)))}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <p className="text-2xs text-muted-foreground">
        灰色日期在本机没有消息或尚未到来{incomplete && "，部分记录还没加载"}
      </p>
      <div className="mt-2 flex flex-wrap items-center justify-between border-t pt-2">
        想查更早的日期？
        <button className={smallButton} onClick={(event) => load(event.currentTarget)}>
          加载到指定日期
        </button>
      </div>
    </div>
  );
}

export function SenderChoice({
  account,
  conversation,
  contactName,
  people,
  uid,
  choose,
  open,
  toggle,
}: {
  account: string;
  conversation: string;
  contactName?: string;
  people?: { uid: string; name: string }[];
  uid?: string;
  choose: (uid: string) => void;
  open: boolean;
  toggle: (trigger: HTMLButtonElement) => void;
}) {
  const [word, setWord] = useState("");
  const [roster, setRoster] = useState<GroupMember[]>([]);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const [type, id] = conversation.split(":");
  const me = account.replace(/^uid:/, "");
  const names = new Map<string, string>();
  if (type === "group") {
    for (const person of people ?? []) names.set(person.uid, person.name);
    for (const member of roster) names.set(String(member.id), member.name);
  } else names.set(id, contactName || id);
  names.set(me, "我");
  const listed = new Set(roster.map((r) => String(r.id)));
  const counts = new Map<string, number>();
  for (const name of names.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  const matches = Array.from(names).filter(([key, name]) =>
    (name + " " + key).toLowerCase().includes(word.trim().toLowerCase()),
  );
  async function refresh() {
    const task = new AbortController();
    request.current = task;
    setPending(true);
    try {
      const result = await fetchGroupMembers(account, id, task.signal);
      if (!task.signal.aborted) {
        setRoster(result);
        setError(false);
      }
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      {uid && (
        <button
          className={smallButton + " mb-2 max-w-full truncate"}
          onClick={(event) => toggle(event.currentTarget)}
        >
          {names.get(uid) ?? uid} ▾
        </button>
      )}
      {open && (
        <div className="mb-2 rounded-lg border bg-card p-2 text-xs shadow-sm">
          <div className="flex gap-1">
            <input
              autoFocus
              placeholder="查找昵称或 UID"
              aria-label="查找昵称或 UID"
              value={word}
              className="min-w-0 flex-1 rounded-lg border px-2 py-1"
              onChange={(e) => setWord(e.target.value)}
            />
            {type === "group" && (
              <button className={smallButton} disabled={pending} onClick={refresh}>
                刷新名单
              </button>
            )}
          </div>
          {error && <span>名单暂不可用，仍可查历史发送人</span>}
          <div className="max-h-56 overflow-y-auto">
            {matches.map(([key, name]) => (
              <button
                key={key}
                aria-pressed={key === uid}
                onClick={() => choose(key)}
                className="flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-left hover:bg-muted aria-pressed:text-primary"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted">
                  {name.slice(0, 1)}
                </span>
                <span className="truncate">
                  {name}
                  {counts.get(name)! > 1 && " · " + key}
                </span>
                {key === uid && "✓"}
                {type === "group" && key !== me && !listed.has(key) && (
                  <small className="ml-auto shrink-0 text-muted-foreground">历史发送人</small>
                )}
              </button>
            ))}
            {!matches.length && "未找到成员"}
          </div>
        </div>
      )}
    </>
  );
}

import { useEffect, useRef, useState } from "react";
import type { GroupMember } from "@/domain/im/group-mention";
import { fetchGroupMembers } from "@/client/im/group-members";
import { smallButton } from "./SearchLoad";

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

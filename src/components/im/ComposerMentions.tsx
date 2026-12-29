import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { CornerDownLeft, Users } from "lucide-react";
import { fetchGroupMembers } from "@/client/im/group-members";
import { pinyinLabel, searchMembers, type GroupMember } from "@/domain/im/group-mention";
import { WeiboAvatar } from "./WeiboAvatar";

export interface MentionHandle { keyDown(key: string): void }

interface Props {
  ref: Ref<MentionHandle>;
  accountId: string;
  groupId: string;
  keyword: string;
  choose: (name: string) => void;
  close: () => void;
}

export function ComposerMentions({ accountId, groupId, ...props }: Props) {
  const [members, setMembers] = useState<GroupMember[] | "failed" | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    // Skip a mount already discarded by Strict Mode before starting the request.
    queueMicrotask(async () => {
      if (controller.signal.aborted) return;
      try {
        const result = await fetchGroupMembers(accountId, groupId, controller.signal);
        if (!controller.signal.aborted) setMembers(result);
      } catch {
        if (!controller.signal.aborted) setMembers("failed");
      }
    });
    return () => controller.abort();
  }, [accountId, groupId, attempt]);

  return createPortal(<MentionList key={props.keyword} {...props} members={members}
    retry={() => { setMembers(null); setAttempt(n => n + 1); }} />, document.body);
}

function highlight(value: string, positions: number[]) {
  let offset = 0;
  return Array.from(value, letter => {
    const index = offset;
    offset += letter.length;
    return positions.includes(index)
      ? <mark key={index} className="rounded-sm bg-primary/20 font-bold text-primary">{letter}</mark>
      : letter;
  });
}

const rowRem = 3;
function MentionList({ ref, members, keyword, choose, close, retry }: Omit<Props, "accountId" | "groupId"> & {
  members: GroupMember[] | "failed" | null;
  retry: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [first, setFirst] = useState(0);
  const matches = useMemo(() => Array.isArray(members) ? searchMembers(members, keyword) : [], [members, keyword]);

  useImperativeHandle(ref, () => ({
    keyDown(key) {
      if (key === "Escape") close();
      if (!matches.length) return;
      if (key === "Enter") choose(matches[active].member.name);
      if (key === "ArrowDown") setActive(i => Math.min(matches.length - 1, i + 1));
      if (key === "ArrowUp") setActive(i => Math.max(0, i - 1));
    },
  }));

  useLayoutEffect(() => {
    const box = panel.current!;
    const viewport = list.current!;
    const editor = document.activeElement;
    function position() {
      const selection = window.getSelection();
      if (!selection?.rangeCount || !editor?.contains(selection.anchorNode)) return;
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      const anchor = rect.height ? rect : editor.getBoundingClientRect();
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const row = rowRem * rem;
      const space = anchor.top - 16;
      const compact = space < row + 5 * rem + 2;
      box.dataset.compact = String(compact);
      const rows = Math.floor((space - (compact ? 0 : 5 * rem) - 2) / row);
      viewport.style.maxHeight = Math.min(5, Math.max(1, rows)) * row + "px";
      box.style.left = Math.max(8, Math.min(anchor.left, innerWidth - box.offsetWidth - 8)) + "px";
      box.style.bottom = Math.min(innerHeight - box.offsetHeight - 8, innerHeight - anchor.top + 8) + "px";
      const top = active * row;
      if (top < viewport.scrollTop) viewport.scrollTop = top;
      else if (top + row > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = top + row - viewport.clientHeight;
    }
    function outside(event: PointerEvent) {
      if (!box.contains(event.target as Node)) close();
    }
    position();
    const observer = new ResizeObserver(position);
    if (editor) observer.observe(editor);
    editor?.addEventListener("scroll", position);
    window.addEventListener("resize", position);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      observer.disconnect();
      editor?.removeEventListener("scroll", position);
      window.removeEventListener("resize", position);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [active, close, matches]);

  return <div ref={panel} onMouseDown={event => event.preventDefault()}
    className="group fixed z-50 w-[22.5rem] max-w-[calc(100vw-16px)] overflow-hidden rounded-xl border bg-popover px-2 text-popover-foreground shadow-lg">
    <div className="flex h-10 items-center gap-2 px-2 text-sm group-data-[compact=true]:hidden">
      <Users className="size-4 shrink-0 text-muted-foreground" />
      <strong className="shrink-0">选择群成员</strong>
      <span className="ml-auto truncate text-muted-foreground">{keyword ? `匹配到 ${matches.length} 人` : "输入昵称或拼音"}</span>
    </div>
    <div ref={list} role="listbox" aria-label="选择群成员" className="overflow-y-auto overscroll-contain [scrollbar-width:thin]"
      onScroll={event => setFirst(Math.max(0, Math.floor(event.currentTarget.scrollTop /
        (rowRem * parseFloat(getComputedStyle(document.documentElement).fontSize))) - 2))}>
      {!matches.length ? <div role="status" className="flex h-12 items-center justify-center text-sm text-muted-foreground">
        {members === "failed" ? <>暂时无法读取群成员，<button type="button" onClick={retry} className="text-primary">重试</button></>
          : members ? "没有匹配的群成员" : "正在读取群成员…"}
      </div> :
      <div className="relative" style={{ height: matches.length * rowRem + "rem" }}>
        {matches.slice(first, first + 10).map(({ member, hit }, index) => {
          const i = first + index;
          const spelling = hit.field === "name" ? null : pinyinLabel(member, hit);
          return <div key={member.id} role="option" aria-label={member.name} aria-selected={active === i}
            aria-posinset={i + 1} aria-setsize={matches.length} onClick={() => choose(member.name)}
            style={{ top: i * rowRem + "rem", height: rowRem + "rem" }}
            className="absolute inset-x-0 flex cursor-pointer items-center gap-2 rounded-lg px-2 hover:bg-muted aria-selected:bg-primary/10 aria-selected:text-primary aria-selected:ring-1 aria-selected:ring-primary/30 aria-selected:ring-inset">
            <WeiboAvatar size="sm" name={member.name} src={member.avatar} />
            <span className="truncate font-semibold">{hit.field === "name" && keyword ? highlight(member.name, hit.positions) : member.name}</span>
            {spelling && <span className="truncate font-mono text-sm text-muted-foreground">{highlight(spelling.value, spelling.positions)}</span>}
            {i === active && <CornerDownLeft className="ml-auto size-4 shrink-0" />}
          </div>;
        })}
      </div>}
    </div>
    <div className="flex h-10 items-center justify-between overflow-hidden border-t px-2 text-xs whitespace-nowrap text-muted-foreground group-data-[compact=true]:hidden">
      <span>↑ ↓ 选择</span><span>Enter 插入</span><span>Esc 关闭</span>
    </div>
  </div>;
}

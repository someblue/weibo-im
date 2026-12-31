import { useContext, useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { ConversationSearchPage, SearchProgress } from "@/types/api";
import { CalendarPopover, chineseDate } from "@/components/ui/calendar-popover";
import { localDate, priorMonth } from "@/domain/im/search-calendar";
import { startSearchLoad, type Goal } from "@/client/im/load-search";
import { SearchSlot } from "./SearchSlot";

const reasons = {
  empty: "暂未取到消息",
  gap: "记录还有缺口，请稍后重试",
  "unknown-time": "无法确认日期，稍后重试",
  login: "登录已过期，请重新登录",
  storage: "本机保存失败，请检查磁盘空间",
};
export const smallButton =
  "inline-flex items-center justify-center rounded-lg border bg-card px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-60";
export function SearchLoad({
  account,
  conversation,
  page,
  menu,
  setMenu,
  prepare,
}: {
  account: string;
  conversation: string;
  page?: ConversationSearchPage | null;
  menu: boolean;
  setMenu: (trigger?: HTMLButtonElement) => void;
  prepare: () => (day?: Date) => void;
}) {
  const paused = useContext(SearchSlot)?.paused;

  const [progress, setProgress] = useState<SearchProgress>();
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState<{ goal: Goal; finish: ReturnType<typeof prepare> }>();
  const [stopping, setStopping] = useState(false);
  const job = useRef<ReturnType<typeof startSearchLoad> | null>(null);
  const running = !!progress && !progress.stopped;
  const edge = running ? progress.edge : page?.edge;
  const time = (!running && edge && !edge.head ? page?.earliest : edge?.time) ?? page?.earliest ?? 0;
  const day = time ? new Date(time * 1000) : null;
  const terminal =
    progress?.stopped === "earliest" &&
    day &&
    edge?.connected &&
    progress.revision === page?.revision &&
    progress.edge.cursor === edge.cursor &&
    progress.edge.head === edge.head &&
    progress.edge.time === time;
  const group = conversation.startsWith("group:");
  const base = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (paused) job.current?.cancel();
    return () => {
      job.current?.cancel(true);
    };
  }, [paused]);
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(""), 4500);
    return () => window.clearTimeout(id);
  }, [notice]);
  useEffect(() => {
    if (!menu) return;
    const outside = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('[data-slot="resizable-handle"]')) return;
      if (!base.current?.contains(e.target as Node)) setMenu();
    };
    document.addEventListener("pointerdown", outside);
    // Keyboard activation has no pointerdown. Dismiss before the next picker opens.
    document.addEventListener("click", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("click", outside, true);
    };
  }, [menu, setMenu]);
  function start(goal: Goal, onFinish = prepare()) {
    if (job.current || paused) return;
    setMenu();
    setRetry(undefined);
    setStopping(false);
    setNotice("");
    const begin: SearchProgress = { edge: edge ?? { time, cursor: "0", connected: false, head: null }, added: 0 };
    setProgress(begin);
    const task = startSearchLoad(account, conversation, goal, setProgress);
    job.current = task;
    void task.done
      .then((p) => {
        if (job.current !== task) return;
        if (p.stopped === "limited" || p.stopped === "failed" || p.stopped === "stalled") {
          setRetry({ goal, finish: onFinish });
          const reason = p.reason
            ? reasons[p.reason]
            : p.stopped === "limited"
              ? "请求太频繁，请稍后继续"
              : p.stopped === "stalled"
                ? "暂未取到更早消息"
                : "加载中断";
          setNotice(reason + "，已保存 " + p.added + " 条");
        } else if (p.stopped !== "earliest") {
          setNotice(
            p.stopped === "cancelled" ? "已取消，已保存 " + p.added + " 条" : "本次新增 " + p.added + " 条",
          );
        }
        onFinish(
          typeof goal === "number" && (p.stopped === "crossed" || p.stopped === "earliest")
            ? new Date(goal * 1000)
            : undefined,
        );
      })
      .catch(() => {
        setProgress(undefined);
        setRetry({ goal, finish: onFinish });
        setNotice("加载中断，请重试");
        onFinish();
      })
      .finally(() => {
        job.current = null;
      });
  }
  return (
    <div ref={base} className="relative">
      <div className="flex h-12 items-center justify-between gap-1 whitespace-nowrap text-xs">
        <span data-testid="message-search-coverage" className="text-secondary-foreground">
          {terminal
            ? "已加载到最早消息 " + day.toLocaleDateString("zh-CN", { dateStyle: "long" })
            : !page && !running
              ? "读取中…"
              : day
                ? (edge && !edge.head ? "本机最早 " : "已加载到 ") + localDate(day)
                : page?.total
                  ? "时间未知"
                  : "本机暂无消息"}
        </span>
        {terminal ? (
          <button className={smallButton} onClick={() => start("all")}>
            再查一次
          </button>
        ) : (
          <div className="flex rounded-lg border bg-card font-medium">
            <button
              disabled={running}
              data-testid={retry !== undefined ? "message-search-retry" : "message-search-extend"}
              className="rounded-l-lg px-2 py-1 hover:bg-muted disabled:opacity-60"
              onClick={() => (retry ? start(retry.goal, retry.finish) : start("batch"))}
            >
              {retry !== undefined ? "重试" : group ? "往前加载 500 条" : "往前加载 300 条"}
            </button>
            <button
              disabled={running}
              className="rounded-r-lg border-l px-1.5 hover:bg-muted"
              aria-label="更多加载方式"
              aria-expanded={menu}
              onClick={(event) => setMenu(menu ? undefined : event.currentTarget)}
            >
              <ChevronDown className="size-4" />
            </button>
          </div>
        )}
      </div>
      {menu && (
        <div
          data-load-menu=""
          className="absolute right-0 top-11 z-50 max-w-full rounded-lg border bg-card p-2 text-xs shadow-md"
        >
          <LoadDate initial={priorMonth(day ?? new Date())} confirm={(date) => start(date.getTime() / 1000)} />
          <button className="w-full border-t px-1 pt-2 text-left hover:text-primary" onClick={() => start("all")}>
            加载完整历史消息
          </button>
        </div>
      )}
      {running && (
        <div className="mb-2 text-2xs" role="status">
          <div className="flex items-center justify-between">
            已新增 {progress.added} 条{day && " · 已拉到 " + (day.getMonth() + 1) + " 月 " + day.getDate() + " 日"}
            <button
              className={smallButton}
              disabled={stopping}
              onClick={() => {
                setStopping(true);
                job.current?.cancel();
              }}
            >
              {stopping ? "正在停止" : "取消"}
            </button>
          </div>
          <div role="progressbar" aria-label="加载历史消息" className="mt-1 h-0.5 rounded bg-muted">
            <div className="ml-[28%] h-full w-1/3 animate-pulse bg-primary" />
          </div>
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="absolute right-0 top-24 z-10 rounded-lg border bg-card p-2 text-xs shadow-sm"
        >
          {notice}
        </div>
      )}
    </div>
  );
}

function LoadDate({ initial, confirm }: { initial: Date; confirm: (date: Date) => void }) {
  const [date, setDate] = useState(() => new Date(initial.getFullYear(), initial.getMonth(), initial.getDate()));
  const [month, setMonth] = useState<Date>();
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  function dismiss(restore: boolean) {
    setMonth(undefined);
    if (restore) trigger?.focus({ preventScroll: true });
  }
  return (
    <div className="mb-2 flex flex-wrap items-center gap-1">
      <span>加载到指定日期：</span>
      <button
        ref={setTrigger}
        type="button"
        data-testid="load-date"
        className={smallButton}
        aria-expanded={!!month}
        onClick={() => setMonth(month ? undefined : date)}
      >
        {chineseDate(date)}
      </button>
      {month && (
        <CalendarPopover
          anchor={trigger}
          month={month}
          selected={date}
          onMonth={setMonth}
          onDismiss={dismiss}
          onPick={(value) => {
            setDate(value);
            dismiss(true);
          }}
        />
      )}
      <button className="rounded-md bg-primary px-2 py-1 text-primary-foreground" onClick={() => confirm(date)}>
        确认
      </button>
    </div>
  );
}

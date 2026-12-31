"use client";

import React, { useEffect, useEffectEvent, useRef, useState, useLayoutEffect } from "react";
import { X } from "lucide-react";
import { fetchConversationSearch } from "@/client/im/transport";
import { isComposing } from "@/domain/im/group-mention";
import { monthDays, dayFilter, localDate } from "@/domain/im/search-calendar";
import type { TailState } from "@/client/im/useConversationSearch";
import type { ConversationSearchPage, SearchFilter } from "@/types/api";
import { SearchSlot } from "./SearchSlot";
import { SearchLoad, smallButton } from "./SearchLoad";
import { CalendarPopover } from "@/components/ui/calendar-popover";
import { SenderChoice } from "./SearchChoices";
import { Gallery, ResultRow } from "./SearchResults";

interface MessageSearchProps {
  account: string;
  conversation: string;
  contactName?: string;
  filter?: SearchFilter;
  onFilter: (filter?: SearchFilter) => void;
  page: ConversationSearchPage | null | undefined;
  previous?: ConversationSearchPage | null;
  scrollPositionRef: React.RefObject<{ id: string; offset: number } | null>;
  loadMore: () => void;
  tail: TailState;
  onRetry: () => void;
  query: string;
  activeIndex: number;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onQueryChange: (value: string) => void;
  onActiveIndexChange: (index: number) => void;
  onJump: (id: string) => void;
  onClose: () => void;
}

export function MessageSearch({
  account,
  conversation,
  contactName,
  filter,
  onFilter,
  page,
  previous,
  scrollPositionRef,
  loadMore,
  tail,
  onRetry,
  query,
  activeIndex,
  inputRef,
  onQueryChange,
  onActiveIndexChange,
  onJump,
  onClose,
}: MessageSearchProps) {
  const slot = React.useContext(SearchSlot);
  const [menu, setMenu] = useState<{ trigger: HTMLButtonElement; linked: boolean }>();
  const [dayNotice, setDayNotice] = useState<{ message: string; day?: Date }>();
  const check = useRef<AbortController | null>(null);
  const epoch = useRef(0);
  useLayoutEffect(() => {
    const generation = ++epoch.current;
    return () => {
      check.current?.abort();
      epoch.current = generation + 1;
    };
  }, [filter]);
  const [picker, setPicker] = useState<"invalid-day" | { trigger: HTMLButtonElement; restore?: SearchFilter }>();
  const [dateTrigger, setDateTrigger] = useState<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  const list = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const labels = {
    file: "文件",
    media: "图片与视频",
    date: "日期",
    sender: conversation.startsWith("group:") ? "群成员" : "发送人",
  };
  const kind = filter?.kind;
  const hits = page?.hits ?? [];
  const dayMissing =
    kind === "date" &&
    !!filter?.start &&
    filter.days?.slice(0, -1).includes(filter.start) &&
    !!page?.days &&
    !page.days.includes(new Date(filter.start * 1000).getDate());
  // Keep the automatic picker open while a new keyword is waiting for results.
  const invalidDay = picker === "invalid-day";
  if (dayMissing && !invalidDay) setPicker("invalid-day");
  if (invalidDay && page?.days && !dayMissing) setPicker(undefined);
  const restore = invalidDay ? undefined : picker?.restore;
  const browsing =
    kind === "date" ? !!filter?.start : kind === "sender" ? !!filter?.uid : !!kind || !!query.trim();
  const paused = slot?.paused;
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || paused) return;
    const saved = scrollPositionRef.current;
    if (saved) {
      const row = node.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(saved.id)}"]`);
      if (row) {
        row.scrollIntoView({ block: "start" });
        node.scrollTop += row.getBoundingClientRect().top - node.getBoundingClientRect().top - saved.offset;
      }
    }
    return () => {
      // The portal may be recreated during a favorites visit. Anchor to a visible
      // message because offscreen rows can still have estimated heights.
      const box = node.getBoundingClientRect();
      if (!box.height) return;
      const rows = node.querySelectorAll<HTMLElement>("[data-message-id]");
      let low = 0, high = rows.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (rows[mid].getBoundingClientRect().bottom <= box.top) low = mid + 1;
        else high = mid;
      }
      const row = rows[low];
      scrollPositionRef.current = node.scrollTop && row
        ? { id: row.dataset.messageId!, offset: row.getBoundingClientRect().top - box.top }
        : null;
    };
  }, [scrollPositionRef, paused]);
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !page?.next || tail !== "idle" || paused) return;
    let active = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (active && entries.some((entry) => entry.isIntersecting)) loadMore();
      },
      { root: scroller.current, rootMargin: "0px 0px 240px" },
    );
    observer.observe(node);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [page?.next, tail, loadMore, paused]);
  const keyboard = useRef(false);
  useEffect(() => {
    if (!keyboard.current) return;
    keyboard.current = false;
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);
  function apply(value?: SearchFilter) {
    setDayNotice(undefined);
    setPicker(undefined);
    onFilter(value);
    if (value?.kind !== "media") inputRef.current?.focus();
  }
  function dismissPicker(restoreFocus = true) {
    // A day removed from local history has no usable selection to restore.
    const trigger = invalidDay ? dateTrigger : picker?.trigger;
    setPicker(undefined);
    onFilter(restore);
    if (restoreFocus) trigger?.focus({ preventScroll: true });
  }
  function choose(next: SearchFilter["kind"], trigger: HTMLButtonElement) {
    if (next === "file" || next === "media") return apply({ kind: next });
    if (picker && kind === next) return dismissPicker();
    setPicker({ trigger, restore: picker ? restore : filter });
    if (kind !== next) onFilter(next === "date" ? { kind: next, days: monthDays(new Date()) } : { kind: next });
  }

  const handleEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.repeat || isComposing(composing.current, event))
      return;
    // Let a foreground dialog or another editor own its own keyboard events.
    if (
      document.querySelector(
        'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
      )
    )
      return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      !panel.current?.contains(target) &&
      (target.isContentEditable || target.closest("input, textarea, select"))
    )
      return;

    event.preventDefault();
    if (menu) {
      setMenu(undefined);
      if (menu.linked) requestAnimationFrame(() => menu.trigger.focus({ preventScroll: true }));
      else menu.trigger.focus({ preventScroll: true });
    } else if (picker) dismissPicker();
    else onClose();
  });

  useEffect(() => {
    // A mouse click on a button may leave WebKit's focus on the document.
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, []);
  function jump(i: number) {
    if (!hits[i]) return;
    onActiveIndexChange(i);
    onJump(hits[i].messageId);
  }
  function keydown(e: React.KeyboardEvent) {
    if (isComposing(composing.current, e.nativeEvent)) return;
    if (e.target === inputRef.current && hits.length) {
      if (e.key === "Enter") {
        e.preventDefault();
        jump(activeIndex);
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        keyboard.current = true;
        onActiveIndexChange((activeIndex + hits.length + (e.key === "ArrowDown" ? 1 : -1)) % hits.length);
      }
    }
  }
  return (
    <div
      data-testid="message-search"
      role="search"
      aria-busy={page === undefined}
      ref={panel}
      onKeyDown={keydown}
      onCompositionStartCapture={() => {
        composing.current = true;
      }}
      onCompositionEndCapture={() => {
        composing.current = false;
      }}
      onBlurCapture={() => {
        composing.current = false;
      }}
      className="message-search flex h-full min-h-0 flex-col overflow-hidden text-foreground"
    >
      <div className="flex h-10 shrink-0 items-center justify-between border-b bg-card px-3 text-sm font-semibold">
        搜索聊天记录
        {slot?.switcher}
        <button data-testid="message-search-close" aria-label="关闭搜索" className="p-1" onClick={onClose}>
          <X className="size-4" />
        </button>
      </div>
      <div className="px-3">
        <SearchLoad
          account={account}
          conversation={conversation}
          page={page ?? previous}
          menu={!!menu}
          setMenu={(trigger) => setMenu(trigger ? { trigger, linked: false } : undefined)}
          prepare={() => {
            const generation = epoch.current;
            const linked = menu?.linked;
            return (date?: Date) => {
              if (generation !== epoch.current) return;
              onRetry();
              if (!date) return;
              const requested = dayFilter(date);
              const task = new AbortController();
              check.current?.abort();
              check.current = task;
              void fetchConversationSearch(account, conversation, "", null, task.signal, requested)
                .then((result) => {
                  if (task.signal.aborted || generation !== epoch.current) return;
                  if (!result.days?.includes(date.getDate())) {
                    setDayNotice({ message: "当天在本机没有消息" });
                  } else if (linked) apply(requested);
                  else setDayNotice({ message: "查看当天", day: date });
                })
                .catch(() => {
                  if (!task.signal.aborted) setDayNotice({ message: "当天记录读取失败，请重试" });
                });
            };
          }}
        />
        <div className="flex min-h-9 items-center gap-1 rounded-[10px] border bg-card px-1.5 text-sm shadow-xs focus-within:border-ring">
          {kind && (
            <button
              className="flex shrink-0 items-center gap-1 rounded-full bg-surface-raised px-2 py-0.5 text-xs"
              aria-label={"取消" + labels[kind] + "筛选"}
              onClick={() => apply()}
            >
              {labels[kind]} <X className="size-3" />
            </button>
          )}
          {kind === "media" ? (
            <span className="text-xs text-muted-foreground">按时间浏览图片与视频</span>
          ) : (
            <input
              autoFocus
              ref={inputRef}
              data-testid="message-search-input"
              value={query}
              aria-label="搜索本会话消息"
              className="min-w-0 flex-1 px-1 outline-none"
              placeholder={kind === "file" ? "搜索文件名" : "搜索聊天记录"}
              onChange={(e) => onQueryChange(e.target.value)}
            />
          )}
          {kind !== "media" && query && (
            <button
              aria-label="清除关键词"
              onClick={() => {
                onQueryChange("");
                inputRef.current?.focus();
              }}
            >
              <X className="size-4" />
            </button>
          )}
        </div>
        <div className="flex justify-between gap-1 whitespace-nowrap px-1 py-2.5 text-sm text-secondary-foreground">
          {(Object.keys(labels) as SearchFilter["kind"][]).map((k) => (
            <button
              key={k}
              aria-pressed={k === kind}
              className="hover:text-primary aria-pressed:font-semibold aria-pressed:text-primary"
              ref={k === "date" ? setDateTrigger : undefined}
              onClick={(e) => choose(k, e.currentTarget)}
            >
              {labels[k]}
            </button>
          ))}
        </div>
      </div>
      <div
        ref={scroller}
        data-testid="search-scroll"
        className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 text-xs"
      >
        {dayNotice && (
          <button
            className={smallButton}
            onClick={() => (dayNotice.day ? apply(dayFilter(dayNotice.day)) : setDayNotice(undefined))}
          >
            {dayNotice.message}
          </button>
        )}
        {invalidDay && <p role="status">所选日期已无本地消息，请重新选择日期</p>}
        {kind === "date" && filter && (
          <>
            {filter.start && !invalidDay && (
              <button className={smallButton + " mb-2"} onClick={(e) => choose("date", e.currentTarget)}>
                {new Date(filter.start * 1000).toLocaleDateString("zh-CN", { dateStyle: "long" })} ▾
              </button>
            )}
            {picker && (
              <CalendarPopover
                anchor={invalidDay ? dateTrigger : picker.trigger}
                autoFocus={!invalidDay}
                month={new Date(filter.days![0] * 1000)}
                selected={filter.start && !invalidDay ? new Date(filter.start * 1000) : undefined}
                suspended={!!menu}
                disabled={(date) => !page?.days?.includes(date.getDate())}
                onDismiss={dismissPicker}
                onMonth={(date) => {
                  if (invalidDay && dateTrigger) setPicker({ trigger: dateTrigger });
                  onFilter({ ...(invalidDay ? { kind: "date" as const } : filter), days: monthDays(date) });
                }}
                onPick={(date) => apply(dayFilter(date))}
              >
                <p className="text-2xs text-muted-foreground">
                  灰色日期在本机没有消息或尚未到来{page?.edge && !page.edge.connected && "，部分记录还没加载"}
                </p>
                <div className="mt-2 flex flex-wrap items-center justify-between border-t pt-2">
                  想查更早的日期？
                  <button
                    className={smallButton}
                    onClick={(event) => setMenu({ trigger: event.currentTarget, linked: true })}
                  >
                    加载到指定日期
                  </button>
                </div>
              </CalendarPopover>
            )}
          </>
        )}
        {kind === "sender" && (
          <SenderChoice
            {...{ account, conversation, contactName }}
            people={(page ?? previous)?.people}
            uid={filter?.uid}
            open={!!picker}
            toggle={(trigger) => choose("sender", trigger)}
            choose={(uid) => apply({ kind: "sender", uid })}
          />
        )}
        {page === null ? (
          <button onClick={onRetry}>本地搜索失败，重试</button>
        ) : (
          <div className="flex justify-between gap-1 text-2xs text-muted-foreground">
            {browsing && (
              <span data-testid="message-search-count">{page ? page.matchCount + " 条匹配" : "搜索中..."}</span>
            )}
            {!browsing && !kind && !!page?.earliest && page.edge?.head && page.earliest < page.edge.time && (
              <span>本机最早 {localDate(new Date(page.earliest * 1000))}</span>
            )}
            {page && <span>本地共 {page.total} 条</span>}
          </div>
        )}
        {kind === "file" && !!page?.unknownFiles && <p>{page.unknownFiles} 个文件暂无文件名</p>}
        {page && browsing && !invalidDay && (
          <div ref={list} data-testid="message-search-results">
            {!hits.length && (
              <p className="py-3 text-center text-muted-foreground">
                {kind === "date" ? "当天未找到匹配消息" : "本地消息中没有匹配项"}
              </p>
            )}
            {kind === "media" ? (
              <Gallery {...{ account, conversation, hits, jump }} active={activeIndex} />
            ) : (
              hits.map((hit, i) => (
                <ResultRow
                  key={hit.messageId}
                  hit={hit}
                  query={query}
                  file={kind === "file"}
                  active={activeIndex === i}
                  onClick={() => jump(i)}
                />
              ))
            )}
          </div>
        )}
        {page?.next && (
          <div
            ref={sentinel}
            data-testid="message-search-results-limited"
            className="py-3 text-center text-2xs text-muted-foreground"
            role="status"
          >
            {tail === "failed" ? (
              <button className={smallButton} onClick={loadMore}>
                加载失败，重试
              </button>
            ) : tail === "loading" ? (
              "正在加载更多…"
            ) : (
              `已显示 ${hits.length} / ${page.matchCount} 条`
            )}
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

import React, { useEffect, useRef, useState, useLayoutEffect } from "react";
import { X } from "lucide-react";
import { fetchConversationSearch } from "@/client/im/transport";
import { monthDays, dayFilter, localDate } from "@/domain/im/search-calendar";
import type { ConversationSearchCursor, ConversationSearchPage, SearchFilter } from "@/types/api";
import { SearchSlot } from "./SearchSlot";
import { SearchLoad, smallButton } from "./SearchLoad";
import { Calendar, SenderChoice } from "./SearchChoices";
import { Gallery, ResultRow } from "./SearchResults";

interface MessageSearchProps {
  account: string;
  conversation: string;
  contactName?: string;
  filter?: SearchFilter;
  onFilter: (filter?: SearchFilter) => void;
  page: ConversationSearchPage | null | undefined;
  previous?: ConversationSearchPage | null;
  onPageChange: (cursor: ConversationSearchCursor | null) => void;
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
  onPageChange,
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
  const [menu, setMenu] = useState<"top" | "calendar">();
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
  const [picker, setPicker] = useState(false);
  const saved = useRef<SearchFilter | undefined>(undefined);

  const list = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const labels = {
    file: "文件",
    media: "图片与视频",
    date: "日期",
    sender: conversation.startsWith("group:") ? "群成员" : "发送人",
  };
  const kind = filter?.kind;
  const hits = page?.hits ?? [];
  const invalidDay =
    kind === "date" &&
    !!filter?.start &&
    filter.days?.slice(0, -1).includes(filter.start) &&
    !!page?.days &&
    !page.days.includes(new Date(filter.start * 1000).getDate());
  const browsing =
    kind === "date" ? !!filter?.start : kind === "sender" ? !!filter?.uid : !!kind || !!query.trim();
  const keyboard = useRef(false);
  useEffect(() => {
    if (!keyboard.current) return;
    keyboard.current = false;
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);
  function apply(value?: SearchFilter) {
    setDayNotice(undefined);
    setPicker(false);
    onFilter(value);
    if (value?.kind !== "media") requestAnimationFrame(() => inputRef.current?.focus());
  }
  function choose(next: SearchFilter["kind"]) {
    if (next === "file" || next === "media") return apply({ kind: next });
    if (picker && kind === next) return apply(saved.current);
    if (!picker) saved.current = filter;
    setPicker(true);
    if (kind !== next) onFilter(next === "date" ? { kind: next, days: monthDays(new Date()) } : { kind: next });
  }
  function jump(i: number) {
    if (!hits[i]) return;
    onActiveIndexChange(i);
    onJump(hits[i].messageId);
  }
  function keydown(e: React.KeyboardEvent) {
    if (composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (menu) setMenu(undefined);
      else if (picker) apply(saved.current);
      else onClose();
    } else if (e.target === inputRef.current && hits.length) {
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
      onKeyDown={keydown}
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
          setMenu={(open) => setMenu(open ? "top" : undefined)}
          prepare={() => {
            const generation = epoch.current;
            const linked = menu === "calendar";
            return (date?: Date) => {
              onRetry();
              if (!date || generation !== epoch.current) return;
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
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              onBlur={() => {
                composing.current = false;
              }}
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
              onClick={() => choose(k)}
            >
              {labels[k]}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 text-xs">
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
              <button className={smallButton + " mb-2"} onClick={() => choose("date")}>
                {new Date(filter.start * 1000).toLocaleDateString("zh-CN", { dateStyle: "long" })} ▾
              </button>
            )}
            {(picker || invalidDay) && (
              <Calendar
                filter={filter}
                available={page?.days}
                incomplete={!!page?.edge && !page.edge.connected}
                change={(next) => {
                  setPicker(true);
                  onFilter(invalidDay ? { kind: "date", days: next.days } : next);
                }}
                pick={apply}
                load={() => {
                  setMenu("calendar");
                }}
              />
            )}
          </>
        )}
        {kind === "sender" && (
          <SenderChoice
            {...{ account, conversation, contactName }}
            people={(page ?? previous)?.people}
            uid={filter?.uid}
            open={picker}
            toggle={() => choose("sender")}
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
      </div>
      {page && (page.previous || page.next) && (
        <div
          data-testid="message-search-results-limited"
          className="flex items-center justify-center gap-2 border-t py-2 text-2xs"
        >
          <button className={smallButton} disabled={!page.previous} onClick={() => onPageChange(page.previous)}>
            上一页
          </button>
          <span>
            {page.offset + 1}–{page.offset + hits.length} / {page.matchCount}
          </span>
          <button className={smallButton} disabled={!page.next} onClick={() => onPageChange(page.next)}>
            下一页
          </button>
        </div>
      )}
    </div>
  );
}

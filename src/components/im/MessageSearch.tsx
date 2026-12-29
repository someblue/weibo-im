"use client";

import React, { useEffect, useRef } from "react";
import { AlertCircle, ChevronsDown, RefreshCw, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { highlightRanges } from "@/domain/im/search";
import { Spinner } from "@/components/ui/spinner";
import { cn, formatSmartTime } from "@/lib/utils";
import type { ConversationSearchCursor, ConversationSearchPage } from "@/types/api";
import { MessagePreviewText } from "./MessageInlineText";
import { buildSearchSnippet, formatCoverageTime } from "./message-presentation";

interface MessageSearchProps {
  page: ConversationSearchPage | null | undefined;
  onPageChange: (cursor: ConversationSearchCursor | null) => void;
  onRetry: () => void;
  query: string;
  activeIndex: number;
  searchExtending: boolean;
  searchExtendError: string | null;
  /** An ordinary load or history page is in flight; extending would fight it for the cursor. */
  busy: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onQueryChange: (value: string) => void;
  onActiveIndexChange: (index: number) => void;
  onJump: (id: string) => void;
  onExtendHistory?: () => void;
  onClose: () => void;
}

export function MessageSearch({
  page,
  onPageChange,
  onRetry,
  query,
  activeIndex,
  searchExtending,
  searchExtendError,
  busy,
  inputRef,
  onQueryChange,
  onActiveIndexChange,
  onJump,
  onExtendHistory,
  onClose,
}: MessageSearchProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const trimmedQuery = query.trim();

  const coverageLabel = formatCoverageTime(page?.earliest ?? 0);
  const matches = page?.hits ?? [];
  const searching = page === undefined;

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, page]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.target !== inputRef.current || matches.length === 0) {
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      onActiveIndexChange((activeIndex + 1) % matches.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      onActiveIndexChange((activeIndex - 1 + matches.length) % matches.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const target = matches[Math.max(0, activeIndex)];
      if (target) {
        onJump(target.messageId);
      }
    }
  };

  return (
    <div
      data-testid="message-search"
      role="search"
      aria-busy={searching}
      onKeyDown={handleKeyDown}
      className="message-search flex max-h-[36vh] flex-shrink-0 flex-col overflow-y-auto border-b border-border bg-surface-raised px-4 py-2"
    >
      <div className="sticky top-0 z-10 flex items-center gap-2 bg-surface-raised">
        <Search className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
        <Input
          ref={inputRef}
          data-testid="message-search-input"
          value={query}
          autoFocus
          aria-label="搜索本会话消息"
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; }}
          onBlur={() => { composing.current = false; }}
          placeholder="搜索本会话消息（↑↓ 选择，回车跳转）"
          onChange={(event) => {
            onQueryChange(event.target.value);
          }}
          className="h-7 flex-1 bg-card text-sm"
        />
        {trimmedQuery.length > 0 && page !== null && (
          <span
            data-testid="message-search-count"
            className="flex flex-shrink-0 items-center gap-1 font-mono text-2xs text-muted-foreground"
          >
            {searching ? (
              <>
                <Spinner className="size-3 text-primary" />
                <span>搜索中...</span>
              </>
            ) : (
              <>{page?.matchCount} 条匹配</>
            )}
          </span>
        )}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          data-testid="message-search-close"
          aria-label="关闭搜索"
          title="关闭搜索 (Esc)"
          onClick={onClose}
        >
          <X className="h-3 w-3" />
        </Button>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span data-testid="message-search-coverage" className="text-2xs text-muted-foreground">
          {searching ? "正在搜索本地消息..." : !page ? "本地搜索失败" :
            coverageLabel ? "本地消息最早至 " + coverageLabel :
              page.total ? "本地消息" : "当前会话还没有可搜索的消息"}
        </span>
        {page && <>
          <Separator orientation="vertical" className="h-3" />
          <span className="font-mono text-2xs text-muted-foreground">本地共 {page.total} 条</span>
        </>}
        {page === null && <Button type="button" size="xs" variant="outline" onClick={onRetry}>重试</Button>}
        {page && (page.olderCursor ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="message-search-extend"
            disabled={searchExtending || busy}
            onClick={() => {
              onExtendHistory?.();
            }}
          >
            {searchExtending ? (
              <>
                <Spinner className="size-3 text-primary" />
                <span>正在拉取更早消息...</span>
              </>
            ) : (
              <>
                <ChevronsDown className="h-3 w-3" />
                <span>继续搜索更早消息</span>
              </>
            )}
          </Button>
        ) : (
          <span data-testid="message-search-exhausted" className="text-2xs text-muted-foreground">
            暂时没有更早的消息
          </span>
        ))}
      </div>

      {searchExtendError && page?.olderCursor && (
        <div
          data-testid="message-search-error"
          role="alert"
          className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-warning-border bg-warning-surface px-2 py-1 text-2xs text-warning"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
            <span className="truncate">拉取更早消息失败: {searchExtendError}</span>
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="message-search-retry"
            disabled={searchExtending || busy}
            onClick={() => {
              onExtendHistory?.();
            }}
          >
            <RefreshCw className="h-3 w-3" />
            <span>重试</span>
          </Button>
        </div>
      )}

      {trimmedQuery.length > 0 && page !== null && (
        <ScrollArea className="mt-1.5 max-h-[min(18vh,13rem)] shrink-0 overflow-hidden rounded-lg border border-border bg-card">
          <div ref={listRef} data-testid="message-search-results" className="flex flex-col p-1">
            {searching ? (
              <span className="flex items-center justify-center gap-1.5 px-2 py-3 text-2xs text-muted-foreground">
                <Spinner className="size-3 text-primary" />
                正在搜索最新输入...
              </span>
            ) : matches.length === 0 ? (
              <span className="px-2 py-3 text-center text-2xs text-muted-foreground">
                本地消息中没有匹配项
              </span>
            ) : (
              matches.map((match, matchIndex) => {
                const snippet = buildSearchSnippet(match.text, highlightRanges(match.text, trimmedQuery));
                const isActive = matchIndex === activeIndex;
                return (
                  <Button
                    key={match.messageId}
                    type="button"
                    variant="ghost"
                    data-testid="message-search-result"
                    data-message-id={match.messageId}
                    data-active={isActive}
                    onClick={() => {
                      onActiveIndexChange(matchIndex);
                      onJump(match.messageId);
                    }}
                    className={cn(
                      "h-auto w-full flex-col items-start gap-0.5 px-2 py-1.5 text-left whitespace-normal",
                      isActive && "bg-muted"
                    )}
                  >
                    <span className="flex w-full items-center gap-1.5 font-mono text-3xs text-muted-foreground">
                      <span className="truncate font-sans">{match.sender}</span>
                      <span>·</span>
                      <span>{formatSmartTime(match.time)}</span>
                    </span>
                    <span className="line-clamp-2 w-full text-xs font-normal text-foreground">
                      <MessagePreviewText text={snippet.text} ranges={snippet.ranges} />
                    </span>
                  </Button>
                );
              })
            )}
          </div>
        </ScrollArea>
      )}
      {page && (page.previous || page.next) && (
        <div data-testid="message-search-results-limited" className="flex items-center justify-center gap-2 text-2xs">
          <Button type="button" variant="ghost" size="xs" disabled={!page.previous}
            onClick={() => onPageChange(page.previous)}>上一页</Button>
          <span>{page.offset + 1}–{page.offset + matches.length} / {page.matchCount}</span>
          <Button type="button" variant="ghost" size="xs" disabled={!page.next}
            onClick={() => onPageChange(page.next)}>下一页</Button>
        </div>
      )}
    </div>
  );
}

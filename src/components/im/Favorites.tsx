"use client";
import { useVirtualizer, type VirtualItem } from "@tanstack/react-virtual";
import { favoritePattern, matchesFavorite } from "@/client/im/favorite-search";
import { useCallback, useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Crosshair, FileText, ImageIcon, Play, Search, Users, User, X } from "lucide-react";
import type { Favorite } from "@/server/backup/favorites";
import { favoritePreview } from "@/client/im/favorite-preview";
import { FullscreenPage } from "./FullscreenPage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { backupRequest } from "../backup/api";

export const identity = (item: { key: string; id: string }) => item.key + "/" + item.id;
const filters = ["全部", "文本", "图片", "视频", "文件", "引用"];
export type Browse = {
  query: string;
  kind: string;
  anchor?: { order: string[]; index: number; top: number; offset: number; sizes: VirtualItem<string>[] };
};
export function ReturnBar({ browse, resume, end }: { browse: Browse; resume(): void; end(): void }) {
  const label = [
    browse.query.trim() && "关键词“" + browse.query.trim() + "”",
    browse.kind !== "全部" && browse.kind,
  ]
    .filter(Boolean)
    .join(" / ");
  return (
    <div className="flex shrink-0 items-center border-b border-orange-200 bg-orange-50 px-3 text-sm text-orange-800">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left"
        onClick={resume}
      >
        <ArrowLeft className="size-4 shrink-0" />
        <strong className="shrink-0">返回收藏消息</strong>
        {label && <span className="truncate opacity-80 @max-[23rem]/chat:hidden">· {label}</span>}
      </button>
      <Button aria-label="关闭收藏返回栏" size="icon-xs" variant="ghost" onClick={end}>
        <X />
      </Button>
    </div>
  );
}

function highlight(value: string, pattern: RegExp | null) {
  if (!pattern) return value;
  return value.split(pattern).map((part, index) =>
    index % 2 ? (
      <mark key={index} className="rounded-xs bg-amber-200 text-amber-950">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function Preview({ item, account, pattern }: { item: Favorite; account: string; pattern: RegExp | null }) {
  if (item.unavailable)
    return (
      <span className="text-muted-foreground">
        原消息已{item.unavailable === "deleted" ? "删除" : "撤回"}
      </span>
    );
  if (!("kind" in item)) return <span>暂时无法定位</span>;
  const cached = favoritePreview(account, item.key, item.id);
  const preview = cached?.image || item.preview;
  const seconds = cached?.seconds;
  const extra = item.kind === "文件" ? item.text : item.filename;
  const Icon =
    item.kind === "文件" ? FileText : item.kind === "图片" ? ImageIcon : item.kind === "视频" ? Play : null;
  return (
    <span className="flex min-w-0 items-center gap-1 wrap-anywhere @min-[48rem]:gap-3">
      {preview ? (
        // eslint-disable-next-line @next/next/no-img-element -- local cache only
        <img
          src={preview}
          alt={item.kind}
          loading="lazy"
          className="h-10 w-10 @min-[48rem]:h-12 @min-[48rem]:w-20 shrink-0 rounded-md object-cover"
        />
      ) : (
        Icon && <Icon className="size-7 shrink-0 text-primary" />
      )}
      <span className="min-w-0">
        <span className="line-clamp-3 wrap-anywhere whitespace-pre-wrap">
          {highlight(item.kind === "文件" ? item.filename : item.text || item.kind, pattern)}
        </span>
        {extra && item.filename !== item.text && pattern?.test(extra) && (
          <small className="line-clamp-1">{highlight(extra, pattern)}</small>
        )}
        {item.kind === "文件" && (
          <small className="text-muted-foreground">
            {item.size == null ? "本机无原件" : (item.size / 1024).toFixed(1) + " KB"}
          </small>
        )}
        {item.kind === "视频" && seconds && (
          <small>
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </small>
        )}
        {item.summary && (
          <small className="line-clamp-1 wrap-anywhere border-l-2 pl-2 text-muted-foreground">
            {highlight(item.summary, pattern)}
          </small>
        )}
      </span>
    </span>
  );
}

export function Favorites({
  account,
  name,
  browse,
  close,
  locate,
  change,
  notice,
  revision,
  updates,
}: {
  account: string;
  name: string;
  browse: Browse;
  close(): void;
  locate(item: Favorite, state: Browse, signal: AbortSignal): Promise<boolean>;
  change(key: string, id: string, active: boolean): void;
  notice: React.ReactNode;
  revision: number;
  updates: unknown;
}) {
  const [query, setQuery] = useState(browse.query);
  const [kind, setKind] = useState(browse.kind);
  const [items, setItems] = useState<Favorite[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const task = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState(browse.anchor);
  useLayoutEffect(() => () => task.current?.abort(), []);
  useEffect(() => {
    const abort = new AbortController();
    async function refresh() {
      try {
        const result = await backupRequest<Favorite[]>(account, { action: "favorites" }, abort.signal);
        if (!abort.signal.aborted) {
          setItems(result);
          setFailed(false);
        }
      } catch {
        if (!abort.signal.aborted) setFailed(true);
      }
    }
    void refresh();
    return () => abort.abort();
  }, [account, revision, retry, updates]);
  const pattern = useMemo(() => favoritePattern(query), [query]);
  const rows = useMemo(
    () =>
      items?.filter(
        (item) =>
          (kind === "全部" || ("kind" in item && item.kind === kind)) && matchesFavorite(item, pattern),
      ) ?? [],
    [items, kind, pattern],
  );
  function reset(q: string, k: string) {
    task.current?.abort();
    setPending(false);
    setError("");
    setAnchor(undefined);
    setQuery(q);
    setKind(k);
    if (list.current) list.current.scrollTop = 0;
  }
  async function open(item: Favorite, anchor: Browse["anchor"]) {
    if (pending) return;
    const request = new AbortController();
    task.current = request;
    setPending(true);
    setError("");
    const ok = await locate(item, { query, kind, anchor }, request.signal).catch(() => false);
    if (!ok && !request.signal.aborted) {
      setPending(false);
      setError(identity(item));
    }
  }
  return (
    <FullscreenPage
      open
      horizontal
      close={() => {
        task.current?.abort();
        close();
      }}
      title="收藏消息"
      navigation={
        <div className="flex items-center gap-2">
          <span className="truncate">{name}</span>
          <span>· 本机收藏</span>
          <span className="ml-auto text-xs">最近收藏的在前 · 共 {rows.length} 条</span>
        </div>
      }
    >
      <section className="@container flex min-h-0 flex-1 flex-col gap-3 px-4 pb-4 text-sm">
        <div className="flex flex-col gap-2 @min-[55rem]:flex-row">
          <div className="relative flex-1">
            <Search className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
            <Input
              autoFocus
              type="search"
              aria-label="搜索收藏"
              placeholder="搜索正文、引用、文件名、发送者或会话名称"
              className="h-9 bg-card pl-9"
              value={query}
              onChange={(e) => reset(e.target.value, kind)}
            />
          </div>
          <div className="flex flex-wrap gap-1">
            {filters.map((k) => (
              <Button
                key={k}
                variant="ghost"
                size="sm"
                aria-pressed={kind === k}
                className="aria-pressed:bg-orange-100 aria-pressed:text-orange-800"
                onClick={() => reset(query, k)}
              >
                {k}
              </Button>
            ))}
          </div>
        </div>
        {!items && !failed && <p role="status">正在读取本机收藏…</p>}
        {failed && <button onClick={() => setRetry((n) => n + 1)}>收藏加载失败 · 重试</button>}
        <div
          ref={list}
          aria-busy={pending}
          className="relative min-h-0 flex-1 scroll-pt-10 overflow-y-auto [overflow-anchor:none] rounded-lg border bg-card"
        >
          <div className={columns + " sticky top-0 z-10 bg-muted py-2 text-xs text-muted-foreground"}>
            <span>所属会话</span>
            <span>发送者 / 发送时间</span>
            <span>消息内容</span>
            <span className="col-span-2">操作</span>
          </div>
          {items && !rows.length && (
            <div className="p-8 text-center text-muted-foreground">
              {items.length || query || kind !== "全部" ? (
                <>
                  没有匹配的收藏{" "}
                  <Button variant="link" onClick={() => reset("", "全部")}>
                    清除搜索和筛选
                  </Button>
                </>
              ) : (
                "右键一条消息，选择「收藏」"
              )}
            </div>
          )}
          {items && (
            <FavoriteRows
              {...{ list, account, rows, pattern, anchor, open, error }}
              cancel={(item) => {
                task.current?.abort();
                setPending(false);
                change(item.key, item.id, false);
              }}
            />
          )}
        </div>
        {notice}
      </section>
    </FullscreenPage>
  );
}

// Both grids live inside the same scrollport, including its scrollbar gutter.
// The locate button spans the first four tracks and inherits them via subgrid.
const columns =
  "grid items-center px-2 grid-cols-[min(17%,13rem)_min(19%,10rem)_minmax(0,1fr)_2rem_3.75rem] @min-[42rem]:grid-cols-[min(18%,13rem)_min(17%,10rem)_minmax(0,1fr)_6.25rem_3.75rem] @min-[42rem]:px-4";

function FavoriteRows({
  list,
  account,
  rows,
  pattern,
  anchor,
  open,
  error,
  cancel,
}: {
  list: React.RefObject<HTMLDivElement | null>;
  account: string;
  rows: Favorite[];
  pattern: RegExp | null;
  anchor: Browse["anchor"];
  open(item: Favorite, anchor: Browse["anchor"]): void;
  error: string;
  cancel(item: Favorite): void;
}) {
  const getItemKey = useCallback((i: number) => identity(rows[i]), [rows]);
  // The virtualizer owns mutable measurements. Keep its reads local to this render.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtual = useVirtualizer<HTMLDivElement, HTMLElement, string>({
    count: rows.length,
    getScrollElement: () => list.current,
    getItemKey,
    estimateSize: () => 104,
    overscan: 5,
    initialMeasurementsCache: anchor?.sizes,
    initialOffset: anchor?.offset,
    measureElement: (element, entry) => entry?.borderBoxSize[0]?.blockSize ?? element.offsetHeight,
  });
  const visible = virtual.getVirtualItems();
  const restored = useRef(false);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !anchor || restored.current || !visible.length) return;
    // The collection may have changed while reading the original message.
    const available = new Map(rows.map((item, i) => [identity(item), i]));
    const index = [...anchor.order.slice(anchor.index), ...anchor.order.slice(0, anchor.index).reverse()]
      .map((key) => available.get(key))
      .find((i) => i !== undefined);
    if (index === undefined) return;
    const row = el.querySelector<HTMLElement>(`[data-index="${index}"]`);
    if (!row) {
      virtual.scrollToIndex(index, { align: "center" });
      return;
    }
    restored.current = true;
    el.scrollTop = row.offsetTop - anchor.top;
    row.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [anchor, list, rows, virtual, visible]);

  return (
    <div
      style={{
        paddingTop: visible[0]?.start ?? 0,
        paddingBottom: virtual.getTotalSize() - (visible.at(-1)?.end ?? 0),
      }}
    >
      {visible.map(({ index: i }) => {
        const item = rows[i];
        return (
          <article
            key={identity(item)}
            ref={virtual.measureElement}
            data-index={i}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              const row = event.currentTarget;
              const next = event.key === "ArrowDown" ? row.nextElementSibling : row.previousElementSibling;
              next?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
            }}
            data-star={identity(item)}
            className={columns + " border-b py-3 hover:bg-muted/50"}
          >
            <button
              type="button"
              disabled={!!item.unavailable}
              className="col-span-4 grid min-w-0 grid-cols-subgrid items-center text-left enabled:cursor-pointer"
              onClick={(e) =>
                open(item, {
                  order: rows.map(identity),
                  index: i,
                  top: e.currentTarget.parentElement!.offsetTop - list.current!.scrollTop,
                  offset: list.current!.scrollTop,
                  sizes: virtual.takeSnapshot(),
                })
              }
            >
              <span className="flex min-w-0 items-center gap-2 pr-2">
                <span className="hidden @min-[48rem]:flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  {item.key.startsWith("group:") ? <Users className="size-4" /> : <User className="size-4" />}
                </span>
                <span className="min-w-0">
                  <strong title={item.name} className="block truncate">
                    {highlight(item.name, pattern)}
                  </strong>
                  <small className="wrap-anywhere text-muted-foreground">
                    {item.key.startsWith("group:") ? "群聊" : "私信"}
                  </small>
                </span>
              </span>
              <span className="min-w-0 pr-2">
                <span title={item.sender} className="block truncate">
                  {highlight(item.sender, pattern)}
                </span>
                <small className="wrap-anywhere text-muted-foreground">
                  {new Date(item.sent * 1000).toLocaleString("zh-CN", {
                    year: "numeric",
                    month: "numeric",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </small>
              </span>
              <span className="min-w-0 pr-2">
                <Preview account={account} item={item} pattern={pattern} />
              </span>
              {!item.unavailable && (
                <span title="定位原消息" className="flex items-center gap-1 text-xs text-primary">
                  {error !== identity(item) && <Crosshair className="size-3.5" />}
                  <span className={error === identity(item) ? "wrap-anywhere" : "@max-[42rem]:sr-only"}>
                    {error === identity(item) ? "暂时无法定位 · 重试" : "定位原消息"}
                  </span>
                </span>
              )}
            </button>
            <button
              className="justify-self-end whitespace-nowrap text-xs text-muted-foreground hover:text-primary"
              onClick={() => cancel(item)}
            >
              取消收藏
            </button>
          </article>
        );
      })}
    </div>
  );
}

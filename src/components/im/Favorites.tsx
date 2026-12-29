"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
  anchor?: { order: string[]; index: number; top: number };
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
      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left" onClick={resume}>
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

function Preview({ item, account }: { item: Favorite; account: string }) {
  if (item.unavailable)
    return (
      <span className="text-muted-foreground">原消息已{item.unavailable === "deleted" ? "删除" : "撤回"}</span>
    );
  if (!("kind" in item)) return <span>暂时无法定位</span>;
  const cached = favoritePreview(account, item.key, item.id);
  const preview = cached?.image || item.preview;
  const seconds = cached?.seconds;
  const Icon =
    item.kind === "文件" ? FileText : item.kind === "图片" ? ImageIcon : item.kind === "视频" ? Play : null;
  return (
    <span className="flex min-w-0 items-center gap-3">
      {preview ? (
        // eslint-disable-next-line @next/next/no-img-element -- local cache only
        <img
          src={preview}
          alt={item.kind}
          loading="lazy"
          className="h-12 w-20 shrink-0 rounded-md object-cover"
        />
      ) : (
        Icon && <Icon className="size-7 shrink-0 text-primary" />
      )}
      <span className="min-w-0">
        <span className="line-clamp-3 wrap-anywhere whitespace-pre-wrap">
          {item.kind === "文件" ? item.filename : item.text || item.kind}
        </span>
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
          <small className="line-clamp-1 border-l-2 pl-2 text-muted-foreground">{item.summary}</small>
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
  const anchor = useRef(browse.anchor);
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
  const match = query.trim().toLocaleLowerCase();
  const rows =
    items?.filter(
      (item) =>
        (kind === "全部" || ("kind" in item && item.kind === kind)) &&
        [item.sender, item.name, ...("kind" in item ? [item.text, item.filename, item.summary] : [])].some(
          (s) => s?.toLocaleLowerCase().includes(match),
        ),
    ) ?? [];
  useLayoutEffect(() => {
    const a = anchor.current,
      el = list.current;
    if (!items || !a || !el) return;
    anchor.current = undefined;
    const available = new Map(
      Array.from(el.querySelectorAll<HTMLElement>("[data-star]"), (r) => [r.dataset.star, r]),
    );
    const target = [...a.order.slice(a.index), ...a.order.slice(0, a.index).reverse()]
      .map((id) => available.get(id))
      .find(Boolean);
    if (target) {
      el.scrollTop = target.offsetTop - a.top;
      const button = target.querySelector<HTMLButtonElement>("button:not(:disabled)");
      const frame = requestAnimationFrame(() => button?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(frame);
    }
  }, [items]);
  function reset(q: string, k: string) {
    task.current?.abort();
    setPending(false);
    setError("");
    anchor.current = undefined;
    setQuery(q);
    setKind(k);
    if (list.current) list.current.scrollTop = 0;
  }
  async function open(item: Favorite, index: number, el: HTMLElement) {
    if (pending) return;
    const top = el.offsetTop - list.current!.scrollTop;
    const request = new AbortController();
    task.current = request;
    setPending(true);
    setError("");
    const ok = await locate(
      item,
      { query, kind, anchor: { order: rows.map(identity), index, top } },
      request.signal,
    ).catch(() => false);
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
              placeholder="搜索正文、文件名、发送者或会话名称"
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
          className="relative min-h-0 flex-1 overflow-y-auto rounded-lg border bg-card"
        >
          <div className="sticky top-0 hidden grid-cols-[21%_21%_1fr_11rem] bg-muted px-4 py-2 text-xs text-muted-foreground @min-[55rem]:grid">
            <span>所属会话</span>
            <span>发送者 / 发送时间</span>
            <span>消息内容</span>
            <span className="text-right">操作</span>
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
          {rows.map((item, i) => (
            <article
              key={identity(item)}
              data-star={identity(item)}
              className="grid grid-cols-[minmax(0,1fr)] items-center gap-y-2 border-b px-4 py-3 last:border-0 hover:bg-muted/50 @min-[55rem]:grid-cols-[1fr_5rem]"
            >
              <button
                type="button"
                disabled={!!item.unavailable}
                className="grid min-w-0 grid-cols-2 items-center gap-y-2 text-left enabled:cursor-pointer @min-[55rem]:grid-cols-[25%_25%_1fr_6rem]"
                onClick={(e) => open(item, i, e.currentTarget.parentElement!)}
              >
                <span className="flex min-w-0 items-center gap-2 pr-2">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                    {item.key.startsWith("group:") ? <Users className="size-4" /> : <User className="size-4" />}
                  </span>
                  <span className="min-w-0">
                    <strong title={item.name} className="block truncate">
                      {item.name}
                    </strong>
                    <small className="text-muted-foreground">
                      {item.key.startsWith("group:") ? "群聊" : "私信"}
                    </small>
                  </span>
                </span>
                <span className="min-w-0 pr-2">
                  <span className="block truncate">{item.sender}</span>
                  <small className="text-muted-foreground">
                    {new Date(item.sent * 1000).toLocaleString("zh-CN", {
                      year: "numeric",
                      month: "numeric",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </small>
                </span>
                <span className="col-span-2 min-w-0 @min-[55rem]:col-span-1">
                  <Preview account={account} item={item} />
                </span>
                {!item.unavailable && (
                  <span className="col-span-2 flex items-center gap-1 text-xs text-primary @min-[55rem]:col-span-1 @min-[55rem]:justify-end">
                    <Crosshair className="size-3.5" />
                    {error === identity(item) ? "暂时无法定位 · 重试" : "定位原消息"}
                  </span>
                )}
              </button>
              <button
                className="justify-self-end text-xs text-muted-foreground hover:text-primary"
                onClick={() => {
                  task.current?.abort();
                  setPending(false);
                  change(item.key, item.id, false);
                }}
              >
                取消收藏
              </button>
            </article>
          ))}
        </div>
        {notice}
      </section>
    </FullscreenPage>
  );
}

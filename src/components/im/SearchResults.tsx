import { useEffect, useState } from "react";
import { FileText, ImageIcon, Play } from "lucide-react";
import { favoritePreview } from "@/client/im/favorite-preview";
import { galleryGroup } from "@/domain/im/search-calendar";
import { highlightRanges } from "@/domain/im/search";
import type { ConversationSearchPage } from "@/types/api";
import { cn, formatSmartTime } from "@/lib/utils";
import { MessagePreviewText } from "./MessageInlineText";
import { buildSearchSnippet } from "./message-presentation";

type Hit = ConversationSearchPage["hits"][number];
function duration(seconds: number) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    (seconds >= 3600 ? Math.floor(seconds / 3600) + ":" : "") +
    pad(Math.floor(seconds / 60) % 60) +
    ":" +
    pad(seconds % 60)
  );
}
export function Gallery({
  account,
  conversation,
  hits,
  jump,
  active,
}: {
  account: string;
  conversation: string;
  hits: Hit[];
  jump: (i: number) => void;
  active: number;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const timer = window.setTimeout(() => setNow(new Date()), Math.max(1, next.getTime() - Date.now()));
    return () => window.clearTimeout(timer);
  }, [now]);
  const groups = new Map<string, number[]>();
  hits.forEach((hit, i) => {
    const group = galleryGroup(hit.time, now);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(i);
  });
  return Array.from(groups, ([name, indices]) => (
    <div key={name}>
      <h3 className="my-2 text-sm font-semibold">{name}</h3>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(4.5rem,24%),1fr))] gap-1">
        {indices.map((i) => {
          const hit = hits[i];
          const cached = favoritePreview(account, conversation, hit.messageId);
          const src = hit.preview ?? cached?.image;
          const video = hit.media === "video";
          return (
            <button
              key={hit.messageId}
              data-testid="message-search-result"
              data-active={i === active}
              aria-label={(video ? "视频" : "图片") + " " + formatSmartTime(hit.time)}
              onClick={() => jump(i)}
              className={cn(
                "relative grid aspect-square place-items-center overflow-hidden rounded-lg bg-muted",
                i === active && "ring-2 ring-primary",
              )}
            >
              <span className="grid justify-items-center gap-1 text-3xs text-muted-foreground">
                <ImageIcon className="size-4" />
                {src ? "预览不可用" : "未缓存"}
              </span>
              {src && (
                // eslint-disable-next-line @next/next/no-img-element -- decoded local preview or account-scoped backup
                <img
                  loading="lazy"
                  alt=""
                  key={src}
                  className="absolute inset-0 size-full bg-muted object-cover"
                  src={src}
                  onError={(e) => {
                    e.currentTarget.hidden = true;
                  }}
                />
              )}
              {video && (
                <span className="absolute bottom-1 left-1 flex items-center gap-1 rounded bg-black/70 px-1 text-2xs text-white">
                  <Play className="size-3" />
                  {cached?.seconds ? duration(cached.seconds) : null}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  ));
}

export function ResultRow({
  hit,
  query,
  file,
  active,
  onClick,
}: {
  hit: Hit;
  query: string;
  file: boolean;
  active: boolean;
  onClick: () => void;
}) {
  const text = file ? hit.filename || "文件名未知" : hit.text || "查看原消息";
  const snippet = buildSearchSnippet(text, highlightRanges(text, query));
  const bytes = hit.bytes;
  return (
    <button
      type="button"
      data-testid="message-search-result"
      data-message-id={hit.messageId}
      data-active={active}
      onClick={onClick}
      title={file ? text : undefined}
      className={cn(
        "flex w-full items-center gap-2 border-b p-2 text-left hover:bg-muted",
        active && "rounded-lg border border-bubble-self-border bg-bubble-self",
      )}
    >
      {file && <FileText className="size-5 shrink-0 text-muted-foreground" />}
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 break-all text-sm">
          <MessagePreviewText text={snippet.text} ranges={snippet.ranges} />
        </div>
        {file && hit.alternate && <p className="truncate text-2xs text-muted-foreground">{hit.alternate}</p>}
        <div className="mt-1 flex items-center gap-2 text-2xs text-muted-foreground">
          <span className="truncate">{hit.sender}</span>
          {file && (
            <span className="shrink-0">
              {bytes == null ? "大小未知" : bytes < 1024 ? bytes + " B" : (bytes / 1024).toFixed(1) + " KB"}
            </span>
          )}
          <time className="ml-auto shrink-0">{formatSmartTime(hit.time)}</time>
        </div>
      </div>
    </button>
  );
}

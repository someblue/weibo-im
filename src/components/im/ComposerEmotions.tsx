"use client";

import { useRef, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { ChevronLeft, ChevronRight, Smile } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import catalog from "@/domain/im/weibo-emotions.json";
import { getWeiboEmotionUrl } from "@/domain/im/weibo-emotions";

const common = ["微笑", "嘻嘻", "哈哈", "爱你", "偷笑", "可爱", "太开心", "笑cry",
  "允悲", "doge", "吃瓜", "思考", "泪", "赞", "鼓掌", "心"] satisfies (keyof typeof catalog)[];
const names = [...new Set([...common, ...Object.keys(catalog)])];
const pageSize = 32;

export function ComposerEmotions({ onSelect, disabled }: {
  onSelect: (token: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const selected = useRef(false);
  const term = query.trim().replace(/^\[|\]$/g, "").toLowerCase();
  const matches = term ? names.filter(name => name.toLowerCase().includes(term)) : names;
  const pageCount = Math.ceil(matches.length / pageSize);

  function choose(name: string) {
    selected.current = true;
    setOpen(false);
    onSelect(`[${name}]`);
  }

  return (
    <Popover.Root open={open} onOpenChange={next => {
      if (next) {
        selected.current = false;
        setQuery("");
        setPage(0);
      }
      setOpen(next);
    }}>
      <Popover.Trigger type="button" aria-label="表情" title="表情" disabled={disabled}
        className={buttonVariants({ variant: "ghost", size: "icon-sm" })}>
        <Smile />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="start" sideOffset={6} className="z-50">
          <Popover.Popup aria-label="选择表情" finalFocus={() => !selected.current}
            className="flex max-h-(--available-height) w-72 max-w-(--available-width) flex-col gap-2 rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-lg">
            <Input aria-label="搜索表情" placeholder="搜索表情" value={query} onChange={event => {
              setQuery(event.target.value);
              setPage(0);
            }} onKeyDown={event => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                event.preventDefault();
                if (matches[page * pageSize]) choose(matches[page * pageSize]);
              }
            }} />
            {matches.length === 0 ? (
              <p role="status" className="py-6 text-center text-sm text-muted-foreground">没有找到表情</p>
            ) : (
              <div className="grid min-h-0 grid-cols-8 gap-0.5 overflow-y-auto">
                {matches.slice(page * pageSize, (page + 1) * pageSize).map(name => {
                  const token = `[${name}]`;
                  const url = getWeiboEmotionUrl(name)!;
                  return (
                    <button type="button" key={name} aria-label={token} title={token} onClick={() => choose(name)}
                      className="grid aspect-square place-items-center rounded-md hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring">
                      {/* eslint-disable-next-line @next/next/no-img-element -- same CDN proxy as inline message emotions */}
                      <img src={`/api/avatar?url=${encodeURIComponent(url)}`} alt={name}
                        loading="lazy" decoding="async" className="size-6 object-contain text-2xs" />
                    </button>
                  );
                })}
              </div>
            )}
            {pageCount > 1 && (
              <div className="flex items-center justify-between border-t border-border pt-1">
                <Button type="button" variant="ghost" size="icon-xs" aria-label="上一页表情" disabled={!page} onClick={() => setPage(page - 1)}>
                  <ChevronLeft />
                </Button>
                <span aria-live="polite" className="font-mono text-xs text-muted-foreground">{page + 1} / {pageCount}</span>
                <Button type="button" variant="ghost" size="icon-xs" aria-label="下一页表情" disabled={page + 1 >= pageCount} onClick={() => setPage(page + 1)}>
                  <ChevronRight />
                </Button>
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

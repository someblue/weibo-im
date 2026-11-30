"use client";

import { useState } from "react";
import { getWeiboEmotionUrl } from "@/domain/im/weibo-emotions";
import { cn } from "@/lib/utils";
import type { WeiboReaction } from "@/types/im";

function Reaction({ name, count, selected }: WeiboReaction) {
  const url = getWeiboEmotionUrl(name);
  const [imageFailed, setImageFailed] = useState(false);
  return (
    <li
      aria-label={`${name} × ${count}`}
      className={cn("inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs tabular-nums",
        selected ? "border-primary/40 bg-accent text-accent-foreground" : "border-border bg-secondary text-secondary-foreground")}
    >
      {url && !imageFailed ? (
        // eslint-disable-next-line @next/next/no-img-element -- official public expression via the image proxy.
        <img
          src={`/api/avatar?url=${encodeURIComponent(url)}`}
          alt={name}
          width={16}
          height={16}
          loading="lazy"
          onError={() => setImageFailed(true)}
        />
      ) : <span>{name}</span>}
      <span>{count}</span>
    </li>
  );
}

export function MessageReactions({ reactions }: { reactions: WeiboReaction[] }) {
  return (
    <ul aria-label="表情回应" data-slot="message-reactions" className="mt-1 flex flex-wrap gap-1">
      {reactions.map(reaction => <Reaction key={reaction.name} {...reaction} />)}
    </ul>
  );
}

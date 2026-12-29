"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { reactionChoices } from "@/client/im/transport";
import { configuredReactions, supportsReactionPicker, type ReactToMessage } from "@/domain/im/group-reactions";
import { getMessageId } from "@/domain/im/message";
import { getWeiboEmotionUrl } from "@/domain/im/weibo-emotions";
import { cn } from "@/lib/utils";
import type { WeiboMessage, WeiboReaction } from "@/types/im";

const shortcut = ["good"];
const Choices = createContext(shortcut);

export function ReactionChoices({ account, children }: { account?: string; children: React.ReactNode }) {
  const [choices, setChoices] = useState(shortcut);
  useEffect(() => {
    if (!account) return;
    const controller = new AbortController();
    reactionChoices(account, controller.signal).then(names => {
      if (!controller.signal.aborted) setChoices(configuredReactions(names));
    }).catch(() => {}); // The original shortcut still works without a menu configuration.
    return () => controller.abort();
  }, [account]);
  return <Choices value={choices}>{children}</Choices>;
}

// Loading account choices must not rerender the entire history window.
export function useReactionNames(actions: ReactionActions) {
  const choices = useContext(Choices);
  return actions.canPick ? choices : shortcut;
}

export function useReactions(message: WeiboMessage, send?: ReactToMessage) {
  const reactions = message.reactions ?? [];
  const [pending, setPending] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  async function submit(name: string, selected: boolean | null) {
    if (!send || pending.includes(name)) return;
    setPending(items => [...items, name]);
    try {
      await send(getMessageId(message), selected, name);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setPending(items => items.filter(item => item !== name));
    }
  }
  return {
    canPick: supportsReactionPicker(message), reactions, pending, failed,
    toggle: (name: string) => submit(name, !reactions.some(item => item.name === name && item.selected)),
    refresh: () => submit("", null),
  };
}

export type ReactionActions = ReturnType<typeof useReactions>;

export function ReactionIcon({ name, large = false }: { name: string; large?: boolean }) {
  const url = getWeiboEmotionUrl(name);
  const [failed, setFailed] = useState(false);
  if (!url || failed) return <span className="wrap-anywhere">{name}</span>;
  // eslint-disable-next-line @next/next/no-img-element -- official public expression via the image proxy.
  return <img src={`/api/avatar?url=${encodeURIComponent(url)}`} alt={name}
    className={large ? "size-6" : "size-4"} onError={() => setFailed(true)} />;
}

export function reactionLabel(name: string, reaction?: WeiboReaction) {
  const label = name === "good" ? "赞（快捷点赞）" : name;
  return `${reaction?.selected ? "取消我的" : "添加"}${label}，${reaction?.count ?? 0} 次`;
}

export const selectedStyle = "border-orange-500 bg-orange-100 text-orange-950 dark:bg-orange-950 dark:text-orange-100";

export function MessageReactions({ actions, readOnly }: { actions: ReactionActions; readOnly: boolean }) {
  const { reactions, pending, toggle } = actions;
  const names = useReactionNames(actions);
  return (
    <ul aria-label="表情回应" data-slot="message-reactions" className="mt-1 flex flex-wrap gap-1">
      {reactions.map(item => {
        const { name, count, selected } = item;
        const contents = <><ReactionIcon name={name} /><span>{count}</span></>;
        const style = cn("inline-flex max-w-full items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs tabular-nums",
          selected ? selectedStyle : "border-border bg-secondary text-secondary-foreground");
        return <li key={name} className="max-w-full" aria-label={`${name} × ${count}`}>
          {!readOnly && names.includes(name)
            ? <button className={style} type="button" aria-label={reactionLabel(name, item)}
              aria-pressed={Boolean(selected)} disabled={pending.includes(name)} onClick={() => toggle(name)}>{contents}</button>
            : <span className={style}>{contents}</span>}
        </li>;
      })}
    </ul>
  );
}

"use client";

import React, { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import { buildMessageBody } from "@/domain/im/message-body";
import { getMessageSenderAvatar, getMessageSenderName } from "@/domain/im/message";
import type { MessageKind } from "@/domain/im/message-kind";
import { cn, formatSmartTime } from "@/lib/utils";
import type { WeiboMessage } from "@/types/im";
import { MessageSegments } from "./MessageSegments";
import { WeiboAvatar } from "./WeiboAvatar";

/**
 * One row of the conversation stream.
 *
 * The kind decides the shape of the row, and it is decided once, upstream, by the classifier
 * (ADR-0004 §I): a platform notice is a centred hint, a recall is a bubble carrying the tombstone
 * badge and whatever body was archived before the recall, and everything else is an ordinary
 * bubble. Nothing here re-derives a kind from `sub_type` or from the body text, and nothing here
 * drops a message because of a word it contains.
 */

const DEFAULT_SELF_AVATAR =
  "https://tvax1.sinaimg.cn/default/images/default_avatar_male_50.gif";

export interface MessagePresentation {
  /** The one kind this message has; the pane resolves it so grouping can read it too. */
  kind: MessageKind;
  /** `message-<id>`, pinned by the acceptance suite. */
  testId: string;
  /** DOM id, so a search result can scroll a row that is far outside the viewport into view. */
  domId: string;
  isSelf: boolean;
  isMentioned: boolean;
  /** Same sender, same minute as the row above: the avatar and the sender line are suppressed. */
  isGroupContinued: boolean;
  /** Momentarily tinted because a search result just jumped here. */
  isFlashed: boolean;
}

export interface CurrentUserSummary {
  name?: string;
  screen_name?: string;
  avatar?: string;
}

interface MessageNoticeProps {
  message: WeiboMessage;
  presentation: MessagePresentation;
  highlightQuery?: string;
}

function isSamePresentation(left: MessagePresentation, right: MessagePresentation): boolean {
  return left.kind === right.kind &&
    left.testId === right.testId &&
    left.domId === right.domId &&
    left.isSelf === right.isSelf &&
    left.isMentioned === right.isMentioned &&
    left.isGroupContinued === right.isGroupContinued &&
    left.isFlashed === right.isFlashed;
}

function ignoreOpenedNoticeImage() {
  // A notice never carries an openable image; the viewer stays out of this row.
}

/**
 * A platform notice or a join notice: one centred line, no bubble, no avatar, and in particular no
 * recall badge. The anti-fraud tip that started this work is exactly this row.
 */
export const MessageNotice = React.memo(function MessageNotice({
  message,
  presentation,
  highlightQuery,
}: MessageNoticeProps) {
  const segments = useMemo(() => buildMessageBody(message), [message]);

  return (
    <div
      data-testid={presentation.testId}
      data-message-kind={presentation.kind}
      id={presentation.domId}
      className="my-2 flex justify-center select-none"
    >
      {/* A block wrapper, not a `<span>`: a body segment renders as a `<p>`, which is flow content. */}
      <div
        className={cn(
          "max-w-[80%] rounded-full bg-notice px-3 py-0.5 text-center text-xs text-notice-foreground transition-colors duration-500",
          presentation.isFlashed && "bg-highlight text-highlight-foreground"
        )}
      >
        <MessageSegments
          segments={segments}
          highlightQuery={highlightQuery}
          onOpenImage={ignoreOpenedNoticeImage}
        />
      </div>
    </div>
  );
}, (previous, next) =>
  previous.message === next.message &&
  previous.highlightQuery === next.highlightQuery &&
  isSamePresentation(previous.presentation, next.presentation));

interface MessageBubbleProps {
  message: WeiboMessage;
  presentation: MessagePresentation;
  currentUser?: CurrentUserSummary | null;
  highlightQuery?: string;
  onOpenImage: (url: string) => void;
}

export const MessageBubble = React.memo(function MessageBubble({
  message,
  presentation,
  currentUser,
  highlightQuery,
  onOpenImage,
}: MessageBubbleProps) {
  const segments = useMemo(() => buildMessageBody(message), [message]);
  const { isSelf, isMentioned, isGroupContinued, isFlashed } = presentation;
  const isRecalled = presentation.kind === "recalled";
  const timeLabel = formatSmartTime(message.time || message.created_at);
  const senderName = getMessageSenderName(message) || "群成员";

  return (
    <div
      data-testid={presentation.testId}
      data-message-kind={presentation.kind}
      id={presentation.domId}
      className={cn(
        "group flex max-w-[85%] items-start gap-2.5 sm:max-w-[75%]",
        isGroupContinued ? "mt-1" : "mt-3",
        isSelf ? "ml-auto flex-row-reverse" : "mr-auto"
      )}
    >
      {isGroupContinued ? (
        <div className="flex w-8 flex-shrink-0 items-center justify-center">
          <span className="font-mono text-3xs text-muted-foreground opacity-0 transition-opacity select-none group-hover:opacity-100">
            {timeLabel}
          </span>
        </div>
      ) : (
        <WeiboAvatar
          src={
            isSelf
              ? currentUser?.avatar || DEFAULT_SELF_AVATAR
              : getMessageSenderAvatar(message)
          }
          name={isSelf ? currentUser?.name || "我" : senderName}
          size="sm"
          className="mt-0.5"
        />
      )}

      <div className="flex min-w-0 flex-col">
        {!isSelf && !isGroupContinued && (
          <div className="mb-1 flex items-center gap-1.5 px-1">
            <span className="text-xs font-semibold text-foreground">{senderName}</span>
            <span className="font-mono text-2xs text-muted-foreground">{timeLabel}</span>
          </div>
        )}

        <div
          data-slot="message-bubble"
          className={cn(
            "rounded-2xl border px-3.5 py-2 text-sm leading-relaxed break-words shadow-2xs transition-colors duration-500",
            isSelf
              ? "rounded-tr-xs border-bubble-self-border bg-bubble-self text-foreground"
              : isMentioned
                ? "rounded-tl-xs border-bubble-mention-border bg-bubble-mention text-foreground ring-1 ring-bubble-mention-border/40"
                : isRecalled
                  ? "rounded-tl-xs border-bubble-recalled-border bg-bubble-recalled text-secondary-foreground"
                  : "rounded-tl-xs border-border bg-card text-foreground",
            // The jump flash: a tint that is repainted away by the transition above once the pane
            // clears the flag, so the row announces itself and then settles back.
            isFlashed && "border-highlight bg-highlight text-highlight-foreground ring-2 ring-highlight"
          )}
        >
          {isMentioned && (
            <div className="mb-0.5 flex items-center gap-1 text-2xs font-bold text-accent-foreground">
              <span>@提到你</span>
            </div>
          )}

          {isRecalled && (
            <div className="mb-1 flex items-center gap-1">
              <Badge
                variant="destructive"
                className="h-auto px-1.5 py-0 text-3xs font-bold select-none"
              >
                已撤回
              </Badge>
              <span className="text-2xs text-destructive/80">(历史存档内容)</span>
            </div>
          )}

          <MessageSegments
            segments={segments}
            highlightQuery={highlightQuery}
            onOpenImage={onOpenImage}
          />
        </div>
      </div>
    </div>
  );
}, (previous, next) =>
  previous.message === next.message &&
  previous.highlightQuery === next.highlightQuery &&
  previous.onOpenImage === next.onOpenImage &&
  previous.currentUser?.name === next.currentUser?.name &&
  previous.currentUser?.screen_name === next.currentUser?.screen_name &&
  previous.currentUser?.avatar === next.currentUser?.avatar &&
  isSamePresentation(previous.presentation, next.presentation));

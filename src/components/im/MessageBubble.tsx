"use client";

import React, { useMemo } from "react";
import { canRecall, editableOriginal, type RecallStatus } from "@/domain/im/recall";
import { RecallFeedback } from "./RecallFeedback";
import { Reply } from "lucide-react";
import { Button } from "@/components/ui/button";
import { buildMessageBody, messageBodyPlainText } from "@/domain/im/message-body";
import { TextActionMenu } from "./TextActionMenu";
import { ContextMenu } from "@base-ui/react/context-menu";
import { Star } from "lucide-react";
import { FavoriteAction, ReactionAction, menuItemStyle } from "./MessageActionMenu";
import { getMessageId, getMessageSenderAvatar, getMessageSenderName, getRecallNotice } from "@/domain/im/message";
import type { ReactToMessage } from "@/domain/im/group-reactions";
import type { MessageKind } from "@/domain/im/message-kind";
import { highlightRanges } from "@/domain/im/search";
import { cn, formatSmartTime } from "@/lib/utils";
import type { WeiboMessage } from "@/types/im";
import { HighlightedText, MessagePreviewText } from "./MessageInlineText";
import { isDesktopApp } from "@/client/desktop/login";
import { VERSION_QUESTION } from "@/domain/im/support";
import { SupportVersionCard } from "./SupportVersionCard";
import { MessageSegments } from "./MessageSegments";
import { ReactionPicker, ReactionSubmenu } from "./ReactionPicker";
import { MessageReactions, useReactions } from "./MessageReactions";
import { WeiboAvatar } from "./WeiboAvatar";

/**
 * One row of the conversation stream.
 *
 * The kind decides the shape of the row, and it is decided once, upstream, by the classifier
 * (ADR-0004 §I): platform notices and withdrawals without a local original are centred hints.
 * Archived messages use the same body and layout as ordinary chat.
 * Nothing here re-derives a kind from `sub_type` or from the body text, and nothing here
 * drops a message because of a word it contains.
 */

export interface MessagePresentation {
  /** The one kind this message has; the pane resolves it so grouping can read it too. */
  kind: MessageKind;
  /** `message-<id>`, pinned by the acceptance suite. */
  testId: string;
  /** DOM id, so a search result can scroll a row that is far outside the viewport into view. */
  domId: string;
  isSelf: boolean;
  isMentioned: boolean;
  /**
   * This row continues the run above it — same sender, same calendar day, nothing (a notice, the
   * unread divider, a day separator) in between. The avatar and the sender line are drawn once per
   * run, on its first row; every later row keeps only its own timestamp.
   */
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
      className="my-2 flex justify-center select-text"
    >
      {/* A block wrapper, not a `<span>`: a body segment renders as a `<p>`, which is flow content. */}
      <div
        className={cn(
          "max-w-[80%] rounded-full bg-notice px-3 py-0.5 text-center text-xs text-notice-foreground transition-colors duration-500",
          presentation.isFlashed && "bg-highlight text-highlight-foreground"
        )}
      >
        <MessageSegments
          offlineFiles={message.offlineAttachments}
          messageId={getMessageId(message)}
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
  supportAccount?: string;
  onReply: (message: WeiboMessage) => void;
  saved?: boolean;
  conversationKey:string;
  changeFavorite?: (key:string,id:string,active:boolean)=>void;
  onLike?: ReactToMessage;
  onRecall: (id: string, refresh: boolean) => void;
  recallStatus?: RecallStatus;
  onOpenQuote: (reply: WeiboMessage, keyboardSource?: HTMLButtonElement) => void;
  quoteFeedback?: React.ReactNode;
  message: WeiboMessage;
  knownMentionNames?: readonly string[];
  presentation: MessagePresentation;
  currentUser?: CurrentUserSummary | null;
  highlightQuery?: string;
  onOpenImage: (messageId: string) => void;
}

export const MessageBubble = React.memo(function MessageBubble({
  supportAccount, recallStatus, onRecall, saved, conversationKey, changeFavorite, onReply, onLike, onOpenQuote, quoteFeedback,
  message,
  knownMentionNames,
  presentation,
  currentUser,
  highlightQuery,
  onOpenImage,
}: MessageBubbleProps) {
  const segments = useMemo(() => buildMessageBody(message, knownMentionNames), [message, knownMentionNames]);
  const { isSelf, isMentioned, isGroupContinued, isFlashed } = presentation;
  const recalled = presentation.kind === "recalled";
  const actions = useReactions(conversationKey, message, recalled ? undefined : onLike);
  if (recalled && !message.hasRecallArchive) {
    const notice = getRecallNotice(message) ?? "一条消息已撤回";
    const label = <HighlightedText text={notice} ranges={highlightRanges(notice, highlightQuery || "")} />;
    return (
      <div data-testid={presentation.testId} data-message-kind="recalled" id={presentation.domId}
        className="my-2 flex justify-center">
        <div className={cn("max-w-[80%] rounded-xl bg-notice px-3 py-0.5 text-xs text-notice-foreground",
          isFlashed && "bg-highlight text-highlight-foreground")}>
          {label}{saved && <span className="ml-2 text-primary">★ 已收藏</span>}
        </div>
      </div>
    );
  }
  const rawTime = message.time || message.created_at;
  // `formatSmartTime` and not a bare clock: a message from another day has to say which day, the
  // same way it did before the timestamp moved into the corner. Today's rows stay at `17:28`.
  const timeLabel = formatSmartTime(rawTime);
  const senderName = getMessageSenderName(message) || "群成员";

  /*
   * The clock rides in the bottom-right corner of the bubble, on every row.
   *
   * When the body ends in text it is floated into that last paragraph, so a short message keeps
   * the clock on its own line and a long one gets it tucked under the final words — either way it
   * costs no extra row. A body that ends in an image or a card has no paragraph to join, so it
   * falls back to a right-aligned line of its own.
   */
  const endsInText = segments.length > 0 && segments[segments.length - 1].kind === "text";
  const timestamp = timeLabel ? (
    <span
      data-slot="message-time"
      className={cn(
        "font-mono text-3xs text-muted-foreground select-none",
        endsInText ? "float-right ml-2 translate-y-1" : "mt-0.5 block text-right"
      )}
    >
      {timeLabel}
    </span>
  ) : null;

  const bodyText = messageBodyPlainText(segments);
  const mixedMedia = segments.some(segment => segment.kind !== "text" && segment.kind !== "link-card");
  const bubble = (
    <div
      data-slot="message-bubble"
      {...(mixedMedia && { tabIndex: -1 })}
      className={cn(
        "min-w-0 rounded-2xl border px-3 py-1.5 text-sm leading-relaxed wrap-anywhere shadow-2xs transition-colors duration-500",
        isSelf
          ? "rounded-tr-xs border-bubble-self-border bg-bubble-self text-foreground"
          : isMentioned
            ? "rounded-tl-xs border-bubble-mention-border bg-bubble-mention text-foreground ring-1 ring-bubble-mention-border/40"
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

      <MessageSegments
        offlineFiles={message.offlineAttachments}
        messageId={getMessageId(message)}
        textMenu={mixedMedia ? bodyText : undefined}
        segments={segments}
        highlightQuery={highlightQuery}
        onOpenImage={onOpenImage}
        trailing={endsInText ? timestamp : undefined}
      />
      {!endsInText && timestamp}
    </div>
  );

  return (
    <ReactionAction value={actions.canPick ? <ReactionSubmenu actions={actions} /> : null}>
    <FavoriteAction value={changeFavorite && (!recalled || saved) ? {saved:!!saved, toggle:()=>changeFavorite(conversationKey,getMessageId(message),!saved)}:null}>
    <div
      data-testid={presentation.testId}
      data-message-kind={presentation.kind}
      id={presentation.domId}
      className={cn(
        // Wider than the old 85/75 split: a long paragraph used to stop well short of the pane and
        // leave a column of unused paper down the right-hand side.
        "group flex max-w-[92%] items-start gap-2 sm:max-w-[88%]",
        isGroupContinued ? "mt-0.5" : "mt-2.5",
        isSelf ? "ml-auto flex-row-reverse" : "mr-auto"
      )}
    >
      {isGroupContinued ? (
        // A spacer, not a hover-revealed clock: the clock is in the bubble now, and the column has
        // to stay reserved so a continued row lines up with the first row of its run.
        <div className="w-8 flex-shrink-0" aria-hidden />
      ) : (
        <WeiboAvatar
          src={
            isSelf
              ? currentUser?.avatar || getMessageSenderAvatar(message)
              : getMessageSenderAvatar(message)
          }
          name={isSelf ? currentUser?.screen_name || currentUser?.name || "我" : senderName}
          size="sm"
          className="mt-0.5"
        />
      )}

      <div className="flex min-w-0 flex-col">
        {(saved || (!isSelf && !isGroupContinued)) && (
          <div className="mb-0.5 flex items-center gap-1.5 px-1">
            <span title={senderName} className="truncate text-xs font-semibold text-foreground">{isSelf ? "我" : senderName}</span>
            {saved && <span className="flex shrink-0 items-center gap-1 text-xs text-primary"><Star className="size-3 fill-current"/>已收藏</span>}
          </div>
        )}

        <div className={recalled ? "flex min-w-0 items-center gap-1.5" : "contents"}>
          {mixedMedia ? bubble : <TextActionMenu trigger={bubble} text={bodyText}>
            {!recalled && canRecall(message) && (!recallStatus || recallStatus.state === "rejected") &&
              <ContextMenu.Item className={menuItemStyle} onClick={() => onRecall(getMessageId(message), false)}>
                撤回
              </ContextMenu.Item>}
            {!bodyText && !recalled && <ContextMenu.Item className={menuItemStyle} onClick={() => onReply(message)}>引用回复</ContextMenu.Item>}
          </TextActionMenu>}
          {recalled && <div className="shrink-0 text-right text-2xs text-muted-foreground">
            <span>已撤回</span>
            <RecallFeedback original={editableOriginal(message)} />
          </div>}
        </div>
        {!recalled && recallStatus && <RecallFeedback status={recallStatus} refresh={() => onRecall(getMessageId(message), true)} />}
        {message.quote && <button type="button" data-slot="message-quote" title="定位原消息"
          onClick={event => onOpenQuote(message, event.detail === 0 ? event.currentTarget : undefined)}
          className="mt-1 max-w-full cursor-pointer wrap-anywhere rounded-md border-l-2 border-border bg-muted px-2 py-1 text-left text-xs text-muted-foreground hover:border-primary hover:text-foreground focus-visible:outline-ring">
          <span className="line-clamp-2">{message.quote.sender && message.quote.sender + "："}<MessagePreviewText text={message.quote.text} /></span>
        </button>}
        {quoteFeedback}
        {supportAccount && presentation.kind === "chat" && !isSelf && isDesktopApp() &&
          conversationKey.startsWith("group:") && bodyText.includes(VERSION_QUESTION) &&
          <SupportVersionCard key={JSON.stringify([supportAccount, conversationKey, getMessageId(message), currentUser?.screen_name || currentUser?.name])}
            accountId={supportAccount} conversationKey={conversationKey as `group:${string}`} askMid={getMessageId(message)} />}
        {onLike && !!actions.reactions.length && <MessageReactions actions={actions} />}
        {actions.failed && actions.canPick && <span role="alert" className="text-xs text-destructive">回应未确认
          <button type="button" className="ml-1 underline" disabled={actions.pending.length > 0} onClick={actions.refresh}>刷新</button>
        </span>}
      </div>
      {!recalled && <div className="sticky top-2 bottom-2 flex shrink-0 self-center items-center gap-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 has-aria-expanded:opacity-100 [@media(hover:none)]:opacity-100">
        <Button type="button" variant="ghost" size="icon-xs" title="引用回复" aria-label="引用回复" onClick={() => onReply(message)}><Reply /></Button>
        {actions.canPick && <ReactionPicker actions={actions} />}
      </div>}
    </div>
    </FavoriteAction>
    </ReactionAction>
  );
}, (previous, next) =>
  previous.supportAccount === next.supportAccount && previous.saved === next.saved && previous.changeFavorite === next.changeFavorite && previous.conversationKey === next.conversationKey &&
  previous.onRecall === next.onRecall && previous.recallStatus === next.recallStatus &&
  previous.message === next.message && previous.quoteFeedback === next.quoteFeedback &&
  previous.onReply === next.onReply && previous.onLike === next.onLike && previous.onOpenQuote === next.onOpenQuote &&
  previous.highlightQuery === next.highlightQuery &&
  previous.onOpenImage === next.onOpenImage &&
  previous.knownMentionNames === next.knownMentionNames &&
  previous.currentUser?.name === next.currentUser?.name &&
  previous.currentUser?.screen_name === next.currentUser?.screen_name &&
  previous.currentUser?.avatar === next.currentUser?.avatar &&
  isSamePresentation(previous.presentation, next.presentation));

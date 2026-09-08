import { WeiboMessage } from "@/types/im";
import { classifyMessage } from "./message-kind";

export function getMessageId(message: WeiboMessage): string {
  if (message.id !== undefined && message.id !== null) {
    return String(message.id);
  }
  if (message.mid !== undefined && message.mid !== null) {
    return String(message.mid);
  }
  return "";
}

export function getMessageTimestamp(message: WeiboMessage): number {
  if (typeof message.time === "number" && !isNaN(message.time)) {
    return message.time;
  }
  if (message.created_at) {
    const parsedTime = Math.floor(new Date(message.created_at).getTime() / 1000);
    if (!isNaN(parsedTime) && parsedTime > 0) {
      return parsedTime;
    }
  }
  return 0;
}

/** Upstream aliases are interpreted once here; presentation and CLI layers consume one contract. */
export function getMessageSenderId(message: WeiboMessage): string | null {
  const value = message.sender_id ?? message.from_uid ?? message.from_user?.id ?? message.sender?.id;
  return value === undefined || value === null ? null : String(value);
}

export function getMessageSenderName(message: WeiboMessage): string {
  return (
    message.sender_screen_name ||
    message.from_user?.screen_name ||
    message.from_user?.name ||
    message.sender?.screen_name ||
    message.sender?.name ||
    ""
  );
}

export function getMessageSenderAvatar(message: WeiboMessage): string | undefined {
  return (
    message.from_user?.avatar_large ||
    message.from_user?.profile_image_url ||
    message.sender?.avatar_large ||
    message.sender?.profile_image_url ||
    undefined
  );
}

/**
 * Kept as a named predicate for the CLI and the render layer, but it no longer owns any rule of
 * its own: recall is one branch of the single classifier (ADR-0004 §I). In particular a system
 * notice is never a recall, whatever `sub_type` it carries.
 */
export function isMessageRecalled(message: WeiboMessage): boolean {
  return classifyMessage(message) === "recalled";
}

export function isMessageMention(message: WeiboMessage, selfScreenName?: string): boolean {
  if (message.group_chat_xinfo?.at === 1) {
    return true;
  }
  if (selfScreenName && selfScreenName.trim().length > 0) {
    const mentionPattern = "@" + selfScreenName.trim();
    const bodyText = message.text || message.content || "";
    if (bodyText.includes(mentionPattern)) {
      return true;
    }
  }
  return false;
}

/** A deliberate first step before dynamic-height virtualization: cap mounted message rows. */
export const MESSAGE_RENDER_WINDOW_SIZE = 240;

export interface BoundedMessageWindow {
  start: number;
  end: number;
  messages: WeiboMessage[];
}

/**
 * Returns an oldest-first slice ending at a stable message identity.
 *
 * Keeping the end as an id rather than an array index makes a window stay on the same records when
 * an older history page is prepended. Callers can move the end id for search jumps or for an
 * explicit "back to latest" action without changing the controller's complete loaded corpus.
 */
export function getBoundedMessageWindow(
  messages: WeiboMessage[],
  endMessageId: string | null,
  maxSize = MESSAGE_RENDER_WINDOW_SIZE
): BoundedMessageWindow {
  if (messages.length === 0 || maxSize <= 0) {
    return { start: 0, end: 0, messages: [] };
  }
  const requestedEnd = endMessageId
    ? messages.findIndex(message => getMessageId(message) === endMessageId)
    : -1;
  const end = requestedEnd >= 0 ? requestedEnd + 1 : messages.length;
  const start = Math.max(0, end - Math.max(1, Math.floor(maxSize)));
  return { start, end, messages: messages.slice(start, end) };
}

/** The image-bearing fields of an upstream record; raw and normalized messages both satisfy it. */
export interface MessageImageSource {
  imageUrl?: string;
  fids?: (number | string)[];
}

/**
 * The single place that turns a fid into a fetchable URL. Everything that needs an image source —
 * normalization, segment construction, the CLI projection — goes through here, so the `msget`
 * rule exists exactly once.
 */
export function resolveImageUrl(message: MessageImageSource): string | undefined {
  if (message.imageUrl) {
    return message.imageUrl;
  }
  if (message.fids && message.fids.length > 0) {
    return "https://upload.api.weibo.com/2/mss/msget?fid=" + String(message.fids[0]) + "&source=209678993";
  }
  return undefined;
}

export function mergeMessages(
  existingMessages: WeiboMessage[],
  incomingMessages: WeiboMessage[]
): WeiboMessage[] {
  if (incomingMessages.length === 0) {
    return existingMessages;
  }

  const messageMap = new Map<string, WeiboMessage>();
  let changed = false;
  let orderChanged = false;
  let added = false;

  for (const message of existingMessages) {
    const messageId = getMessageId(message);
    if (messageId) {
      messageMap.set(messageId, message);
    }
  }

  for (const message of incomingMessages) {
    const messageId = getMessageId(message);
    if (messageId) {
      const previousMessage = messageMap.get(messageId);
      if (previousMessage) {
        const incomingKind = classifyMessage(message);
        const previousKind = classifyMessage(previousMessage);
        const isPreviousRecalled = previousKind === "recalled";
        // A recall never un-sets itself (ADR-0001), so a flag either side already carries counts
        // as evidence the current record may no longer hold. It cannot promote a message the
        // classifier placed in a higher-priority kind: a system notice stays a system notice.
        const stickyRecallFlag = Boolean(message.isRecalled || previousMessage.isRecalled);
        const isNowRecalled =
          incomingKind === "recalled" ||
          isPreviousRecalled ||
          (stickyRecallFlag && incomingKind === "chat" && previousKind === "chat");

        let resolvedText = message.text || previousMessage.text;
        if (isNowRecalled && previousMessage.text && !isPreviousRecalled) {
          resolvedText = previousMessage.text;
        }

        let resolvedContent = message.content || previousMessage.content;
        if (isNowRecalled && previousMessage.content && !isPreviousRecalled) {
          resolvedContent = previousMessage.content;
        }

        const resolvedKind = isNowRecalled
          ? "recalled"
          : message.kind ??
            (incomingKind !== "chat" || previousMessage.kind !== undefined
              ? incomingKind
              : undefined);
        const resolvedRecall = isNowRecalled
          ? true
          : message.isRecalled !== undefined || previousMessage.isRecalled !== undefined
            ? false
            : undefined;
        const mergedMessage: WeiboMessage = {
          ...previousMessage,
          ...message,
          text: resolvedText,
          content: resolvedContent,
          kind: resolvedKind,
          isRecalled: resolvedRecall,
          imageUrl: message.imageUrl || previousMessage.imageUrl,
        };

        if (!structurallyEqual(previousMessage, mergedMessage)) {
          messageMap.set(messageId, mergedMessage);
          changed = true;
          orderChanged ||= getMessageTimestamp(previousMessage) !== getMessageTimestamp(mergedMessage);
        }
      } else {
        messageMap.set(messageId, message);
        changed = true;
        added = true;
      }
    }
  }

  // The overwhelmingly common polling result is an empty page or records that are byte-for-byte
  // equivalent to records already held. Keeping the exact array (and every message object) means
  // React subscribers can prove that there is no body work to do. A same-id revision still swaps
  // only that object below, including the recall transition handled above.
  if (!changed) {
    return existingMessages;
  }

  if (!added && !orderChanged) {
    return existingMessages.map(message => messageMap.get(getMessageId(message)) ?? message);
  }

  const mergedList = Array.from(messageMap.values());

  mergedList.sort((firstMessage, secondMessage) => {
    const firstTime = getMessageTimestamp(firstMessage);
    const secondTime = getMessageTimestamp(secondMessage);
    if (firstTime !== secondTime) {
      return firstTime - secondTime;
    }
    const firstId = getMessageId(firstMessage);
    const secondId = getMessageId(secondMessage);
    return firstId.localeCompare(secondId);
  });

  return mergedList;
}

/**
 * Equality for normalized message records received on separate HTTP polls.
 *
 * JSON responses cannot preserve object identity, and the nested sender/card objects are recreated
 * on every response. A shallow comparison would therefore report a revision every time. This
 * comparator treats a missing property and an explicitly `undefined` property alike (object spread
 * commonly creates the latter), while still noticing every serializable field change.
 */
function structurallyEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((value, index) => structurallyEqual(value, right[index]));
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = new Set([...Object.keys(leftRecord), ...Object.keys(rightRecord)]);
  for (const key of keys) {
    if (!structurallyEqual(leftRecord[key], rightRecord[key])) {
      return false;
    }
  }
  return true;
}

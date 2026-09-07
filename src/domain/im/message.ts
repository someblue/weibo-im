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
  const messageMap = new Map<string, WeiboMessage>();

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

        messageMap.set(messageId, {
          ...previousMessage,
          ...message,
          text: resolvedText,
          content: resolvedContent,
          kind: isNowRecalled ? "recalled" : message.kind ?? incomingKind,
          isRecalled: isNowRecalled,
          imageUrl: message.imageUrl || previousMessage.imageUrl,
        });
      } else {
        messageMap.set(messageId, message);
      }
    }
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

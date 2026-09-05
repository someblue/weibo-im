import { WeiboMessage } from "@/types/im";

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

export function isMessageRecalled(message: WeiboMessage): boolean {
  if (message.isRecalled) {
    return true;
  }
  if (message.recall_status === 1) {
    return true;
  }
  if (message.type === 344 || message.sub_type === 101) {
    return true;
  }
  const bodyText = message.text || message.content || "";
  return bodyText.includes("撤回了一条消息");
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

export function resolveImageUrl(message: WeiboMessage): string | undefined {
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
        const isIncomingRecalled = isMessageRecalled(message);
        const isPreviousRecalled = isMessageRecalled(previousMessage);
        const isNowRecalled = Boolean(
          message.isRecalled || previousMessage.isRecalled || isIncomingRecalled || isPreviousRecalled
        );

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

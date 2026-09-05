import { WeiboMessage } from "@/types/im";
import { getMessageId, isMessageRecalled } from "@/domain/im/message";

export interface ArchivedMessageRecord {
  text?: string;
  content?: string;
  imageUrl?: string;
  time?: number;
  sender_screen_name?: string;
}

function makeStorageKey(accountId: string, conversationKey: string): string {
  return "weibo_archive:" + accountId + ":" + conversationKey;
}

export function loadArchivedMap(
  accountId: string,
  conversationKey: string
): Record<string, ArchivedMessageRecord> {
  if (typeof window === "undefined" || !accountId || !conversationKey) {
    return {};
  }
  try {
    const rawData = localStorage.getItem(makeStorageKey(accountId, conversationKey));
    if (!rawData) {
      return {};
    }
    const parsedData = JSON.parse(rawData);
    if (parsedData && typeof parsedData === "object") {
      return parsedData as Record<string, ArchivedMessageRecord>;
    }
  } catch {
    return {};
  }
  return {};
}

export function persistArchivedMessages(
  accountId: string,
  conversationKey: string,
  messages: WeiboMessage[]
): void {
  if (typeof window === "undefined" || !accountId || !conversationKey) {
    return;
  }
  try {
    const existingMap = loadArchivedMap(accountId, conversationKey);
    let hasChanges = false;

    for (const message of messages) {
      const messageId = getMessageId(message);
      const textContent = message.content || message.text;
      const recalled = isMessageRecalled(message);

      if (messageId && (textContent || message.imageUrl) && !recalled) {
        const previousRecord = existingMap[messageId];
        if (!previousRecord || previousRecord.text !== textContent || previousRecord.imageUrl !== message.imageUrl) {
          existingMap[messageId] = {
            text: textContent,
            content: textContent,
            imageUrl: message.imageUrl,
            time: message.time,
            sender_screen_name: message.sender_screen_name,
          };
          hasChanges = true;
        }
      }
    }

    if (hasChanges) {
      localStorage.setItem(
        makeStorageKey(accountId, conversationKey),
        JSON.stringify(existingMap)
      );
    }
  } catch {
    return;
  }
}

export function applyArchiveToMessageList(
  messages: WeiboMessage[],
  archivedMap: Record<string, ArchivedMessageRecord>
): WeiboMessage[] {
  return messages.map((message) => {
    const recalled = isMessageRecalled(message);
    if (!recalled) {
      return message;
    }
    const messageId = getMessageId(message);
    const archivedRecord = archivedMap[messageId];
    if (archivedRecord) {
      return {
        ...message,
        text: archivedRecord.text || message.text,
        content: archivedRecord.content || message.content,
        imageUrl: archivedRecord.imageUrl || message.imageUrl,
        sender_screen_name: archivedRecord.sender_screen_name || message.sender_screen_name,
        isRecalled: true,
      };
    }
    return {
      ...message,
      isRecalled: true,
    };
  });
}

import { getContactConversationKey } from "@/domain/im/conversation";
import {
  getMessageId,
  getMessageTimestamp,
  isMessageRecalled,
  resolveImageUrl,
} from "@/domain/im/message";
import type { WeiboContact, WeiboMessage } from "@/types/im";
import { toIsoTimestamp } from "./format";

/**
 * The CLI publishes a flat projection instead of the raw upstream records: the raw shape
 * carries avatar URLs, protocol flags and nested duplicates that an agent has to guess at.
 * Field names here are the CLI's own contract.
 */
export interface CliMessage {
  id: string;
  time: number;
  timeIso: string | null;
  sender: string;
  senderId: string | null;
  isSelf: boolean;
  text: string;
  recalled: boolean;
  imageUrl: string | null;
}

export interface CliContact {
  key: string;
  kind: "group" | "dm";
  id: string;
  name: string;
  unread: number;
  muted: boolean;
  mention: boolean;
  pinned: boolean;
  lastMessage: CliMessage | null;
}

export function projectMessage(message: WeiboMessage): CliMessage {
  const timestamp = getMessageTimestamp(message);
  return {
    id: getMessageId(message),
    time: timestamp,
    timeIso: toIsoTimestamp(timestamp),
    sender: resolveSenderName(message),
    senderId: resolveSenderId(message),
    isSelf: Boolean(message.isSelf),
    text: message.text ?? message.content ?? "",
    recalled: isMessageRecalled(message),
    imageUrl: resolveImageUrl(message) ?? null,
  };
}

export function projectContact(contact: WeiboContact): CliContact {
  const isGroup = contact.user.type === 2;
  const lastMessage = contact.message ? projectMessage(contact.message) : null;
  return {
    key: getContactConversationKey(contact),
    kind: isGroup ? "group" : "dm",
    id: String(contact.user.id),
    name: contact.user.name || contact.user.screen_name || "",
    unread: contact.unread_count || 0,
    muted: contact.isMuted ?? contact.user.remindSetting === 1,
    mention: Boolean(contact.hasMention),
    pinned: Boolean(contact.is_top),
    lastMessage: lastMessage !== null && lastMessage.id.length > 0 ? lastMessage : null,
  };
}

function resolveSenderName(message: WeiboMessage): string {
  return (
    message.sender_screen_name ||
    message.from_user?.name ||
    message.from_user?.screen_name ||
    message.sender?.name ||
    message.sender?.screen_name ||
    ""
  );
}

function resolveSenderId(message: WeiboMessage): string | null {
  if (message.sender_id !== undefined && message.sender_id !== null) {
    return String(message.sender_id);
  }
  if (message.from_uid !== undefined && message.from_uid !== null) {
    return String(message.from_uid);
  }
  if (message.from_user?.id !== undefined && message.from_user?.id !== null) {
    return String(message.from_user.id);
  }
  return null;
}

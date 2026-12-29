import type { WeiboMessage } from "@/types/im";
import { getMessageId, isMessageRecalled, isPlainText } from "./message";
import { classifyMessage } from "./message-kind";

function ownPlainText(message: WeiboMessage) {
  const id = getMessageId(message);
  return message.isSelf === true && !message.quote && !message.offlineAttachments?.length &&
    /^[1-9]\d{0,18}$/.test(id) && (typeof message.id !== "number" || Number.isSafeInteger(message.id)) &&
    (message.mid == null || String(message.mid) === id) &&
    isPlainText(message);
}

export function canRecall(message: WeiboMessage) {
  return !message.isRecalled && (message.kind ?? classifyMessage(message)) === "chat" && ownPlainText(message);
}

export function editableOriginal(message: WeiboMessage) {
  if (message.hasRecallArchive && isMessageRecalled(message) && ownPlainText(message)) {
    return message.content || message.text;
  }
}

export type RecallResult =
  | { state: "confirmed"; message: WeiboMessage }
  | { state: "expired" | "pending" }
  | { state: "rejected"; reason?: string };

export type RecallStatus = RecallResult | { state: "submitting" | "checking" };
export type RecallAction = (account: string, key: string, id: string, refresh: boolean) => void;

export const VERSION_QUESTION = "方便的话，告诉我你用的系统和微博 IM 版本，以定位问题";
export const LOG_NAME = "weibo-im-diagnostics.txt";

export interface Inquiry {
  accountId: string;
  conversationKey: `group:${string}`;
  askMid: string;
  session: string;
}
export type Action = "inspect" | "version" | "both" | "log" | "confirm";
export type DeliveryState = "idle" | "sent" | "manual" | "failed" | "unknown";
export interface SupportCard {
  session: string;
  versionText: string;
  version: DeliveryState;
  log: DeliveryState;
  quoteStored: number | null;
  attempt: number;
  updatedAt: number;
  busy: boolean;
}

export function delivered(state: DeliveryState) {
  return state === "sent" || state === "manual";
}

import type { WeiboMessage } from "@/types/im";
import { getMessageSenderId } from "./message";

export type GroupMode = "all" | "custom" | "mute";
export type GroupMember = { id: string; name: string; avatar: string };
export type GroupRules = {
  mode: GroupMode;
  special: boolean;
  members: GroupMember[];
  keyword: string;
  redPackets: boolean;
};

export function defaultGroupRules(muted: boolean): GroupRules {
  return { mode: muted ? "mute" : "all", special: true, members: [], keyword: "", redPackets: false };
}

export function groupException(rules: GroupRules, message: WeiboMessage): "特别提醒" | "红包通知" | null {
  if (rules.mode !== "custom" || (message.kind && message.kind !== "chat")) return null;
  const sender = getMessageSenderId(message);
  const text = message.content || message.text || "";
  if (rules.special && (rules.members.some(member => member.id === sender) ||
      (rules.keyword && text.includes(rules.keyword)))) return "特别提醒";
  if (rules.redPackets && message.url_objects?.some(card => {
    const link = card.object?.object?.url;
    if (!link) return false;
    try {
      const url = new URL(link);
      return ["https:", "http:"].includes(url.protocol) && url.hostname === "hongbao.weibo.com";
    } catch { return false; }
  })) return "红包通知";
  return null;
}

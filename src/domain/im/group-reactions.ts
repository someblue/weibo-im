import type { WeiboMessage } from "@/types/im";

export const groupReactions = [
  "太开心", "鼓掌", "嘻嘻", "哈哈", "抱一抱",
  "憧憬", "哇", "666", "求饶", "打call",
  "彩虹屁", "送花花", "爱慕", "期待", "点赞",
  "不愧是你", "yeah", "比耶", "努力", "来抱抱",
  "给你小心心", "心", "good", "干杯", "赞啊",
];

export function configuredReactions(names: unknown): string[] {
  return Array.isArray(names) ? groupReactions.filter(name => names.includes(name)) : ["good"];
}

export function supportsReactionPicker(message: WeiboMessage) {
  return (!message.kind || message.kind === "chat") && !message.groupNotice && !message.summaryOnly &&
    !message.url_objects?.some(item => item.object || item.status) &&
    !message.imageUrl && !message.pic_infos?.length && !message.fids?.length && !message.is_redenvelope &&
    !message.media_type && Boolean((message.content || message.text)?.trim());
}

export type ReactToMessage = (id: string, selected: boolean | null, name: string) => Promise<void>;

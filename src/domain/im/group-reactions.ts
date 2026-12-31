import { getMessageId } from "./message";
import { classifyMessage } from "./message-kind";
import type { WeiboMessage } from "@/types/im";

export const groupReactions = [
  "太开心", "鼓掌", "嘻嘻", "哈哈", "抱一抱",
  "憧憬", "哇", "666", "求饶", "打call",
  "彩虹屁", "送花花", "爱慕", "期待", "点赞",
  "不愧是你", "yeah", "比耶", "努力", "来抱抱",
  "给你小心心", "心", "good", "干杯", "赞啊",
];

export function configuredReactions(names: unknown): string[] {
  return Array.isArray(names) ? groupReactions.filter(name => names.includes(name)) : [];
}

// WebIM treats reminders and quoted content as metadata of the outer chat message.
// Red-packet cards and media 17 have no stance item, even with a text preview.
export function canReactToMessage(key: string, message: WeiboMessage): boolean {
  const id = getMessageId(message);
  if (!/^group:[1-9]\d*$/.test(key) || !/^[1-9]\d{0,18}$/.test(id) ||
      (id.length === 19 && id > "9223372036854775807") ||
      (typeof message.id === "number" && !Number.isSafeInteger(message.id)) ||
      (message.mid != null && String(message.mid) !== id)) return false;
  if (message.summaryOnly || message.isRecalled || message.isJoinNotice ||
      (message.kind ?? classifyMessage(message)) !== "chat" ||
      message.is_redenvelope || message.media_type === 13 || message.media_type === 17 ||
      message.url_objects?.some(item => {
        const url = item.object?.object?.url;
        return typeof url === "string" && url.includes("hongbao.weibo.com");
      })) return false;

  // Attachments, voice clips and shared cards can have no caption at all.
  if (message.imageUrl || message.pic_infos?.length || message.fids?.length ||
      message.url_objects?.some(item => item.object || item.status || item.info)) return true;
  return Boolean((message.content || message.text)?.trim());
}

export type ReactToMessage = (id: string, selected: boolean | null, name: string) => Promise<void>;

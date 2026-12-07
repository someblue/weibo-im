import type { MessageQuote, WeiboMessage } from "@/types/im";
import { getConversationPreview } from "./conversation";
import { getMessageId, getMessageSenderName } from "./message";

const divider = "」\n- - - - - - - - - - - - - - -\n";

export function quoteMessage(message: WeiboMessage): MessageQuote {
  const text = getConversationPreview(message) || (message.media_type === 1 ? "[图片]" : "[消息]");
  return { id: getMessageId(message), sender: getMessageSenderName(message), text };
}

export function formatGroupReply(quote: MessageQuote, reply: string): string {
  return "「" + (quote.sender ? "@" + quote.sender + ":" : "") + quote.text + divider + reply;
}

export function splitGroupReply(content: string): { quote: MessageQuote; reply: string } | undefined {
  if (!content.startsWith("「")) return;
  const end = content.lastIndexOf(divider);
  if (end <= 1 || end + divider.length >= content.length) return;
  const excerpt = content.slice(1, end);
  const author = /^@([^:\n]{1,64}):/.exec(excerpt);
  return {
    quote: { sender: author?.[1] ?? "", text: excerpt.slice(author?.[0].length ?? 0) },
    reply: content.slice(end + divider.length),
  };
}

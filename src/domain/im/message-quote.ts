import type { MessageQuote, WeiboMessage } from "@/types/im";
import { getConversationPreview } from "./conversation";
import { getMessageId, getMessageSenderName } from "./message";

const divider = "」\n- - - - - - - - - - - - - - -\n";

export function quoteMessage(message: WeiboMessage): MessageQuote {
  const text = getConversationPreview(message) || (message.media_type === 1 ? "[图片]" : "[消息]");
  return { id: getMessageId(message), sender: getMessageSenderName(message), text };
}

export function splitGroupReply(content: string): { quote: MessageQuote; quotedBody: string; reply: string } | undefined {
  if (!content.startsWith("「")) return;
  const end = content.lastIndexOf(divider);
  if (end <= 1 || end + divider.length >= content.length) return;
  const excerpt = content.slice(1, end);
  const author = /^@([^:\n]{1,64}):/.exec(excerpt);
  const quotedBody = excerpt.slice(author?.[0].length ?? 0);
  // WebIM expands a reply chain inside the excerpt. Show just the immediate source's own reply.
  const nestedEnd = quotedBody.startsWith("「") ? quotedBody.lastIndexOf(divider) : -1;
  return {
    // Keep the full chain for comparison. The card only renders its immediate parent.
    quotedBody,
    quote: { sender: author?.[1] ?? "", text: nestedEnd > 0 ? quotedBody.slice(nestedEnd + divider.length) : quotedBody },
    reply: content.slice(end + divider.length),
  };
}

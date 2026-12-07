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

/** WebIM sometimes delivers only an excerpt. Never match a later message or a different author. */
export function matchesQuote(reply: WeiboMessage, candidate: WeiboMessage): boolean {
  const quote = reply.quote;
  if (!quote) return false;
  const id = getMessageId(candidate);
  if (quote.id) return id === quote.id;
  const replyId = getMessageId(reply);
  if (!/^\d+$/.test(id) || !/^\d+$/.test(replyId) || BigInt(id) >= BigInt(replyId)) return false;
  if (candidate.kind && candidate.kind !== "chat" && !(candidate.kind === "recalled" && candidate.hasRecallArchive)) return false;
  if (quote.sender && quote.sender !== getMessageSenderName(candidate)) return false;
  const excerpt = quote.text.trim();
  if (!excerpt) return false;
  const text = (candidate.content || candidate.text || "").trim();
  if (text === excerpt || (candidate.quote && formatGroupReply(candidate.quote, text) === excerpt)) return true;
  if (candidate.media_type === 1 && ["图片", "[图片]", "「图片」"].includes(excerpt)) return true;
  return Boolean(candidate.url_objects?.length && getConversationPreview(candidate) === excerpt);
}

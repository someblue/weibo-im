import { getMessageId, getMessageSenderId, getMessageSenderName } from "@/domain/im/message";
import type { QuoteFailureReason, WeiboMessage } from "@/types/im";
import type { fetchQuoteRecord } from "./transport";

interface QuoteContext {
  messages(): WeiboMessage[];
  current(): boolean;
  canReveal(message: WeiboMessage): boolean;
  recoverExact(message: WeiboMessage, page: WeiboMessage[]): Promise<void>;
  probe(id: string, upstream: boolean, resolveReply: boolean): ReturnType<typeof fetchQuoteRecord>;
}

function sameExcerpt(a: WeiboMessage, b: WeiboMessage) {
  return a.quote && b.quote && a.quote.sender === b.quote.sender && a.quote.text === b.quote.text;
}

export type QuoteResult = string | QuoteFailureReason | null;

export function samePlainReply(a: WeiboMessage, b: WeiboMessage) {
  return sameExcerpt(a, b) && a.quote?.id === undefined && b.quote?.id === undefined &&
    getMessageSenderId(a) === getMessageSenderId(b) && getMessageSenderName(a) === getMessageSenderName(b) &&
    [a, b].every(row => !row.isRecalled && !row.summaryOnly && !row.media_type && !row.fids?.length &&
      !row.imageUrl && !row.pic_infos?.length && !row.url_objects?.length && (!row.kind || row.kind === "chat")) &&
    a.time === b.time && (a.content || a.text) === (b.content || b.text);
}

async function revealExact(id: string, context: QuoteContext) {
  const visible = (message: WeiboMessage) => getMessageId(message) === id && context.canReveal(message);
  // A target in a visited interval may still be missing from the live list.
  let target = context.messages().find(visible);
  let page: WeiboMessage[] = [];
  for (const upstream of [false, true]) {
    if (target) break;
    page = (await context.probe(id, upstream, false)).messages;
    if (!context.current()) return null;
    target = page.find(visible);
  }
  // An unavailable exact target must never fall through to text matching.
  if (!target) return null;
  await context.recoverExact(target, page);
  return context.current() ? id : null;
}

export async function navigateQuote(reply: WeiboMessage, context: QuoteContext): Promise<QuoteResult> {
  const id = getMessageId(reply);
  const liveReply = () => context.messages().find(message => getMessageId(message) === id);
  const known = liveReply()?.quote?.id ?? reply.quote?.id;
  if (known) return revealExact(known, context);

  for (const upstream of [false, true]) {
    const { messages, inferredSourceId, explanation } = await context.probe(id, upstream, true);
    if (!context.current()) return null;
    const latest = liveReply();
    if (!latest) return null;
    if (latest.quote?.id) return revealExact(latest.quote.id, context);
    const record = messages.find(message => getMessageId(message) === id);
    if (!record) continue;
    if (record.quote?.id) {
      return revealExact(record.quote.id, context);
    }
    if (upstream && explanation && !inferredSourceId && samePlainReply(reply, record) &&
        samePlainReply(latest, record)) return explanation;
    // Inference belongs only to this click. A poll may have replaced the excerpt.
    if (upstream && inferredSourceId && sameExcerpt(reply, record) && sameExcerpt(latest, record)) {
      const target = messages.find(message => getMessageId(message) === inferredSourceId);
      if (!target || !context.canReveal(target)) return null;
      return inferredSourceId;
    }
  }
  return null;
}

import { splitGroupReply } from "@/domain/im/message-quote";
import { classifyMessage } from "@/domain/im/message-kind";
import type { ConversationKey } from "@/types/api";
import { getDatabase } from "@/server/store/db";
import { quoteTextMatches, storedMessage, type StoredMessageRow } from "@/server/store/messages";
import { rememberQuoteSource } from "@/server/store/migrations/quote-sources";
import { quoteSourceId, referenceId, type RawWeiboMsg } from "@/server/weibo/normalize";
import { fetchGroupMessageDetail } from "@/server/weibo/service";
import type { ServerSession } from "@/server/weibo/session";
import { quoteHistoryRange, readQuoteRecord } from "./read-through";

function body(raw: RawWeiboMsg) {
  return raw.content || raw.text || "";
}

// Count informative characters in the immediate parent, not a long nested quote,
// punctuation, mentions or a link attached to a short reply.
function distinctive(text: string) {
  if (/(?:…|\.{3})\s*$/u.test(text)) return false;
  const letters = text.replace(/(?:https?:\/\/|@)\S+/gu, "").match(/\p{L}/gu) ?? [];
  return letters.length >= 12 && new Set(letters).size >= 6;
}

function uniqueParent(rows: StoredMessageRow[], sender: string, quotedBody: string) {
  let match: StoredMessageRow | undefined;
  for (const row of rows) {
    const raw: RawWeiboMsg = JSON.parse(row.originalJson ?? row.rawJson);
    const names = [raw.sender_screen_name, raw.from_user?.screen_name, raw.sender?.screen_name].filter(Boolean);
    if (names.length && !names.includes(sender)) continue;
    // An unattributed duplicate or an incomplete record cannot disambiguate a reference.
    if (match || !names.length || names.some(name => name !== sender) ||
      row.summaryOnly || row.isRecalled || classifyMessage(raw) !== "chat" ||
      raw.media_type || raw.fids?.length || raw.imageUrl || raw.url_objects?.length ||
      !raw.time || body(raw) !== quotedBody || referenceId(raw.id ?? raw.mid) !== row.messageId) return;
    match = row;
  }
  return match;
}

/** Only the upstream reply lookup can return a one-click inference. Exact target reads
 * never follow another link, even if the target is itself a reply. */
export async function lookupQuote(
  session: ServerSession, key: ConversationKey, id: string, upstream: boolean,
  resolveReply: boolean, signal: AbortSignal,
) {
  const read = () => readQuoteRecord(session, key, id, false);
  const messages = await readQuoteRecord(session, key, id, upstream);
  const reply = messages.find(message => message.id === id);
  if (!resolveReply || !upstream || !key.startsWith("group:") || !reply || reply.quote?.id) return { messages };

  signal.throwIfAborted();
  const gid = key.slice(6);
  const detail = await fetchGroupMessageDetail(session.cookie, gid, id);
  if (!detail) return { messages };
  const exact = quoteSourceId(detail);
  if (exact) {
    rememberQuoteSource(getDatabase(), session.accountId, key, id, exact);
    return { messages: await read() };
  }

  const parsed = splitGroupReply(body(detail));
  if (!parsed?.quote.sender.trim() || !distinctive(parsed.quote.text) ||
    detail.source_msg || classifyMessage(detail) !== "chat" ||
    reply.quote?.sender !== parsed.quote.sender || reply.quote.text !== parsed.quote.text) return { messages };

  const replyTime = Number(detail.time);
  if (!Number.isSafeInteger(replyTime) || replyTime <= 0 || replyTime !== reply.time) return { messages };
  const since = replyTime - 24 * 60 * 60;
  const range = await quoteHistoryRange(session, `group:${gid}`, id, since, signal);
  if (!range) return { messages };
  signal.throwIfAborted();
  const matches = await quoteTextMatches(session.accountId, key, id, parsed.quotedBody);
  const current = storedMessage(session.accountId, key, id);
  if (current?.quoteSourceId) return { messages: await read() };
  if (!current || current.summaryOnly || current.isRecalled) return { messages };
  const raw: RawWeiboMsg = JSON.parse(current.rawJson);
  if (current.time !== replyTime || raw.source_msg || body(raw) !== body(detail)) return { messages };

  // An older duplicate anywhere in local storage vetoes a jump. The positive match
  // must also lie in continuous history and within one day before the reply.
  const match = uniqueParent(matches, parsed.quote.sender, parsed.quotedBody);
  if (!match || match.ord < range.minOrd || match.time <= 0 ||
    match.time > replyTime || match.time < since) return { messages };
  // A poll can refresh a candidate while the SQLite worker scans.
  if (storedMessage(session.accountId, key, match.messageId)?.rawJson !== match.rawJson) return { messages };
  const target = (await readQuoteRecord(session, key, match.messageId, false))
    .find(message => message.id === match.messageId);
  if (!target || target.summaryOnly || target.kind !== "chat") return { messages };
  return { messages: [reply, target], inferredSourceId: match.messageId };
}

import type { WeiboMessage } from "@/types/im";
import { buildMessageBody, messageBodyPlainText } from "./message-body";
import { getMessageId, getRecallNotice } from "./message";

/**
 * In-conversation keyword search over the messages already loaded for the active conversation.
 *
 * What is searched is exactly what is rendered: the text comes from the same `buildMessageBody`
 * the message pane draws from, so a hit can never point at a placeholder body the UI replaced
 * with an image, and an offset returned here always indexes into a string the reader can see.
 */

export interface HighlightRange {
  start: number;
  end: number;
}

export interface SearchMatch {
  messageId: string;
  /** Index into the array that was searched, so callers can scroll to the row. */
  index: number;
  ranges: HighlightRange[];
}

/** The result panel never mounts more rows than this, even for a one-character query. */
export const SEARCH_RESULT_LIMIT = 100;

// Merged messages are immutable. `mergeMessages` now preserves an unchanged record's identity, so
// this cache turns repeated queries over a long loaded window into case folding/indexOf work only;
// segment construction and plain-text joining are paid once per message revision.
const searchableTextCache = new WeakMap<WeiboMessage, string>();

/**
 * Lowercase without changing string length. A few code points (U+0130 for one) expand when
 * lowercased, which would shift every offset after them; those are left as-is so the returned
 * ranges always index back into the original text.
 */
function foldCase(value: string): string {
  let folded = "";
  for (const character of value) {
    const lowered = character.toLowerCase();
    folded += lowered.length === character.length ? lowered : character;
  }
  return folded;
}

export function getMessageSearchText(message: WeiboMessage): string {
  const cached = searchableTextCache.get(message);
  if (cached !== undefined) {
    return cached;
  }
  const text = getRecallNotice(message) ?? messageBodyPlainText(buildMessageBody(message));
  searchableTextCache.set(message, text);
  return text;
}

/**
 * Case-insensitive, non-overlapping occurrences of `query` inside `text`, as offsets into `text`.
 * The query is trimmed, so highlighting stays consistent with `searchLoadedMessages`.
 */
export function highlightRanges(text: string, query: string): HighlightRange[] {
  const needle = foldCase(query.trim());
  if (needle.length === 0 || text.length === 0) {
    return [];
  }
  const haystack = foldCase(text);
  const ranges: HighlightRange[] = [];
  let cursor = haystack.indexOf(needle);
  while (cursor !== -1) {
    ranges.push({ start: cursor, end: cursor + needle.length });
    cursor = haystack.indexOf(needle, cursor + needle.length);
  }
  return ranges;
}

/**
 * Matches over the loaded window, newest first — `messages` is expected in merge order
 * (oldest first), the order the controller keeps for a conversation.
 */
export function searchLoadedMessages(
  messages: WeiboMessage[],
  query: string,
  limit = Number.POSITIVE_INFINITY
): SearchMatch[] {
  const needle = query.trim();
  if (needle.length === 0 || limit <= 0) {
    return [];
  }
  const matches: SearchMatch[] = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const ranges = highlightRanges(getMessageSearchText(messages[index]), needle);
    if (ranges.length > 0) {
      matches.push({ messageId: getMessageId(messages[index]), index, ranges });
      if (matches.length >= limit) {
        break;
      }
    }
  }
  return matches;
}

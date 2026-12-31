import type { WeiboContact, WeiboMessage } from "@/types/im";

/**
 * Wire contracts for the loopback HTTP API (ADR-0003).
 *
 * Every IM success response carries `ok: true` and `accountId` (the health probe does not);
 * every failure keeps the ADR-0001 shape `{ ok: false, error }`. Message and contact reads are served through
 * the SQLite store, so `upstream` reports whether Weibo was reachable for this read
 * rather than where the rows came from.
 */

export interface ApiErrorBody {
  ok: false;
  error: {
    code: string;
    message: string;
  };
}

export interface UpstreamStatus {
  status: "ok" | "unreachable";
  /** Latest message page served within its TTL without checking the upstream head. */
  cacheOnly?: true;
  /** Unix seconds of the last successful upstream fetch for this scope, or null if never. */
  fetchedAt: number | null;
  /** Present when status is "unreachable". */
  error?: {
    code: string;
    message: string;
  };
}

export type ConversationKey = `group:${string}` | `dm:${string}`;

export interface AccountProfileResponse {
  ok: true;
  accountId: string;
  profile: { name: string; screen_name: string; avatar: string };
}

export interface ContactsResponse {
  ok: true;
  accountId: string;
  contacts: WeiboContact[];
  /** Only requested by the open conversation. Never part of a contact preview. */
  activeRecall?: { conversationKey: ConversationKey; message: WeiboMessage };
  upstream: UpstreamStatus;
}

export interface MessagesResponse {
  ok: true;
  accountId: string;
  conversationKey: ConversationKey;
  /** Oldest first, recall text already restored from the store. */
  messages: WeiboMessage[];
  hasMore: boolean;
  /** Only for explicit search extensions. A separate cursor skips stored intervals. */
  searchCursor?: string | null;
  nextCursor: string | null;
  upstream: UpstreamStatus;
}

export interface PollGap {
  /** The visible upper interval starts here. This is separate from normal history paging. */
  before: string;
  head: string;
  stalled: boolean;
}

export interface PollResponse {
  ok: true;
  accountId: string;
  conversationKey: ConversationKey;
  newMessages: WeiboMessage[];
  /** Exact group read bound for this fresh latest page only. Never applies to backfill. */
  readMid?: string;
  /** Separate from newMessages: the preview is not a delivered history body. */
  leadingPreview?: WeiboMessage;
  /** Older local rows recovered across a poll gap. These must not trigger live alerts. */
  backfill?: { messages: WeiboMessage[]; resumeAfter: string | null; gap?: PollGap };
  /** Raw boundary when polling an initially empty view. */
  olderCursor?: string;
  upstream: UpstreamStatus;
}

export interface ReadResponse {
  ok: true;
  accountId: string;
  conversationKey: ConversationKey;
}

export interface ConversationSearchCursor {
  direction: "older" | "newer";
  time: number;
  messageId: string;
}

export interface SearchFilter {
  kind: "file" | "media" | "date" | "sender";
  uid?: string;
  start?: number;
  end?: number;
  /** Consecutive local midnights for the displayed month, including next month's first day. */
  days?: number[];
}

export interface SearchEdge {
  cursor: string;
  time: number;
  head: string | null;
  connected: boolean;
}

export interface SearchProgress {
  revision?: string;
  reason?: "empty" | "gap" | "unknown-time" | "login" | "storage";
  edge: SearchEdge;
  added: number;
  stopped?: "earliest" | "stalled" | "crossed" | "budget" | "cancelled" | "limited" | "failed";
}

export interface ConversationSearchPage {
  edge?: SearchEdge;
  days?: number[];
  people?: { uid: string; name: string }[];
  unknownFiles?: number;
  revision: string;
  offset: number;
  previous: ConversationSearchCursor | null;
  next: ConversationSearchCursor | null;
  total: number;
  earliest: number;
  olderCursor: string | null;
  matchCount: number;
  hits: { messageId: string; time: number; sender: string; text: string;
    filename?: string; alternate?:string; bytes?: number; media?: "image" | "video"; preview?: string }[];
}

export interface SearchHit {
  conversationKey: ConversationKey;
  message: WeiboMessage;
}

export interface SearchResponse {
  ok: true;
  accountId: string;
  query: string;
  hits: SearchHit[];
}

/** Build identity probe; intentionally has no `ok` field. */
export interface HealthResponse {
  service: "weibo-im-desktop";
  version: string;
  buildId: string;
  revision: string;
  system?: string;
  architecture?: string;
  /** ISO packaging time; null when the server is not running from a packaged build. */
  builtAt?: string | null;
  /** ISO author/commit time of `revision`; null outside a packaged build. */
  commitAt?: string | null;
}

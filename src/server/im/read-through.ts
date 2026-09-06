import type { ConversationKey, SearchHit, UpstreamStatus } from "@/types/api";
import type { WeiboContact, WeiboMessage } from "@/types/im";
import {
  RawWeiboContact,
  RawWeiboMsg,
  filterAndNormalizeContacts,
  isSystemNotice,
  normalizeMessage,
} from "@/server/weibo/normalize";
import { fetchRawContacts, fetchRawMessages } from "@/server/weibo/service";
import {
  SessionMissingError,
  WeiboApiError,
  sanitizeErrorMessage,
} from "@/server/weibo/errors";
import { buildConversationKey } from "@/server/weibo/validation";
import type { ServerSession } from "@/server/weibo/session";
import {
  ContactSnapshotRow,
  MessageRange,
  MessageUpsert,
  StoredMessageRow,
  countMessages,
  countMessagesBelow,
  countMessagesInWindow,
  countStoredContacts,
  findRangeContaining,
  listRanges,
  listStoredContacts,
  maxOrd,
  mergeRange,
  messageOrdFromId,
  minOrd,
  replaceContactsSnapshot,
  searchPreservedText,
  selectMessageWindow,
  storeGlobals,
  tryMessageOrdFromId,
  upsertMessages,
} from "@/server/store";

const CONTACTS_TTL_MS = 3000;
const MESSAGES_TTL_MS = 2000;
const MAX_BACKFILL_PAGES = 5;
const POLL_PAGE_COUNT = 20;

function contactsScope(accountId: string): string {
  return `contacts:${accountId}`;
}

function messagesScope(accountId: string, conversationKey: string): string {
  return `messages:${accountId}:${conversationKey}`;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function isStale(scope: string, ttlMilliseconds: number): boolean {
  const lastFetchMs = storeGlobals().lastFetchMs.get(scope);
  return lastFetchMs === undefined || Date.now() - lastFetchMs >= ttlMilliseconds;
}

function markFetched(scope: string): void {
  storeGlobals().lastFetchMs.set(scope, Date.now());
}

function fetchedAtSeconds(scope: string): number | null {
  const lastFetchMs = storeGlobals().lastFetchMs.get(scope);
  return lastFetchMs === undefined ? null : Math.floor(lastFetchMs / 1000);
}

function upstreamStatusFor(scope: string, failure: WeiboApiError | null): UpstreamStatus {
  if (!failure) {
    return { status: "ok", fetchedAt: fetchedAtSeconds(scope) };
  }
  return {
    status: "unreachable",
    fetchedAt: fetchedAtSeconds(scope),
    error: { code: failure.errorCode, message: sanitizeErrorMessage(failure.message) },
  };
}

/**
 * Concurrent UI and CLI reads of the same page share one upstream call. The key carries the
 * cursor because two callers asking for different pages cannot be served by a single request.
 */
function singleFlight<Result>(key: string, run: () => Promise<Result>): Promise<Result> {
  const globals = storeGlobals();
  const existing = globals.inflight.get(key);
  if (existing) {
    return existing as Promise<Result>;
  }
  const pending = run().finally(() => {
    globals.inflight.delete(key);
  });
  globals.inflight.set(key, pending);
  return pending;
}

/**
 * Decides whether an upstream failure may be masked by local history. `SESSION_MISSING` always
 * surfaces as 401, and so does any failure with nothing stored for this scope (ADR-0003).
 */
function classifyFailure(error: unknown, localRowCount: number): WeiboApiError {
  if (error instanceof SessionMissingError) {
    throw error;
  }
  if (!(error instanceof WeiboApiError)) {
    throw error;
  }
  if (localRowCount === 0) {
    throw error;
  }
  return error;
}

function messageIdOf(raw: RawWeiboMsg): string {
  return String(raw.id ?? raw.mid ?? "");
}

function toUpsert(raw: RawWeiboMsg): MessageUpsert {
  const normalized = normalizeMessage(raw);
  const messageId = messageIdOf(raw);
  const bodyText = normalized.content || normalized.text || "";
  return {
    messageId,
    ord: messageOrdFromId(messageId),
    time: normalized.time ?? 0,
    rawJson: JSON.stringify(raw),
    isRecalled: Boolean(normalized.isRecalled),
    bodyText: bodyText.length > 0 ? bodyText : null,
    imageUrl: normalized.imageUrl ?? null,
  };
}

/**
 * Read-time projection: raw record through the shared normalizer, then the store's own facts —
 * a recall never un-sets itself, and a body captured before the recall wins over the tombstone.
 */
function toWeiboMessage(row: StoredMessageRow, ownUserId?: string): WeiboMessage {
  const message = normalizeMessage(JSON.parse(row.rawJson) as RawWeiboMsg, ownUserId);
  if (row.isRecalled) {
    message.isRecalled = true;
  }
  if (row.preservedText) {
    message.text = row.preservedText;
    message.content = row.preservedText;
  }
  if (row.preservedImage) {
    message.imageUrl = row.preservedImage;
  }
  return message;
}

function isNoticeRow(row: StoredMessageRow): boolean {
  return isSystemNotice(JSON.parse(row.rawJson) as RawWeiboMsg);
}

interface PageOutcome {
  /** The page held fewer raw records than requested: nothing older exists upstream. */
  reachedStart: boolean;
  minOrd: bigint | null;
  maxOrd: bigint | null;
  /** The stored range this page created touched an interval that already existed. */
  overlapped: boolean;
}

async function fetchAndStorePage(
  session: ServerSession,
  params: {
    id: string;
    isGroup: boolean;
    conversationKey: string;
    maxMid: string;
    count: number;
  }
): Promise<PageOutcome> {
  const rawMessages = await fetchRawMessages(session.cookie, {
    id: params.id,
    isGroup: params.isGroup,
    maxMid: params.maxMid,
    count: params.count,
  });

  const anchorOrd = params.maxMid === "0" ? null : messageOrdFromId(params.maxMid);
  // The upstream page repeats the cursor record; `before` is excluded from the served window.
  const pageRecords =
    anchorOrd === null
      ? rawMessages
      : rawMessages.filter((raw) => messageIdOf(raw) !== params.maxMid);

  const upserts = pageRecords.map(toUpsert);
  const reachedStart = rawMessages.length < params.count;

  let pageMinOrd: bigint | null = null;
  let pageMaxOrd: bigint | null = null;
  for (const upsert of upserts) {
    pageMinOrd = pageMinOrd === null ? upsert.ord : minOrd(pageMinOrd, upsert.ord);
    pageMaxOrd = pageMaxOrd === null ? upsert.ord : maxOrd(pageMaxOrd, upsert.ord);
  }

  // Anchoring the new interval at the cursor is what makes it adjacent to — and therefore
  // mergeable with — the interval the cursor came from (ADR-0003 "区间合并").
  let rangeMinOrd = pageMinOrd;
  let rangeMaxOrd = pageMaxOrd;
  if (anchorOrd !== null) {
    rangeMinOrd = rangeMinOrd === null ? anchorOrd : rangeMinOrd;
    rangeMaxOrd = rangeMaxOrd === null ? anchorOrd : maxOrd(rangeMaxOrd, anchorOrd);
  }

  const existingRanges = listRanges(session.accountId, params.conversationKey);
  const incoming: MessageRange | null =
    rangeMinOrd === null || rangeMaxOrd === null
      ? null
      : { minOrd: rangeMinOrd, maxOrd: rangeMaxOrd, reachedStart };
  const overlapped =
    incoming !== null &&
    existingRanges.some(
      (range) => range.minOrd <= incoming.maxOrd && incoming.minOrd <= range.maxOrd
    );

  upsertMessages(session.accountId, params.conversationKey, upserts, nowSeconds());
  if (incoming) {
    mergeRange(session.accountId, params.conversationKey, incoming);
  }
  markFetched(messagesScope(session.accountId, params.conversationKey));

  return { reachedStart, minOrd: pageMinOrd, maxOrd: pageMaxOrd, overlapped };
}

/**
 * Walks older pages after the response has been built, closing the gap between a disjoint latest
 * page and the history already stored. Capped at five pages; any hole left behind is picked up by
 * the older-page coverage test on the next scroll.
 */
async function backfillOlderPages(
  session: ServerSession,
  params: {
    id: string;
    isGroup: boolean;
    conversationKey: string;
    count: number;
    fromOrd: bigint;
    gapTargetOrd: bigint | null;
  }
): Promise<void> {
  let cursorOrd = params.fromOrd;
  for (let page = 0; page < MAX_BACKFILL_PAGES; page += 1) {
    const outcome = await fetchAndStorePage(session, {
      id: params.id,
      isGroup: params.isGroup,
      conversationKey: params.conversationKey,
      maxMid: String(cursorOrd),
      count: params.count,
    });
    if (outcome.reachedStart || outcome.minOrd === null || outcome.minOrd >= cursorOrd) {
      return;
    }
    if (params.gapTargetOrd !== null && outcome.minOrd <= params.gapTargetOrd) {
      return;
    }
    cursorOrd = outcome.minOrd;
  }
}

function scheduleBackfill(
  session: ServerSession,
  params: {
    id: string;
    isGroup: boolean;
    conversationKey: string;
    count: number;
    fromOrd: bigint;
    gapTargetOrd: bigint | null;
  }
): void {
  const globals = storeGlobals();
  const pending = backfillOlderPages(session, params)
    .catch(() => {
      // A backfill is opportunistic: its failure must not change what the caller already received.
    })
    .finally(() => {
      globals.backfills.delete(pending);
    });
  globals.backfills.add(pending);
}

/** Lets tests await the opportunistic work the response deliberately does not wait for. */
export async function settleBackfillsForTests(): Promise<void> {
  const globals = storeGlobals();
  while (globals.backfills.size > 0) {
    await Promise.all([...globals.backfills]);
  }
}

export interface ReadMessagesParams {
  id: string;
  isGroup: boolean;
  /** Message id the window stops below; excluded from the result. */
  before: string | null;
  count: number;
}

export interface ReadMessagesResult {
  conversationKey: ConversationKey;
  messages: WeiboMessage[];
  hasMore: boolean;
  nextCursor: string | null;
  upstream: UpstreamStatus;
}

function needsUpstream(
  accountId: string,
  conversationKey: string,
  beforeOrd: bigint | null,
  count: number,
  scope: string
): boolean {
  if (beforeOrd === null) {
    return isStale(scope, MESSAGES_TTL_MS);
  }
  const range = findRangeContaining(accountId, conversationKey, beforeOrd);
  if (!range) {
    return true;
  }
  if (range.reachedStart) {
    return false;
  }
  return countMessagesInWindow(accountId, conversationKey, range.minOrd, beforeOrd) < count;
}

export async function readMessages(
  session: ServerSession,
  params: ReadMessagesParams
): Promise<ReadMessagesResult> {
  const conversationKey = buildConversationKey(params.id, params.isGroup);
  const scope = messagesScope(session.accountId, conversationKey);
  const beforeOrd = params.before === null ? null : messageOrdFromId(params.before);

  let failure: WeiboApiError | null = null;
  let reachedStartHint = false;

  if (needsUpstream(session.accountId, conversationKey, beforeOrd, params.count, scope)) {
    const previousRanges = listRanges(session.accountId, conversationKey);
    try {
      const outcome = await singleFlight(`${scope}:${params.before ?? "latest"}`, () =>
        fetchAndStorePage(session, {
          id: params.id,
          isGroup: params.isGroup,
          conversationKey,
          maxMid: params.before ?? "0",
          count: params.count,
        })
      );
      reachedStartHint = outcome.reachedStart;
      if (
        beforeOrd === null &&
        !outcome.overlapped &&
        !outcome.reachedStart &&
        outcome.minOrd !== null
      ) {
        const gapTargetOrd = previousRanges.reduce<bigint | null>(
          (highest, range) =>
            highest === null ? range.maxOrd : maxOrd(highest, range.maxOrd),
          null
        );
        scheduleBackfill(session, {
          id: params.id,
          isGroup: params.isGroup,
          conversationKey,
          count: params.count,
          fromOrd: outcome.minOrd,
          gapTargetOrd,
        });
      }
    } catch (error: unknown) {
      failure = classifyFailure(error, countMessages(session.accountId, conversationKey));
    }
  } else if (beforeOrd !== null) {
    const range = findRangeContaining(session.accountId, conversationKey, beforeOrd);
    reachedStartHint = Boolean(range?.reachedStart);
  } else {
    reachedStartHint =
      countMessages(session.accountId, conversationKey) === 0 &&
      listRanges(session.accountId, conversationKey).length === 0 &&
      fetchedAtSeconds(scope) !== null;
  }

  const window = selectMessageWindow(session.accountId, conversationKey, beforeOrd, params.count);

  let windowMinOrd: bigint | null = null;
  let windowMinId: string | null = null;
  for (const row of window) {
    if (windowMinOrd === null || row.ord < windowMinOrd) {
      windowMinOrd = row.ord;
      windowMinId = row.messageId;
    }
  }

  const bottomOrd = windowMinOrd ?? beforeOrd;
  const rowsBelow =
    bottomOrd === null ? 0 : countMessagesBelow(session.accountId, conversationKey, bottomOrd);

  let hasMore: boolean;
  if (rowsBelow > 0) {
    hasMore = true;
  } else if (bottomOrd === null) {
    hasMore = !reachedStartHint;
  } else {
    const range = findRangeContaining(session.accountId, conversationKey, bottomOrd);
    hasMore = range ? !range.reachedStart : !reachedStartHint;
  }

  return {
    conversationKey,
    messages: window
      .filter((row) => !isNoticeRow(row))
      .map((row) => toWeiboMessage(row, session.ownUserId)),
    hasMore,
    // The cursor comes from the raw window, so a page of system notices still pages forward.
    nextCursor: windowMinId,
    upstream: upstreamStatusFor(scope, failure),
  };
}

export interface ReadPollResult {
  conversationKey: ConversationKey;
  newMessages: WeiboMessage[];
  upstream: UpstreamStatus;
}

export async function readLatestMessages(
  session: ServerSession,
  params: { id: string; isGroup: boolean }
): Promise<ReadPollResult> {
  const result = await readMessages(session, {
    id: params.id,
    isGroup: params.isGroup,
    before: null,
    count: POLL_PAGE_COUNT,
  });
  return {
    conversationKey: result.conversationKey,
    newMessages: result.messages,
    upstream: result.upstream,
  };
}

function toContactSnapshotRow(raw: RawWeiboContact): ContactSnapshotRow | null {
  const userId = raw.user?.id;
  if (userId === undefined || userId === null || !/^[1-9]\d*$/.test(String(userId))) {
    return null;
  }
  const conversationKey = buildConversationKey(String(userId), raw.user?.type === 2);
  const lastMessageId = raw.message ? messageIdOf(raw.message) : "";
  const lastMessageOrd = lastMessageId ? tryMessageOrdFromId(lastMessageId) : null;
  return {
    conversationKey,
    rawJson: JSON.stringify(raw),
    unreadCount: Number(raw.unread_count) || 0,
    lastMessageId: lastMessageId.length > 0 ? lastMessageId : null,
    lastMessageOrd,
  };
}

export interface ReadContactsResult {
  contacts: WeiboContact[];
  upstream: UpstreamStatus;
}

export async function readContacts(session: ServerSession): Promise<ReadContactsResult> {
  const scope = contactsScope(session.accountId);
  let failure: WeiboApiError | null = null;

  if (isStale(scope, CONTACTS_TTL_MS)) {
    try {
      await singleFlight(scope, async () => {
        const rawContacts = await fetchRawContacts(session.cookie);
        const rows = rawContacts
          .map(toContactSnapshotRow)
          .filter((row): row is ContactSnapshotRow => row !== null);
        replaceContactsSnapshot(session.accountId, rows, nowSeconds());
        markFetched(scope);
      });
    } catch (error: unknown) {
      failure = classifyFailure(error, countStoredContacts(session.accountId));
    }
  }

  const storedContacts = listStoredContacts(session.accountId).map(
    (row) => JSON.parse(row.rawJson) as RawWeiboContact
  );

  return {
    contacts: filterAndNormalizeContacts(storedContacts, session.ownUserId),
    upstream: upstreamStatusFor(scope, failure),
  };
}

export interface SearchMessagesParams {
  query: string;
  conversationKey: string | null;
  count: number;
}

/** Local-only substring search; it never touches upstream (ADR-0003 HTTP table). */
export function searchMessages(
  session: ServerSession,
  params: SearchMessagesParams
): SearchHit[] {
  const hits = searchPreservedText(
    session.accountId,
    params.query,
    params.conversationKey,
    params.count
  );
  return hits
    .filter((hit) => !isNoticeRow(hit))
    .map((hit) => ({
      conversationKey: hit.conversationKey as ConversationKey,
      message: toWeiboMessage(hit, session.ownUserId),
    }));
}

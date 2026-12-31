import type { SearchFilter } from "@/types/api";
import type { RecallResult } from "@/domain/im/recall";
import { type QuoteFailureReason, WeiboContact, type WeiboMessage, type WeiboReaction } from "@/types/im";
import type {
  ContactsResponse,
  ConversationSearchCursor,
  ConversationSearchPage,
  MessagesResponse,
  PollResponse,
  PollGap,
  ReadResponse,
  UpstreamStatus,
} from "@/types/api";
import { splitGroupReply } from "@/domain/im/message-quote";
import { SEARCH_RESULT_LIMIT } from "@/domain/im/search";
import { makeConversationKey } from "@/domain/im/conversation";
import type { UploadKind } from "@/domain/im/upload";

export type { ContactsResponse, MessagesResponse, PollResponse, ReadResponse, UpstreamStatus };

export type SendMessageRequest = {
  accountId: string;
  conversationKey: string;
} & ({ text: string; replyTo?: string } | { kind: UploadKind; file: File });

export class ImTransportError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "ImTransportError";
    this.status = status;
    this.code = code;
  }
}

function assertIdentity(payload: Record<string, unknown>, expectedAccountId?: string, expectedConversationKey?: string) {
  if (!payload || typeof payload !== "object" || typeof payload.accountId !== "string" || !payload.accountId) {
    throw new ImTransportError("Missing response account identity", 502, "PROTOCOL_ERROR");
  }
  if (expectedAccountId && payload.accountId !== expectedAccountId) {
    throw new ImTransportError("Account mismatch in response", 409, "ACCOUNT_MISMATCH");
  }
  if (expectedConversationKey && payload.conversationKey !== expectedConversationKey) {
    throw new ImTransportError("Conversation mismatch in response", 409, "CONVERSATION_MISMATCH");
  }
}

function assertMessageList(messages: unknown): asserts messages is WeiboMessage[] {
  if (!Array.isArray(messages) || messages.some(message => !message ||
      !["string", "number"].includes(typeof message.id) || !String(message.id))) {
    throw new ImTransportError("Invalid message list response", 502, "PROTOCOL_ERROR");
  }
}

export async function reactionChoices(accountId: string, signal: AbortSignal) {
  const response = await fetch("/api/weibo/like", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ accountId, action: "choices" }),
  });
  if (!response.ok) throw new Error("无法获取回应配置");
  const payload = await response.json();
  assertIdentity(payload, accountId);
  return payload.names;
}

export async function postLike(accountId: string, conversationKey: string, messageId: string, selected: boolean | null, name: string): Promise<WeiboReaction[]> {
  const response = await fetch("/api/weibo/like", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accountId, conversationKey, messageId, selected, name, action: selected === null ? "refresh" : "toggle" }),
  });
  if (!response.ok) {
    const details = await extractErrorDetails(response);
    throw new ImTransportError(details.message, response.status, details.code);
  }
  const payload = await response.json();
  assertIdentity(payload, accountId, conversationKey);
  if (payload.ok !== true || payload.messageId !== messageId || !Array.isArray(payload.reactions)) {
    throw new ImTransportError("未收到消息的回应状态", 502, "PROTOCOL_ERROR");
  }
  return payload.reactions;
}

export async function postMessage(message: SendMessageRequest): Promise<void> {
  let body: BodyInit;
  let headers: HeadersInit | undefined;
  if ("file" in message) {
    const data = new FormData();
    data.set("accountId", message.accountId);
    data.set("conversationKey", message.conversationKey);
    data.set("kind", message.kind);
    data.set("file", message.file);
    body = data;
  } else {
    headers = { "Content-Type": "application/json" };
    body = JSON.stringify(message);
  }
  const response = await fetch("/api/weibo/send", {
    method: "POST",
    headers,
    body,
  });
  if (!response.ok) {
    const details = await extractErrorDetails(response);
    throw new ImTransportError(details.message, response.status, details.code);
  }
  const payload = await response.json();
  assertIdentity(payload, message.accountId, message.conversationKey);
  if (payload.ok !== true) {
    throw new ImTransportError("未收到微博发送确认", 502, "PROTOCOL_ERROR");
  }
}

/**
 * Read-through responses no longer say where the rows came from; they say whether Weibo was
 * reachable for this read (ADR-0003). Both fields are part of the contract, so a payload without
 * them is a protocol error rather than a silently degraded success.
 */
function assertEnvelope(payload: Record<string, unknown>): UpstreamStatus {
  if (payload.ok !== true) {
    throw new ImTransportError("Response is not a success envelope", 502, "PROTOCOL_ERROR");
  }
  const upstream = payload.upstream;
  if (!upstream || typeof upstream !== "object" || Array.isArray(upstream)) {
    throw new ImTransportError("Missing upstream status in response", 502, "PROTOCOL_ERROR");
  }
  const status = (upstream as Record<string, unknown>).status;
  const fetchedAt = (upstream as Record<string, unknown>).fetchedAt;
  const upstreamError = (upstream as Record<string, unknown>).error;
  if (status !== "ok" && status !== "unreachable") {
    throw new ImTransportError("Invalid upstream status in response", 502, "PROTOCOL_ERROR");
  }
  if (fetchedAt !== null && typeof fetchedAt !== "number") {
    throw new ImTransportError("Invalid upstream fetch timestamp", 502, "PROTOCOL_ERROR");
  }
  if (upstreamError !== undefined &&
      (!upstreamError || typeof upstreamError !== "object" ||
       typeof (upstreamError as Record<string, unknown>).code !== "string")) {
    throw new ImTransportError("Invalid upstream error in response", 502, "PROTOCOL_ERROR");
  }
  return upstream as unknown as UpstreamStatus;
}

async function extractErrorDetails(response: Response): Promise<{ message: string; code: string }> {
  const fallbackStatusText = "HTTP " + String(response.status);
  try {
    const errorJson = await response.json();
    if (errorJson && typeof errorJson === "object") {
      const nestedError = errorJson.error;
      if (nestedError && typeof nestedError === "object") {
        return {
          message: nestedError.message || fallbackStatusText,
          code: nestedError.code || "API_ERROR",
        };
      }
      if (typeof errorJson.message === "string") {
        return {
          message: errorJson.message,
          code: typeof errorJson.code === "string" ? errorJson.code : "API_ERROR",
        };
      }
    }
  } catch {
    try {
      const plainText = await response.text();
      if (plainText && plainText.trim().length > 0) {
        return {
          message: plainText.trim(),
          code: "HTTP_ERROR",
        };
      }
    } catch {
      return {
        message: fallbackStatusText,
        code: "NETWORK_ERROR",
      };
    }
  }
  return {
    message: fallbackStatusText,
    code: "HTTP_ERROR",
  };
}

export async function fetchContacts(options?: {
  signal?: AbortSignal;
  expectedAccountId?: string;
  recallFor?: { accountId: string; conversationKey: string };
}): Promise<ContactsResponse> {
  const target = options?.recallFor;
  const response = await fetch("/api/weibo/contacts", {
    method: "GET",
    headers: target ? { "X-Recall-Account": target.accountId, "X-Recall-Conversation": target.conversationKey } : undefined,
    signal: options?.signal,
  });

  if (!response.ok) {
    const details = await extractErrorDetails(response);
    throw new ImTransportError(details.message, response.status, details.code);
  }

  const payload = await response.json();
  assertIdentity(payload, options?.expectedAccountId);
  const upstream = assertEnvelope(payload);
  if (!Array.isArray(payload.contacts) || payload.contacts.some((contact: WeiboContact) =>
    !contact?.user || ![1, 2].includes(contact.user.type || 0) || !contact.user.id || !contact.message ||
    !Number.isFinite(contact.unread_count) || contact.unread_count < 0)) {
    throw new ImTransportError("Invalid contacts response", 502, "PROTOCOL_ERROR");
  }
  const contactsList = Array.isArray(payload.contacts) ? payload.contacts : [];
  const accountId = payload.accountId;

  if (payload.accountId && options?.expectedAccountId && payload.accountId !== options.expectedAccountId) {
    throw new ImTransportError("Account mismatch in contacts response", 409, "ACCOUNT_MISMATCH");
  }

  return {
    ok: true,
    accountId,
    contacts: contactsList,
    activeRecall: target && target.accountId === accountId && target.conversationKey === payload.activeRecall?.conversationKey
      ? payload.activeRecall : undefined,
    upstream,
  };
}

export interface TimelinePage {
  messages: WeiboMessage[];
  older: string | null;
  newer: string | null;
}

async function localReadError(response: Response, fallback: string) {
  if (response.status === 401 || response.status === 409) {
    const { message, code } = await extractErrorDetails(response);
    return new ImTransportError(message, response.status, code);
  }
  return new Error(fallback);
}

export async function fetchTimelineWindow(accountId: string, conversationKey: string, ids: string[],
  signal: AbortSignal): Promise<{ messages: WeiboMessage[]; revision: string }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted();
    const response = await fetch("/api/weibo/timeline", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal,
      body: JSON.stringify({ accountId, conversationKey, ids }),
    });
    if (!response.ok) throw await localReadError(response, "本地消息读取失败");
    const payload = await response.json();
    signal.throwIfAborted();
    assertIdentity(payload, accountId, conversationKey);
    assertMessageList(payload.messages);
    const requested = new Set(ids);
    if (payload.ok !== true || typeof payload.revision !== "string" || !payload.revision ||
        payload.messages.some((row: WeiboMessage) => !requested.delete(String(row.id)))) {
      throw new ImTransportError("Invalid timeline window", 502, "PROTOCOL_ERROR");
    }
    // A suspended navigation can outlive a committed edit or deletion.
    if (payload.revision === await fetchSearchRevision(accountId, conversationKey, signal)) return payload;
  }
  throw new Error("本地消息已更新，请重试");
}

export async function fetchTimeline(accountId: string, conversationKey: string, messageId: string,
  direction: "around" | "older" | "newer", signal: AbortSignal, localOnly = false): Promise<TimelinePage | null> {
  const query = new URLSearchParams({ accountId, conversationKey, messageId, direction });
  if (localOnly) query.set("localOnly", "true");
  const response = await fetch("/api/weibo/timeline?" + query, { signal });
  if (!response.ok) {
    const details = await extractErrorDetails(response);
    throw new ImTransportError(details.message, response.status, details.code);
  }
  const payload = await response.json();
  assertIdentity(payload, accountId, conversationKey);
  const page = payload.page;
  if (page === null) return null;
  assertMessageList(page.messages);
  if (![page.older, page.newer].every(cursor => cursor === null ||
    (typeof cursor === "string" && /^[1-9]\d{0,18}$/.test(cursor)))) {
    throw new ImTransportError("Invalid timeline cursor", 502, "PROTOCOL_ERROR");
  }
  return page;
}

export async function fetchQuoteRecord(accountId: string, conversationKey: string, messageId: string,
  upstream: boolean, resolveReply: boolean, signal: AbortSignal): Promise<{
    messages: WeiboMessage[]; inferredSourceId?: string; explanation?: QuoteFailureReason;
  }> {
  const query = new URLSearchParams({ accountId, conversationKey, messageId, upstream: String(upstream), resolveReply: String(resolveReply) });
  const response = await fetch("/api/weibo/quote-record?" + query, { signal });
  if (!response.ok) {
    const details = await extractErrorDetails(response);
    throw new ImTransportError(details.message, response.status, details.code);
  }
  const payload = await response.json();
  assertIdentity(payload, accountId, conversationKey);
  assertMessageList(payload.messages);
  const inferredSourceId = payload.inferredSourceId;
  if (inferredSourceId !== undefined && (typeof inferredSourceId !== "string" ||
    !/^[1-9]\d{0,18}$/.test(inferredSourceId) || BigInt(inferredSourceId) >= BigInt(messageId))) {
    throw new ImTransportError("Invalid inferred source", 502, "PROTOCOL_ERROR");
  }
  if (upstream && resolveReply && conversationKey.startsWith("group:") && !inferredSourceId &&
    payload.reason === "plain_text_without_id" && typeof payload.rawText === "string") {
    const parsed = splitGroupReply(payload.rawText);
    const reply = payload.messages.find((message: WeiboMessage) => String(message.id) === messageId);
    if (parsed && reply?.quote && !reply.quote.id && parsed.reply === (reply.content || reply.text) &&
        parsed.quote.sender === reply.quote.sender && parsed.quote.text === reply.quote.text) {
      return { messages: payload.messages, explanation: { reason: payload.reason, rawText: payload.rawText } };
    }
  }
  return { messages: payload.messages, inferredSourceId };
}

async function requestSearch(accountId: string, conversationKey: string, signal: AbortSignal,
  input: { revisionOnly: true } | { query: string; cursor: ConversationSearchCursor | null; filter?: SearchFilter }) {
  const response = await fetch("/api/weibo/search", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ accountId, conversationKey, ...input }),
  });
  if (!response.ok) throw await localReadError(response, "revisionOnly" in input ? "本地消息读取失败" : "本地搜索失败");
  const result = await response.json();
  assertIdentity(result, accountId, conversationKey);
  if (result.ok !== true || typeof result.revision !== "string" || !result.revision) {
    throw new ImTransportError("Invalid search revision", 502, "PROTOCOL_ERROR");
  }
  return result;
}

export async function fetchSearchRevision(accountId: string, conversationKey: string, signal: AbortSignal): Promise<string> {
  return (await requestSearch(accountId, conversationKey, signal, { revisionOnly: true })).revision;
}

function validSearchCursor(cursor: ConversationSearchCursor | null, direction: ConversationSearchCursor["direction"]) {
  return cursor === null || (cursor?.direction === direction &&
    Number.isSafeInteger(cursor.time) && typeof cursor.messageId === "string");
}

export async function fetchConversationSearch(accountId: string, conversationKey: string,
  query: string, cursor: ConversationSearchCursor | null, signal: AbortSignal, filter?: SearchFilter): Promise<ConversationSearchPage> {
  const page = await requestSearch(accountId, conversationKey, signal, { query, cursor, filter });
  if (!Number.isSafeInteger(page.offset) || page.offset < 0 ||
      !validSearchCursor(page.previous, "newer") || !validSearchCursor(page.next, "older") ||
      !Array.isArray(page.hits) || page.hits.length > SEARCH_RESULT_LIMIT ||
      page.hits.some((hit: ConversationSearchPage["hits"][number]) => !hit || typeof hit.messageId !== "string" ||
        typeof hit.sender !== "string" || typeof hit.text !== "string" || !Number.isFinite(hit.time)) ||
      !Number.isSafeInteger(page.total) || page.matchCount < page.offset + page.hits.length || page.matchCount > page.total ||
      !Number.isSafeInteger(page.matchCount) || !Number.isFinite(page.earliest) ||
      !(page.olderCursor === null || typeof page.olderCursor === "string")) {
    throw new ImTransportError("Invalid local search page", 502, "PROTOCOL_ERROR");
  }
  return page;
}

export async function fetchMessages(params: {
  searchExtension?: boolean;
  id: string | number;
  isGroup: boolean;
  maxMid?: string | number;
  count?: number;
  signal?: AbortSignal;
  expectedAccountId?: string;
}): Promise<MessagesResponse> {
  const expectedConversationKey = makeConversationKey(params.isGroup, params.id);
  const searchParameters = new URLSearchParams();
  searchParameters.set("id", String(params.id));
  searchParameters.set("isGroup", String(params.isGroup));
  searchParameters.set("maxMid", String(params.maxMid || "0"));
  searchParameters.set("count", String(params.count || 20));

  const requestUrl = "/api/weibo/messages?" + searchParameters.toString();
  const response = await fetch(requestUrl, {
    method: "GET",
    headers: params.searchExtension ? { "X-Search-Account": params.expectedAccountId ?? "" } : undefined,
    signal: params.signal,
  });

  if (!response.ok) {
    const details = await extractErrorDetails(response);
    throw new ImTransportError(details.message, response.status, details.code);
  }

  const payload = await response.json();
  assertIdentity(payload, params.expectedAccountId, expectedConversationKey);
  const upstream = assertEnvelope(payload);
  assertMessageList(payload.messages);
  if (typeof payload.hasMore !== "boolean" ||
      !(payload.nextCursor === null || typeof payload.nextCursor === "string")) {
    throw new ImTransportError("Invalid pagination response", 502, "PROTOCOL_ERROR");
  }
  if (params.maxMid && String(params.maxMid) !== "0" && payload.hasMore && payload.nextCursor === null) {
    // A successful upstream read can also stall on the same anchor above a known gap.
    throw new ImTransportError("暂时无法读取更早的历史，请重试", 503, "HISTORY_UNAVAILABLE");
  }
  const messagesList = Array.isArray(payload.messages) ? payload.messages : [];
  const accountId = payload.accountId;
  const conversationKey = payload.conversationKey;

  if (payload.conversationKey && payload.conversationKey !== expectedConversationKey) {
    throw new ImTransportError("Conversation key mismatch in messages response", 409, "CONVERSATION_MISMATCH");
  }

  if (payload.accountId && params.expectedAccountId && payload.accountId !== params.expectedAccountId) {
    throw new ImTransportError("Account mismatch in messages response", 409, "ACCOUNT_MISMATCH");
  }

  return {
    ok: true,
    accountId,
    conversationKey,
    messages: messagesList,
    searchCursor: payload.searchCursor,
    hasMore: Boolean(payload.hasMore),
    nextCursor: payload.nextCursor || null,
    upstream,
  };
}

export async function fetchPoll(params: {
  activeId: string | number;
  isGroup: boolean;
  after?: string;
  gap?: PollGap;
  sinceTime?: number;
  signal?: AbortSignal;
  expectedAccountId?: string;
}): Promise<PollResponse> {
  const expectedConversationKey = makeConversationKey(params.isGroup, params.activeId);
  const searchParameters = new URLSearchParams();
  searchParameters.set("activeId", String(params.activeId));
  searchParameters.set("isGroup", String(params.isGroup));
  searchParameters.set("sinceTime", String(params.sinceTime || 0));
  if (params.after) searchParameters.set("after", params.after);
  if (params.gap) {
    searchParameters.set("gapBefore", params.gap.before);
    searchParameters.set("gapHead", params.gap.head);
  }

  const requestUrl = "/api/weibo/poll?" + searchParameters.toString();
  const response = await fetch(requestUrl, {
    method: "GET",
    signal: params.signal,
  });

  if (!response.ok) {
    const details = await extractErrorDetails(response);
    throw new ImTransportError(details.message, response.status, details.code);
  }

  const payload = await response.json();
  assertIdentity(payload, params.expectedAccountId, expectedConversationKey);
  const upstream = assertEnvelope(payload);
  assertMessageList(payload.newMessages);
  if (payload.leadingPreview !== undefined) assertMessageList([payload.leadingPreview]);
  if (payload.backfill !== undefined) {
    assertMessageList(payload.backfill?.messages);
    const cursor = payload.backfill.resumeAfter;
    if (cursor !== null && (typeof cursor !== "string" || !/^[1-9]\d*$/.test(cursor))) {
      throw new ImTransportError("Invalid backfill cursor", 502, "PROTOCOL_ERROR");
    }
    const gap = payload.backfill.gap;
    if (gap !== undefined && (typeof gap?.stalled !== "boolean" || typeof gap.before !== "string" ||
        typeof gap.head !== "string" || !/^[1-9]\d*$/.test(gap.before) || !/^[1-9]\d*$/.test(gap.head))) {
      throw new ImTransportError("Invalid backfill boundary", 502, "PROTOCOL_ERROR");
    }
  }
  if (payload.olderCursor !== undefined && (typeof payload.olderCursor !== "string" || !/^[1-9]\d*$/.test(payload.olderCursor))) {
    throw new ImTransportError("Invalid history cursor", 502, "PROTOCOL_ERROR");
  }

  const accountId = payload.accountId;
  const conversationKey = payload.conversationKey;

  if (payload.conversationKey && payload.conversationKey !== expectedConversationKey) {
    throw new ImTransportError("Conversation key mismatch in poll response", 409, "CONVERSATION_MISMATCH");
  }

  if (payload.accountId && params.expectedAccountId && payload.accountId !== params.expectedAccountId) {
    throw new ImTransportError("Account mismatch in poll response", 409, "ACCOUNT_MISMATCH");
  }

  return {
    ok: true,
    accountId,
    conversationKey,
    newMessages: Array.isArray(payload.newMessages) ? payload.newMessages : [],
    readMid: params.isGroup && typeof payload.readMid === "string" && /^[1-9]\d{0,18}$/.test(payload.readMid)
      ? payload.readMid : undefined,
    leadingPreview: params.isGroup ? payload.leadingPreview : undefined,
    backfill: payload.backfill,
    olderCursor: payload.olderCursor,
    upstream,
  };
}

export async function postRead(params: {
  latestId: string;
  id: string | number;
  isGroup: boolean;
  signal?: AbortSignal;
  expectedAccountId: string;
}): Promise<ReadResponse> {
  const expectedConversationKey = makeConversationKey(params.isGroup, params.id);
  const requestBody = JSON.stringify({
    accountId: params.expectedAccountId,
    id: String(params.id),
    isGroup: params.isGroup,
    latestId: params.isGroup ? params.latestId : undefined,
  });

  const response = await fetch("/api/weibo/read", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: requestBody,
    signal: params.signal,
  });

  if (!response.ok) {
    const details = await extractErrorDetails(response);
    throw new ImTransportError(details.message, response.status, details.code);
  }

  const payload = await response.json();
  assertIdentity(payload, params.expectedAccountId, expectedConversationKey);
  if (payload.ok !== true) {
    const errorMessage = payload.error?.message || "Read confirmation failed";
    const errorCode = payload.error?.code || "READ_FAILED";
    throw new ImTransportError(errorMessage, 500, errorCode);
  }

  const accountId = payload.accountId;
  const conversationKey = payload.conversationKey;

  if (payload.conversationKey && payload.conversationKey !== expectedConversationKey) {
    throw new ImTransportError("Conversation key mismatch in read response", 409, "CONVERSATION_MISMATCH");
  }

  if (payload.accountId && params.expectedAccountId && payload.accountId !== params.expectedAccountId) {
    throw new ImTransportError("Account mismatch in read response", 409, "ACCOUNT_MISMATCH");
  }

  return {
    ok: true,
    accountId,
    conversationKey,
  };
}

export async function postRecall(accountId: string, conversationKey: string, messageId: string, refresh: boolean): Promise<RecallResult> {
  const response = await fetch("/api/weibo/recall", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ accountId, conversationKey, messageId, action: refresh ? "refresh" : "recall" }),
  });
  if (!response.ok) return { state: "pending" };
  const payload = await response.json();
  assertIdentity(payload, accountId, conversationKey);
  if (payload.messageId === messageId) {
    if (payload.state === "confirmed" && payload.message?.kind === "recalled" && String(payload.message.id) === messageId) {
      return { state: "confirmed", message: payload.message };
    }
    if (!refresh && payload.state === "expired") return { state: "expired" };
    if (!refresh && payload.state === "rejected") return { state: "rejected", reason: payload.reason };
  }
  return { state: "pending" };
}

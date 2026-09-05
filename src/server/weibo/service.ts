import { WeiboContact, WeiboMessage } from "@/types/im";
import {
  buildContactsUrl,
  buildGroupMessagesUrl,
  buildDirectMessagesUrl,
  buildGroupReadRequest,
  buildDirectMessageReadRequest,
  checkBusinessError,
  verifyReadSuccess,
} from "./protocol";
import {
  RawWeiboMsg,
  RawWeiboContact,
  normalizeMessageList,
  filterAndNormalizeContacts,
} from "./normalize";
import {
  UpstreamNetworkError,
  SessionExpiredError,
  UpstreamTimeoutError,
  UpstreamProtocolError,
} from "./errors";

function extractMessages(payload: unknown, isGroup: boolean, conversationId: string): RawWeiboMsg[] {
  checkBusinessError(payload);
  const record = payload as Record<string, unknown>;
  const messages = record[isGroup ? "messages" : "direct_messages"];
  if (!Array.isArray(messages)) throw new UpstreamProtocolError("Missing message array in upstream response");
  for (const message of messages) {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      throw new UpstreamProtocolError("Invalid message record");
    }
    const identifier = message.id ?? message.mid;
    if (!/^[0-9]+$/.test(String(identifier)) ||
        (typeof identifier === "number" && !Number.isSafeInteger(identifier))) {
      throw new UpstreamProtocolError("Missing or unsafe message identifier");
    }
    if (isGroup && message.gid !== undefined && String(message.gid) !== conversationId) {
      throw new UpstreamProtocolError("Message belongs to another conversation");
    }
  }
  return messages;
}

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

export async function fetchUpstreamJson(
  targetUrl: string,
  cookie: string,
  timeoutMilliseconds: number
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(targetUrl, {
      cache: "no-store",
      redirect: "manual",
      headers: {
        Cookie: cookie,
        Referer: "https://api.weibo.com/chat",
        "User-Agent": DEFAULT_USER_AGENT,
      },
      signal: AbortSignal.timeout(timeoutMilliseconds),
    });
  } catch (fetchError: unknown) {
    if (fetchError instanceof DOMException && fetchError.name === "TimeoutError") {
      throw new UpstreamTimeoutError();
    }
    const message =
      fetchError instanceof Error ? fetchError.message : "Upstream request failed";
    throw new UpstreamNetworkError(message);
  }

  if (response.status === 401 || response.status === 403) {
    throw new SessionExpiredError();
  }

  if (!response.ok) {
    throw new UpstreamNetworkError(
      `Upstream HTTP error: status ${response.status} ${response.statusText}`
    );
  }

  try {
    return await response.json();
  } catch {
    throw new UpstreamNetworkError("Upstream returned non-JSON response");
  }
}

export async function getContacts(
  cookie: string,
  ownUserId?: string
): Promise<WeiboContact[]> {
  const targetUrl = buildContactsUrl();
  const payload = await fetchUpstreamJson(targetUrl, cookie, 8000);
  checkBusinessError(payload);

  const payloadRecord = payload as Record<string, unknown>;
  if (!Array.isArray(payloadRecord.contacts)) {
    throw new UpstreamProtocolError("Missing contacts array in upstream response");
  }
  const rawContacts = payloadRecord.contacts as RawWeiboContact[];

  return filterAndNormalizeContacts(rawContacts, ownUserId);
}

export async function getMessages(
  cookie: string,
  params: {
    id: string;
    isGroup: boolean;
    maxMid: string;
    count: number;
  },
  ownUserId?: string
): Promise<{
  messages: WeiboMessage[];
  hasMore: boolean;
  nextCursor: string | null;
}> {
  const targetUrl = params.isGroup
    ? buildGroupMessagesUrl(params.id, params.count, params.maxMid)
    : buildDirectMessagesUrl(params.id, params.count, params.maxMid);

  const payload = await fetchUpstreamJson(targetUrl, cookie, 8000);
  const rawMessages = extractMessages(payload, params.isGroup, params.id);

  const rawCount = rawMessages.length;
  const hasMore = rawCount >= params.count;

  let nextCursor: string | null = null;
  if (hasMore && rawCount > 0) {
    const oldestRawMessage = [...rawMessages].sort((first, second) => {
      const firstId = BigInt(first.id ?? first.mid ?? 0);
      const secondId = BigInt(second.id ?? second.mid ?? 0);
      return firstId < secondId ? -1 : firstId > secondId ? 1 : 0;
    })[0];
    const cursorValue = oldestRawMessage.id || oldestRawMessage.mid;
    nextCursor = cursorValue !== undefined && cursorValue !== null ? String(cursorValue) : null;
  }

  const normalizedMessages = normalizeMessageList(rawMessages, ownUserId);

  return {
    messages: normalizedMessages,
    hasMore,
    nextCursor,
  };
}

export async function pollMessages(
  cookie: string,
  params: {
    activeId: string;
    isGroup: boolean;
    sinceTime: number;
  },
  ownUserId?: string
): Promise<WeiboMessage[]> {
  const targetUrl = params.isGroup
    ? buildGroupMessagesUrl(params.activeId, 20, "0")
    : buildDirectMessagesUrl(params.activeId, 20, "0");

  const payload = await fetchUpstreamJson(targetUrl, cookie, 5000);
  const rawMessages = extractMessages(payload, params.isGroup, params.activeId);

  const normalizedMessages = normalizeMessageList(rawMessages, ownUserId);

  return normalizedMessages;
}

export async function markConversationRead(
  cookie: string,
  params: {
    id: string;
    isGroup: boolean;
  }
): Promise<void> {
  const requestConfig = params.isGroup
    ? buildGroupReadRequest(params.id)
    : buildDirectMessageReadRequest(params.id);

  let response: Response;
  try {
    response = await fetch(requestConfig.url, {
      method: "POST",
      cache: "no-store",
      redirect: "manual",
      headers: {
        Cookie: cookie,
        Referer: "https://api.weibo.com/chat",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": DEFAULT_USER_AGENT,
      },
      body: requestConfig.body,
      signal: AbortSignal.timeout(6000),
    });
  } catch (postError: unknown) {
    if (postError instanceof DOMException && postError.name === "TimeoutError") {
      throw new UpstreamTimeoutError();
    }
    const message =
      postError instanceof Error ? postError.message : "Read request failed";
    throw new UpstreamNetworkError(message);
  }

  if (response.status === 401 || response.status === 403) {
    throw new SessionExpiredError();
  }

  if (!response.ok) {
    throw new UpstreamNetworkError(
      `Read request HTTP status error: ${response.status}`
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new UpstreamNetworkError("Read confirmation returned non-JSON response");
  }

  verifyReadSuccess(payload);
}

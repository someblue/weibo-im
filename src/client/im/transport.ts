import { WeiboContact, WeiboMessage } from "@/types/im";
import { makeConversationKey } from "@/domain/im/conversation";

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

function assertMessageList(messages: unknown) {
  if (!Array.isArray(messages) || messages.some(message => !message ||
      !["string", "number"].includes(typeof message.id) || !String(message.id))) {
    throw new ImTransportError("Invalid message list response", 502, "PROTOCOL_ERROR");
  }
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

export interface ContactsResponse {
  source: string;
  accountId: string;
  contacts: WeiboContact[];
}

export async function fetchContacts(options?: {
  signal?: AbortSignal;
  expectedAccountId?: string;
}): Promise<ContactsResponse> {
  const response = await fetch("/api/weibo/contacts", {
    method: "GET",
    signal: options?.signal,
  });

  if (!response.ok) {
    const details = await extractErrorDetails(response);
    throw new ImTransportError(details.message, response.status, details.code);
  }

  const payload = await response.json();
  assertIdentity(payload, options?.expectedAccountId);
  if (payload.source !== "live" || !Array.isArray(payload.contacts) || payload.contacts.some((contact: WeiboContact) =>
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
    source: payload.source || "live",
    accountId,
    contacts: contactsList,
  };
}

export interface MessagesResponse {
  source: string;
  accountId: string;
  conversationKey: string;
  messages: WeiboMessage[];
  hasMore: boolean;
  nextCursor: string | null;
}

export async function fetchMessages(params: {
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
    signal: params.signal,
  });

  if (!response.ok) {
    const details = await extractErrorDetails(response);
    throw new ImTransportError(details.message, response.status, details.code);
  }

  const payload = await response.json();
  assertIdentity(payload, params.expectedAccountId, expectedConversationKey);
  assertMessageList(payload.messages);
  if (payload.source !== "live" || typeof payload.hasMore !== "boolean" ||
      !(payload.nextCursor === null || typeof payload.nextCursor === "string")) {
    throw new ImTransportError("Invalid pagination response", 502, "PROTOCOL_ERROR");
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
    source: payload.source || "live",
    accountId,
    conversationKey,
    messages: messagesList,
    hasMore: Boolean(payload.hasMore),
    nextCursor: payload.nextCursor || null,
  };
}

export interface PollResponse {
  ok: boolean;
  accountId: string;
  conversationKey: string;
  newMessages: WeiboMessage[];
}

export async function fetchPoll(params: {
  activeId: string | number;
  isGroup: boolean;
  sinceTime?: number;
  signal?: AbortSignal;
  expectedAccountId?: string;
}): Promise<PollResponse> {
  const expectedConversationKey = makeConversationKey(params.isGroup, params.activeId);
  const searchParameters = new URLSearchParams();
  searchParameters.set("activeId", String(params.activeId));
  searchParameters.set("isGroup", String(params.isGroup));
  searchParameters.set("sinceTime", String(params.sinceTime || 0));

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
  assertMessageList(payload.newMessages);
  if (payload.ok !== true) throw new ImTransportError("Invalid poll response", 502, "PROTOCOL_ERROR");
  if (payload.ok === false) {
    const errorMessage = payload.error?.message || "Poll request failed";
    const errorCode = payload.error?.code || "POLL_FAILED";
    throw new ImTransportError(errorMessage, 500, errorCode);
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
  };
}

export interface ReadResponse {
  ok: boolean;
  accountId: string;
  conversationKey: string;
}

export async function postRead(params: {
  id: string | number;
  isGroup: boolean;
  signal?: AbortSignal;
  expectedAccountId?: string;
}): Promise<ReadResponse> {
  const expectedConversationKey = makeConversationKey(params.isGroup, params.id);
  const requestBody = JSON.stringify({
    id: String(params.id),
    isGroup: params.isGroup,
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

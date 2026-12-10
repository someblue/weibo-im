import type { ConversationKey } from "@/types/api";
import {
  buildContactsUrl,
  buildGroupMessagesUrl,
  buildDirectMessagesUrl,
  buildGroupReadRequest,
  buildDirectMessageReadRequest,
  checkBusinessError,
  verifyReadSuccess,
} from "./protocol";
import { nativeAirborneNotice, readGroupNotices } from "./group-notices";
import { RawWeiboMsg, RawWeiboContact } from "./normalize";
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
    // This property is our SQLite projection of verified envelope metadata.
    delete message.groupNotice;
    const identifier = message.id ?? message.mid;
    if (!/^[0-9]+$/.test(String(identifier)) ||
        (typeof identifier === "number" && !Number.isSafeInteger(identifier))) {
      throw new UpstreamProtocolError("Missing or unsafe message identifier");
    }
    if (isGroup && message.gid !== undefined && String(message.gid) !== conversationId) {
      throw new UpstreamProtocolError("Message belongs to another conversation");
    }
  }
  if (isGroup) {
    const notices = readGroupNotices(record.significant_msgs, "history", conversationId);
    for (const message of messages) {
      const notice = notices[String(message.mid ?? message.id)] ?? nativeAirborneNotice(message);
      if (notice) message.groupNotice = notice;
    }
  }
  return messages;
}

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

export async function fetchUpstreamJson(
  targetUrl: string,
  cookie: string,
  timeoutMilliseconds: number,
  form?: URLSearchParams | FormData
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(targetUrl, {
      method: form ? "POST" : "GET",
      body: form,
      cache: "no-store",
      redirect: "manual",
      headers: {
        Cookie: cookie,
        Referer: "https://api.weibo.com/chat",
        ...(form && { Origin: "https://api.weibo.com" }),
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

  // Weibo reports an expired credential as HTTP 200 with error_code 21301; 403 is also its
  // rate-limit and risk-control answer, so it is an upstream failure, not a session verdict.
  if (response.status === 401) {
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

/** The two WebIM endpoints acknowledge sends with different message-id fields. */
export async function sendMessage(
  cookie: string,
  conversationKey: ConversationKey,
  text: string,
  attachment?: { fid: string; mediaType: 1 | 5 },
  replyTo?: string
): Promise<void> {
  const [kind, id] = conversationKey.split(":");
  const group = kind === "group";
  const url = group
    ? "https://api.weibo.com/webim/groupchat/send_message.json"
    : "https://api.weibo.com/webim/2/direct_messages/new.json";
  const form = new URLSearchParams({ source: "209678993", is_encoded: "0" });
  // Native group replies use source_mid. Keep the reference in annotations too because
  // WebIM group history returns annotations even when it omits the native relationship.
  const reference = replyTo ? { source_msg_id: replyTo } : undefined;
  if (replyTo) form.set(group ? "source_mid" : "source_msg_id", replyTo);
  if (attachment) {
    form.set("fids", attachment.fid);
    form.set("media_type", String(attachment.mediaType));
  }
  if (group) {
    form.set("id", id);
    form.set("content", text);
    if (attachment) form.set("return_detail", "1");
    else form.set("media_type", "0");
    form.set("annotations", JSON.stringify({ webchat: 1, clientid: "", ...reference }));
  } else {
    form.set("uid", id);
    form.set("text", text);
    form.set("decodetime", "1");
    form.set("extensions", JSON.stringify({ clientid: "", ...reference }));
  }

  const payload = await fetchUpstreamJson(url, cookie, 8000, form);
  checkBusinessError(payload);
  const receipt = payload as Record<string, unknown>;
  const messageId = group ? receipt.mid : receipt.id;
  const recipient = group ? receipt.gid : receipt.recipient_id;
  const hasMessageId = typeof messageId === "string"
    ? /^[1-9]\d*$/.test(messageId)
    : typeof messageId === "number" && Number.isInteger(messageId) && messageId > 0;
  if (!hasMessageId || (recipient !== undefined && String(recipient) !== id)) {
    throw new UpstreamProtocolError("Weibo did not confirm delivery to this conversation");
  }
}

/**
 * Upstream access returns raw records: the read-through service persists them verbatim and runs
 * `normalizeMessage` at read time, so normalization can change without a migration (ADR-0003).
 */
export async function fetchRawContacts(cookie: string): Promise<RawWeiboContact[]> {
  const payload = await fetchUpstreamJson(buildContactsUrl(), cookie, 8000);
  checkBusinessError(payload);

  const payloadRecord = payload as Record<string, unknown>;
  if (!Array.isArray(payloadRecord.contacts)) {
    throw new UpstreamProtocolError("Missing contacts array in upstream response");
  }
  return payloadRecord.contacts as RawWeiboContact[];
}

export async function setGroupLike(cookie: string, gid: string, mid: string, selected: boolean) {
  const form = new URLSearchParams({ source: "209678993", gid, mid, attitude: "good", type: selected ? "1" : "2" });
  const receipt = await fetchUpstreamJson("https://api.weibo.com/webim/groupchat/attitude.json", cookie, 8000, form);
  checkBusinessError(receipt);
  if ((receipt as Record<string, unknown>).result !== true) throw new UpstreamProtocolError("微博未确认点赞状态");
}

export async function fetchRawMessages(
  cookie: string,
  params: {
    id: string;
    isGroup: boolean;
    maxMid: string;
    count: number;
  },
  timeoutMilliseconds = 8000
): Promise<RawWeiboMsg[]> {
  const targetUrl = params.isGroup
    ? buildGroupMessagesUrl(params.id, params.count, params.maxMid)
    : buildDirectMessagesUrl(params.id, params.count, params.maxMid);

  const payload = await fetchUpstreamJson(targetUrl, cookie, timeoutMilliseconds);
  return extractMessages(payload, params.isGroup, params.id);
}

/** Only a group history response includes the upstream read boundary. */
export async function fetchBannerHistory(cookie: string, groupId: string, maxMid: string) {
  const payload = await fetchUpstreamJson(buildGroupMessagesUrl(groupId, 50, maxMid), cookie, 8000);
  const messages = extractMessages(payload, true, groupId);
  const cursor = (payload as Record<string, unknown>).last_read_mid;
  const readMid = (typeof cursor === "string" || Number.isSafeInteger(cursor)) && /^\d+$/.test(String(cursor))
    ? BigInt(String(cursor)) : null;
  return { messages, readMid };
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

  if (response.status === 401) {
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

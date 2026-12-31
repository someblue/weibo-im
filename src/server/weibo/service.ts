import type { ConversationKey } from "@/types/api";
import {
  buildContactsUrl,
  buildGroupMessagesUrl,
  buildGroupMessageUrl,
  buildDirectMessagesUrl,
  buildGroupReadRequest,
  buildDirectMessageReadRequest,
  checkBusinessError,
  verifyReadSuccess,
} from "./protocol";
import { nativeAirborneNotice, readGroupNotices } from "./group-notices";
import { RawWeiboMsg, RawWeiboContact, matchesQuoteSender, referenceId } from "./normalize";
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
  form?: URLSearchParams | FormData,
  readJson: (response: Response) => Promise<unknown> = response => response.json(),
  signal?: AbortSignal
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
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMilliseconds)]) : AbortSignal.timeout(timeoutMilliseconds),
    });
  } catch (fetchError: unknown) {
    signal?.throwIfAborted();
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
    return await readJson(response);
  } catch {
    throw new UpstreamNetworkError("Upstream returned non-JSON response");
  }
}

const messageIdFields = new Set(["id", "mid", "gid", "recipient_id", "from_uid", "sender_id", "source_mid", "source_msg_id"]);

// Keep ordinary numbers compatible with existing consumers. Recover large integer IDs from
// the original JSON token, and retain noncanonical tokens for the identifier validator to reject.
function parseMessageJson(text: string, onDuplicateKeys?: () => void, readBoundary = false): unknown {
  let parsedKeys = 0;
  // Array elements are visited before their parent key is known. Retain their exact
  // numeric tokens only for attachment arrays, leaving unrelated JSON unchanged.
  const tokens = new WeakMap<unknown[], Map<string, string>>();
  const result = JSON.parse(text, function (this: unknown, key, value, context?: { source?: string }) {
    // Trust the integer token, never a rounded number or the result of coercing 4.0 / 4e0.
    if (readBoundary && key === "last_read_mid" && typeof value === "number") return context?.source ?? null;
    if (Array.isArray(this) && typeof value === "number" && context?.source &&
        (!Number.isSafeInteger(value) || String(value) !== context.source)) {
      const entries = tokens.get(this) ?? new Map<string, string>();
      entries.set(key, context.source);
      tokens.set(this, entries);
    }
    if (key === "att_ids" && Array.isArray(value)) {
      const entries = tokens.get(value);
      if (entries) return value.map((id, index) => entries.get(String(index)) ?? id);
    }
    if (onDuplicateKeys && value && typeof value === "object" && !Array.isArray(value)) {
      parsedKeys += Object.keys(value).length;
    }
    if (typeof value !== "number" || !messageIdFields.has(key)) return value;
    if (Number.isSafeInteger(value) && String(value) === context?.source) return value;
    return context?.source ?? value;
  });
  if (onDuplicateKeys) {
    // In valid JSON only an object member name is followed by a colon. Match *all* string
    // tokens, including values, so escaped quotes/colons inside a value cannot look like keys.
    let wireKeys = 0;
    for (const token of text.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?/g)) {
      if (token[1]) wireKeys++;
    }
    if (wireKeys !== parsedKeys) onDuplicateKeys();
  }
  return result;
}

async function readMessageJson(response: Response) {
  return parseMessageJson(await response.text());
}

/** Known receipt envelopes may arrive as objects or serialized objects. An unreadable
 * envelope cannot establish an exact relationship, even when the POST itself succeeded. */
function receiptEnvelope(value: unknown): Record<string, unknown> | undefined {
  if (value == null || value === "") return {};
  if (typeof value === "string") {
    let ambiguous = false;
    try { value = parseMessageJson(value, () => { ambiguous = true; }); }
    catch { return; }
    if (ambiguous) return;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}

/** The two WebIM endpoints acknowledge sends with different message-id fields. */
export async function sendMessage(
  cookie: string,
  conversationKey: ConversationKey,
  text: string,
  attachment?: { fid: string; mediaType: 1 | 5 },
  replyTo?: string,
  ownUserId?: string
): Promise<{ mid: string; verified: boolean; quoteId?: string }> {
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

  let ambiguousKeys = false;
  const payload = await fetchUpstreamJson(url, cookie, 8000, form,
    async response => parseMessageJson(await response.text(), () => { ambiguousKeys = true; }));
  const receipt = payload as Record<string, unknown>;
  try {
    checkBusinessError(payload);
  } catch (error) {
    // A failure flag alongside an outgoing ID cannot establish non-delivery.
    if (ambiguousKeys || receipt?.mid != null || receipt?.id != null || receipt?.idstr != null) {
      throw new UpstreamProtocolError("Conflicting delivery receipt");
    }
    throw error;
  }
  const messageId = referenceId(group ? receipt.mid : receipt.id);
  const recipient = group ? receipt.gid : receipt.recipient_id;
  const successFlags: readonly unknown[] = [true, 1, "1", "true"];
  const failed = [receipt.result, receipt.ok].some(flag => flag !== undefined && !successFlags.includes(flag));
  if (!messageId || failed || (recipient !== undefined && referenceId(recipient) !== id)) {
    throw new UpstreamProtocolError("Weibo did not confirm delivery to this conversation");
  }

  // Some acknowledgements confirm a send without identifying the conversation. Only bind
  // a reply when the receipt itself confirms the destination and its identity is consistent.
  const unverified = { mid: messageId, verified: false };
  if (ambiguousKeys || recipient === undefined || messageId === replyTo) return unverified;
  const aliases = [group ? receipt.id : receipt.mid, receipt.idstr];
  if (aliases.some(alias => alias !== undefined && referenceId(alias) !== messageId)) return unverified;
  const annotations = receiptEnvelope(receipt.annotations);
  const extensions = receiptEnvelope(receipt.extensions);
  const groupInfo = receiptEnvelope(receipt.group_chat_xinfo);
  const sourceMessage = receiptEnvelope(receipt.source_msg);
  const fromUser = receiptEnvelope(receipt.from_user);
  const sender = receiptEnvelope(receipt.sender);
  if (!annotations || !extensions || !groupInfo || !sourceMessage || !fromUser || !sender) return unverified;
  if (matchesQuoteSender({ ...receipt, sender, from_user: fromUser }, ownUserId) === false) return unverified;
  if (!replyTo) return { mid: messageId, verified: true };
  const sources = [receipt.source_msg_id, groupInfo.source_mid, receipt.source_mid,
    sourceMessage.id, sourceMessage.mid, annotations.source_msg_id, extensions.source_msg_id];
  if (sources.some(source => source !== undefined && referenceId(source) !== replyTo)) return unverified;
  return { mid: messageId, verified: true, quoteId: messageId };
}

/**
 * Upstream access returns raw records: the read-through service persists them verbatim and runs
 * `normalizeMessage` at read time, so normalization can change without a migration (ADR-0003).
 */
export async function fetchRawContacts(cookie: string): Promise<RawWeiboContact[]> {
  const payload = await fetchUpstreamJson(buildContactsUrl(), cookie, 8000, undefined, readMessageJson);
  checkBusinessError(payload);

  const payloadRecord = payload as Record<string, unknown>;
  if (!Array.isArray(payloadRecord.contacts)) {
    throw new UpstreamProtocolError("Missing contacts array in upstream response");
  }
  return payloadRecord.contacts as RawWeiboContact[];
}

export async function fetchReactionConfig(cookie: string) {
  const payload = await fetchUpstreamJson("https://api.weibo.com/webim/query_primary_info.json?source=209678993", cookie, 5000);
  checkBusinessError(payload);
  return (payload as { attitude_config?: { attitudes?: unknown } }).attitude_config?.attitudes;
}

export async function setGroupLike(cookie: string, gid: string, mid: string, selected: boolean, attitude: string) {
  const form = new URLSearchParams({ source: "209678993", gid, mid, attitude, type: selected ? "1" : "2" });
  const receipt = await fetchUpstreamJson("https://api.weibo.com/webim/groupchat/attitude.json", cookie, 8000, form);
  checkBusinessError(receipt);
  if ((receipt as Record<string, unknown>).result !== true) throw new UpstreamProtocolError("微博未确认回应状态");
}

export async function fetchRawMessagePage(
  cookie: string,
  params: {
    id: string;
    isGroup: boolean;
    maxMid: string;
    count: number;
    signal?: AbortSignal;
  },
  timeoutMilliseconds = 8000
): Promise<{ messages: RawWeiboMsg[]; readMid?: string }> {
  const targetUrl = params.isGroup
    ? buildGroupMessagesUrl(params.id, params.count, params.maxMid)
    : buildDirectMessagesUrl(params.id, params.count, params.maxMid);

  const latestGroup = params.isGroup && params.maxMid === "0";
  let ambiguous = false;
  const payload = await fetchUpstreamJson(targetUrl, cookie, timeoutMilliseconds, undefined,
    latestGroup ? async response => parseMessageJson(await response.text(), () => { ambiguous = true; }, true) : readMessageJson,
    params.signal);
  const messages = extractMessages(payload, params.isGroup, params.id);
  // An ambiguous success flag does not invalidate readable rows, but it
  // cannot authorize suppressing a notification.
  const record = payload as Record<string, unknown>;
  const readMid = latestGroup && !ambiguous && [record.result, record.ok].every(flag =>
    flag === undefined || flag === true || flag === 1 || flag === "1" || flag === "true")
    ? referenceId(record.last_read_mid) : undefined;
  return { messages, readMid };
}

export async function fetchRawMessages(...args: Parameters<typeof fetchRawMessagePage>) {
  return (await fetchRawMessagePage(...args)).messages;
}

/** Detail may lack the history sender profile. Never overwrite a full history row with it. */
export async function fetchGroupMessageDetail(cookie: string, gid: string, mid: string, signal?: AbortSignal) {
  const payload = await fetchUpstreamJson(buildGroupMessageUrl(gid, mid), cookie, 8000, undefined, readMessageJson, signal);
  checkBusinessError(payload);
  const message = (payload as { message?: RawWeiboMsg }).message;
  if (!message) return;
  if (referenceId(message.gid) !== gid || referenceId(message.id ?? message.mid) !== mid ||
    (message.mid !== undefined && referenceId(message.mid) !== mid)) {
    throw new UpstreamProtocolError("Unexpected group message identity");
  }
  return message;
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

/** Only a matching receipt authorizes a local tombstone. Never retry this POST. */
export async function recallText(cookie: string, key: ConversationKey, mid: string) {
  const [kind, id] = key.split(":");
  const gid = kind === "group" ? id : undefined;
  const path = gid ? "groupchat" : "2/direct_messages";
  const form = new URLSearchParams({ source: "209678993" });
  if (gid) {
    form.set("gid", gid);
    form.set("mid", mid);
  } else form.set("id", mid);
  let ambiguous = false;
  const payload = await fetchUpstreamJson(`https://api.weibo.com/webim/${path}/recall.json`, cookie, 8000, form,
    async response => parseMessageJson(await response.text(), () => { ambiguous = true; })) as Record<string, unknown>;
  if (ambiguous || !payload || typeof payload !== "object") return { state: "pending" } as const;
  const reason = [payload.error, payload.msg, payload.message, payload.error_msg, payload.errmsg, payload.info]
    .find(value => typeof value === "string" && value.trim());
  if (typeof reason === "string" && /只能撤销三分钟之内的消息|无法撤回超过\s*3\s*分钟的消息|recall msg not allowed, over 3 mins/i.test(reason)) {
    return { state: "expired" } as const;
  }
  try {
    checkBusinessError(payload);
  } catch (error) {
    if (error instanceof SessionExpiredError) return { state: "rejected", reason: "登录已失效" } as const;
    // Never forward arbitrary upstream text (it may echo credentials or request data).
    const safe = typeof reason === "string" && /^[\u3400-\u9fff，。！、 ]{1,60}$/.test(reason) ? reason : undefined;
    return { state: "rejected", reason: safe } as const;
  }
  const receipt = (gid ? payload.info : payload) as Record<string, unknown> | undefined;
  if (payload.ok === false || payload.ok === 0 ||
      (receipt?.mid != null && referenceId(receipt.mid) !== mid) ||
      (!gid && receipt?.recipient_id != null && referenceId(receipt.recipient_id) !== id) ||
      (gid && (payload.result !== true || referenceId(receipt?.gid) !== gid)) ||
      (!gid && (payload.result !== undefined || payload.code !== undefined)) ||
      referenceId(receipt?.id) !== mid || typeof receipt?.recall_text !== "string" || !receipt.recall_text.trim()) {
    return { state: "pending" } as const;
  }
  return { state: "confirmed", notice: receipt.recall_text } as const;
}

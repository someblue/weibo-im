import {
  UpstreamBusinessError,
  UpstreamProtocolError,
  SessionExpiredError,
} from "./errors";

export function buildContactsUrl(): string {
  const timestamp = Date.now();
  return `https://api.weibo.com/webim/2/direct_messages/contacts.json?special_source=3&add_virtual_user=3,4&is_include_group=0&need_back=0,0&is_include_folder=1&count=50&source=209678993&t=${timestamp}`;
}

export function buildGroupMessagesUrl(
  id: string,
  count: number,
  maxMid: string
): string {
  const timestamp = Date.now();
  return `https://api.weibo.com/webim/groupchat/query_messages.json?convert_emoji=1&query_sender=1&count=${count}&id=${encodeURIComponent(id)}&max_mid=${encodeURIComponent(maxMid)}&source=209678993&t=${timestamp}`;
}

export function buildDirectMessagesUrl(
  id: string,
  count: number,
  maxMid: string
): string {
  const timestamp = Date.now();
  return `https://api.weibo.com/webim/2/direct_messages/conversation.json?convert_emoji=1&count=${count}&max_id=${encodeURIComponent(maxMid)}&uid=${encodeURIComponent(id)}&is_include_group=0&from_contacts=1&source=209678993&t=${timestamp}`;
}

export function buildGroupReadRequest(id: string): { url: string; body: string } {
  return {
    url: "https://api.weibo.com/webim/groupchat/clear_unread.json",
    body: `id=${encodeURIComponent(id)}&source=209678993`,
  };
}

export function buildDirectMessageReadRequest(id: string): { url: string; body: string } {
  return {
    url: "https://api.weibo.com/webim/2/direct_messages/set_unread_count.json",
    body: `type=2&is_folder=1&uid=${encodeURIComponent(id)}&source=209678993`,
  };
}

export function checkBusinessError(payload: unknown): void {
  if (!payload || typeof payload !== "object") {
    throw new UpstreamProtocolError("Invalid response from Weibo upstream");
  }

  const record = payload as Record<string, unknown>;

  if (record.error_code !== undefined || record.error !== undefined) {
    const errorCodeString = String(record.error_code || "UPSTREAM_ERROR");
    if (
      // WebIM returns HTTP 200 with 21301 for an expired/invalid Cookie.
      errorCodeString === "21301" ||
      errorCodeString === "21315" ||
      errorCodeString === "21327" ||
      errorCodeString === "21332"
    ) {
      throw new SessionExpiredError();
    }
    throw new UpstreamBusinessError("Weibo rejected the operation", /^[A-Za-z0-9_-]{1,64}$/.test(errorCodeString) ? errorCodeString : "UPSTREAM_ERROR");
  }

  if (record.errno !== undefined && record.errno !== 0) {
    throw new UpstreamBusinessError("Weibo rejected the operation", "UPSTREAM_ERROR");
  }

  if (record.result === false || record.result === "false") {
    throw new UpstreamBusinessError(
      "Upstream operation returned failure result",
      "OPERATION_FAILED"
    );
  }
}

export function verifyReadSuccess(payload: unknown): void {
  checkBusinessError(payload);

  const record = payload as Record<string, unknown>;

  const hasResultTrue =
    record.result === true || record.result === "true" || record.result === 1;

  const hasLastReadMid =
    (typeof record.last_read_mid === "string" &&
      record.last_read_mid.trim().length > 0) ||
    (typeof record.last_read_mid === "number" && record.last_read_mid > 0);

  if (!hasResultTrue && !hasLastReadMid) {
    throw new UpstreamProtocolError(
      "Upstream read confirmation did not match a verified success shape"
    );
  }
}

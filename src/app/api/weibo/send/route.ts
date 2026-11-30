import type { NextRequest } from "next/server";
import { invalidateAfterSend } from "@/server/im/read-through";
import { InvalidParamsError, SessionMissingError, WeiboApiError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import { sendTextMessage } from "@/server/weibo/service";
import { getServerSession } from "@/server/weibo/session";
import { parseConversationKeyParam } from "@/server/weibo/validation";

export async function POST(request: NextRequest) {
  // The standalone server's internal nextUrl host can differ from the WebView's loopback Host.
  const host = request.headers.get("host");
  if (!host || request.headers.get("origin") !== `${request.nextUrl.protocol}//${host}`) {
    return toErrorResponse(new WeiboApiError("Cross-origin sends are not permitted", 403, "FORBIDDEN"));
  }
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return toErrorResponse(new InvalidParamsError("Message body must be JSON"));
  }
  const body: unknown = await request.json().catch(() => null);
  try {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new InvalidParamsError("Expected a message object");
    }
    const { accountId, conversationKey, text } = body as Record<string, unknown>;
    const target = parseConversationKeyParam(conversationKey);
    if (!target || typeof text !== "string" || !text.trim()) {
      throw new InvalidParamsError("A conversation and non-empty message are required");
    }
    const session = getServerSession();
    if (!session) throw new SessionMissingError();
    if (session.accountId !== accountId) {
      throw new WeiboApiError("The active Weibo account has changed", 409, "ACCOUNT_MISMATCH");
    }
    await sendTextMessage(session.cookie, target, text);
    await invalidateAfterSend(session.accountId, target);
    return jsonResponse({ ok: true, accountId: session.accountId, conversationKey: target });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

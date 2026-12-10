import type { NextRequest } from "next/server";
import { readQuoteRecord } from "@/server/im/read-through";
import { InvalidParamsError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import { sessionForAccount } from "@/server/weibo/mutation";
import { parseBooleanParam, parseConversationKeyParam, parseStringId } from "@/server/weibo/validation";

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const session = sessionForAccount(params.get("accountId"));
    const key = parseConversationKeyParam(params.get("conversationKey"));
    if (!key) throw new InvalidParamsError("Missing conversation key");
    const id = parseStringId(params.get("messageId"), "messageId");
    const messages = await readQuoteRecord(session, key, id, parseBooleanParam(params.get("upstream"), "upstream"));
    return jsonResponse({ ok: true, accountId: session.accountId, conversationKey: key, messages });
  } catch (error) {
    return toErrorResponse(error);
  }
}

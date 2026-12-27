import type { NextRequest } from "next/server";
import { MESSAGE_RENDER_WINDOW_SIZE } from "@/domain/im/message";
import { projectWindow, readTimeline } from "@/server/im/timeline";
import { runInTransaction } from "@/server/store";
import { storedWindow } from "@/server/store/messages";
import { InvalidParamsError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import { requireLocalOrigin, sessionForAccount } from "@/server/weibo/mutation";
import { parseConversationKeyParam, parseStringId } from "@/server/weibo/validation";

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const session = sessionForAccount(params.get("accountId"));
    const key = parseConversationKeyParam(params.get("conversationKey"));
    const id = parseStringId(params.get("messageId"), "messageId");
    const direction = params.get("direction");
    if (!key || (direction !== "around" && direction !== "older" && direction !== "newer")) {
      throw new InvalidParamsError("Invalid timeline query");
    }
    const page = await readTimeline(session, key, id, direction, request.signal);
    return jsonResponse({ ok: true, accountId: session.accountId, conversationKey: key, page });
  } catch (error) {
    return toErrorResponse(error);
  }
}

// Previously displayed IDs are not evidence of continuous history. Even if a
// deletion invalidated a range, the other rows can still be read locally.
export async function POST(request: NextRequest) {
  try {
    requireLocalOrigin(request);
    const input = await request.json().catch(() => null);
    const session = sessionForAccount(input?.accountId);
    const key = parseConversationKeyParam(input.conversationKey);
    if (!key || !Array.isArray(input.ids) || !input.ids.length || input.ids.length > MESSAGE_RENDER_WINDOW_SIZE) {
      throw new InvalidParamsError("Invalid timeline window");
    }
    const ids = input.ids.map((value: unknown) => parseStringId(value, "messageId"));
    const messages = runInTransaction(() => projectWindow(session, key, storedWindow(session.accountId, key, ids)));
    return jsonResponse({ ok: true, accountId: session.accountId, conversationKey: key, messages });
  } catch (error) {
    return toErrorResponse(error);
  }
}

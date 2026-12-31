import { withDesktopView } from "@/server/accounts/desktop";
import type { NextRequest } from "next/server";
import { MESSAGE_RENDER_WINDOW_SIZE } from "@/domain/im/message";
import { searchRevision } from "@/server/im/conversation-search";
import { runInTransaction } from "@/server/store";
import { storedWindow } from "@/server/store/messages";
import { projectWindow, readTimeline } from "@/server/im/timeline";
import { InvalidParamsError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import { requireLocalOrigin, sessionForAccount } from "@/server/weibo/mutation";
import { parseConversationKeyParam, parseStringId } from "@/server/weibo/validation";

export const GET = withDesktopView(async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const session = sessionForAccount(params.get("accountId"));
    const key = parseConversationKeyParam(params.get("conversationKey"));
    const id = parseStringId(params.get("messageId"), "messageId");
    const direction = params.get("direction");
    if (!key || (direction !== "around" && direction !== "older" && direction !== "newer")) {
      throw new InvalidParamsError("Invalid timeline query");
    }
    const page = await readTimeline(session, key, id, direction, request.signal, params.get("localOnly") === "true");
    sessionForAccount(session.accountId);
    return jsonResponse({ ok: true, accountId: session.accountId, conversationKey: key, page });
  } catch (error) {
    return toErrorResponse(error);
  }
});

// Reproject only the IDs of the window being restored. No older-page reads,
// network requests, or assumptions about coverage after a deletion.
export const POST = withDesktopView(async function POST(request: NextRequest) {
  try {
    requireLocalOrigin(request);
    const input = await request.json().catch(() => null);
    const session = sessionForAccount(input?.accountId);
    const accountId = session.accountId;
    const key = parseConversationKeyParam(input.conversationKey);
    if (!key || !Array.isArray(input.ids) || !input.ids.length || input.ids.length > MESSAGE_RENDER_WINDOW_SIZE) {
      throw new InvalidParamsError("Invalid timeline window");
    }
    const ids = input.ids.map((id: unknown) => parseStringId(id, "messageId"));
    const result = runInTransaction(() => ({
      messages: projectWindow(session, key, storedWindow(accountId, key, ids), true),
      revision: searchRevision(accountId, key),
    }));
    sessionForAccount(accountId);
    return jsonResponse({ ok: true, accountId, conversationKey: key, ...result });
  } catch (error) {
    return toErrorResponse(error);
  }
});

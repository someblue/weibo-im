import { withDesktopView } from "@/server/accounts/desktop";
import { NextRequest } from "next/server";
import type { MessagesResponse } from "@/types/api";
import { getServerSession } from "@/server/weibo/session";
import { readMessages } from "@/server/im/read-through";
import {
  buildConversationKey,
  parseStringId,
  parseBooleanParam,
  parseMaxMid,
  parsePaginationCount,
} from "@/server/weibo/validation";
import { olderSearchCursor } from "@/server/im/conversation-search";
import { SessionMissingError, WeiboApiError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";

export const dynamic = "force-dynamic";

export const GET = withDesktopView(async function GET(request: NextRequest) {
  const session = getServerSession();
  if (!session) {
    return toErrorResponse(new SessionMissingError());
  }

  const searchParams = request.nextUrl.searchParams;

  try {
    const targetId = parseStringId(searchParams.get("id"), "id");
    const isGroup = parseBooleanParam(searchParams.get("isGroup"), "isGroup");
    const maxMid = parseMaxMid(searchParams.get("maxMid"));
    const count = parsePaginationCount(searchParams.get("count"), 20, 100);

    const searchAccount = request.headers.get("X-Search-Account");
    if (searchAccount !== null) {
      if (searchAccount !== session.accountId) {
        throw new WeiboApiError("Account changed", 409, "ACCOUNT_MISMATCH");
      }
      if (maxMid !== olderSearchCursor(searchAccount, buildConversationKey(targetId, isGroup))) {
        throw new WeiboApiError("本地消息范围已更新，请重试", 409, "CURSOR_CHANGED");
      }
    }

    const result = await readMessages(session, {
      id: targetId,
      fresh: searchParams.get("fresh") === "true",
      isGroup,
      before: maxMid === "0" ? null : maxMid,
      count,
    });

    const body: MessagesResponse = {
      ok: true,
      accountId: session.accountId,
      conversationKey: result.conversationKey,
      messages: result.messages,
      hasMore: result.hasMore,
      nextCursor: result.nextCursor,
      searchCursor: searchAccount === null ? undefined : olderSearchCursor(searchAccount, result.conversationKey),
      upstream: result.upstream,
    };
    return jsonResponse(body);
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
});

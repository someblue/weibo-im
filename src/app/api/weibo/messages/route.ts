import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/server/weibo/session";
import { getMessages } from "@/server/weibo/service";
import {
  parseStringId,
  parseBooleanParam,
  parseMaxMid,
  parsePaginationCount,
  buildConversationKey,
} from "@/server/weibo/validation";
import { SessionMissingError, toErrorResponse } from "@/server/weibo/errors";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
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

    const result = await getMessages(
      session.cookie,
      {
        id: targetId,
        isGroup,
        maxMid,
        count,
      },
      session.ownUserId
    );

    const conversationKey = buildConversationKey(targetId, isGroup);

    return NextResponse.json({
      source: "live",
      accountId: session.accountId,
      conversationKey,
      messages: result.messages,
      hasMore: result.hasMore,
      nextCursor: result.nextCursor,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/server/weibo/session";
import { pollMessages } from "@/server/weibo/service";
import {
  parseStringId,
  parseBooleanParam,
  parseSinceTime,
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
    const activeId = parseStringId(searchParams.get("activeId"), "activeId");
    const isGroup = parseBooleanParam(searchParams.get("isGroup"), "isGroup");
    const sinceTime = parseSinceTime(searchParams.get("sinceTime"));

    const newMessages = await pollMessages(
      session.cookie,
      {
        activeId,
        isGroup,
        sinceTime,
      },
      session.ownUserId
    );

    const conversationKey = buildConversationKey(activeId, isGroup);

    return NextResponse.json({
      ok: true,
      accountId: session.accountId,
      conversationKey,
      newMessages,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

import { NextRequest } from "next/server";
import type { SearchResponse } from "@/types/api";
import { getServerSession } from "@/server/weibo/session";
import { searchMessagesAsync } from "@/server/im/read-through";
import {
  parseConversationKeyParam,
  parsePaginationCount,
  parseSearchQuery,
} from "@/server/weibo/validation";
import { SessionMissingError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = getServerSession();
  if (!session) {
    return toErrorResponse(new SessionMissingError());
  }

  const searchParams = request.nextUrl.searchParams;

  try {
    const query = parseSearchQuery(searchParams.get("q"));
    const conversationKey = parseConversationKeyParam(searchParams.get("key"));
    const count = parsePaginationCount(searchParams.get("count"), 20, 100);

    const body: SearchResponse = {
      ok: true,
      accountId: session.accountId,
      query,
      hits: await searchMessagesAsync(session, { query, conversationKey, count }),
    };
    return jsonResponse(body);
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

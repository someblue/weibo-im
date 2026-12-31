import { withDesktopView } from "@/server/accounts/desktop";
import { z } from "zod";
import { NextRequest } from "next/server";
import type { SearchResponse } from "@/types/api";
import { getServerSession } from "@/server/weibo/session";
import { searchMessagesAsync } from "@/server/im/read-through";
import {
  parseConversationKeyParam,
  parsePaginationCount,
  parseSearchQuery,
} from "@/server/weibo/validation";
import { searchConversation, searchRevision } from "@/server/im/conversation-search";
import { requireLocalOrigin, sessionForAccount } from "@/server/weibo/mutation";
import { InvalidParamsError, SessionMissingError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";

const selection = z.object({
  kind:z.enum(["file","media","sender","date"]),
  start:z.int().optional(),end:z.int().optional(),uid:z.string().max(32).optional(),
  days:z.array(z.int()).max(32).optional(),
});

export const dynamic = "force-dynamic";

export const GET = withDesktopView(async function GET(request: NextRequest) {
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
});

// Keep desktop queries out of request URLs and access logs. The CLI GET
// contract (including cross-conversation searches) stays separate.
export const POST = withDesktopView(async function POST(request: NextRequest) {
  try {
    requireLocalOrigin(request);
    const input = await request.json().catch(() => null);
    const session = sessionForAccount(input?.accountId);
    const conversationKey = parseConversationKeyParam(input.conversationKey);
    if (conversationKey && input.revisionOnly === true) {
      return jsonResponse({ ok: true, accountId: session.accountId, conversationKey,
        revision: searchRevision(session.accountId, conversationKey) });
    }
    const cursor = input.cursor ?? null;
    if (!conversationKey || typeof input.query !== "string" ||
        (cursor !== null && (typeof cursor.messageId !== "string" || !Number.isSafeInteger(cursor.time) ||
          (cursor.direction !== "older" && cursor.direction !== "newer")))) {
      throw new InvalidParamsError("Invalid conversation search");
    }
    const parsed = selection.optional().safeParse(input.filter);
    if (!parsed.success) throw new InvalidParamsError("Invalid search filter");
    const page = await searchConversation(session, conversationKey, input.query.trim(), cursor, request.signal, parsed.data);
    sessionForAccount(session.accountId);
    return jsonResponse({ ok: true, accountId: session.accountId, conversationKey, ...page });
  } catch (error) {
    return toErrorResponse(error);
  }
});

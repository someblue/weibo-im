import { withDesktopView } from "@/server/accounts/desktop";
import { NextRequest } from "next/server";
import type { PollResponse } from "@/types/api";
import { getServerSession } from "@/server/weibo/session";
import { readLatestMessages } from "@/server/im/read-through";
import {
  parseStringId,
  parseBooleanParam,
  parseSinceTime,
} from "@/server/weibo/validation";
import { SessionMissingError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";

export const dynamic = "force-dynamic";

export const GET = withDesktopView(async function GET(request: NextRequest) {
  const session = getServerSession();
  if (!session) {
    return toErrorResponse(new SessionMissingError());
  }

  const searchParams = request.nextUrl.searchParams;

  try {
    const activeId = parseStringId(searchParams.get("activeId"), "activeId");
    const isGroup = parseBooleanParam(searchParams.get("isGroup"), "isGroup");
    // Validated for contract stability only: a wall-clock second is not a reliable cursor
    // (ADR-0001), so the poll serves the same latest page the store read-through produces.
    parseSinceTime(searchParams.get("sinceTime"));

    const after = searchParams.has("after") ? parseStringId(searchParams.get("after"), "after") : undefined;
    const gap = searchParams.has("gapBefore") ? {
      before: parseStringId(searchParams.get("gapBefore"), "gapBefore"),
      head: parseStringId(searchParams.get("gapHead"), "gapHead"),
    } : undefined;
    const result = await readLatestMessages(session, { id: activeId, isGroup, after, gap });

    const body: PollResponse = {
      ok: true,
      accountId: session.accountId,
      ...result,
    };
    return jsonResponse(body);
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
});

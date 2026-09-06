import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/server/weibo/session";
import { desktopOrigin } from "@/server/desktop/origin";
import { markConversationRead } from "@/server/weibo/service";
import {
  parseStringId,
  parseBooleanParam,
  buildConversationKey,
} from "@/server/weibo/validation";
import { SessionMissingError, InvalidParamsError } from "@/server/weibo/errors";
import { toErrorResponse } from "@/server/weibo/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const session = getServerSession();
  if (!session) {
    return toErrorResponse(new SessionMissingError());
  }
  const origin = request.headers.get("origin");
  if (origin && origin !== (desktopOrigin() ?? request.nextUrl.origin)) {
    return NextResponse.json({ ok: false, error: { code: "FORBIDDEN_ORIGIN", message: "Cross-origin read requests are not permitted" } }, { status: 403 });
  }
  const contentType = request.headers.get("content-type");
  if (contentType && !contentType.toLowerCase().startsWith("application/json")) {
    return toErrorResponse(new InvalidParamsError("Content-Type must be application/json"));
  }

  let bodyRecord: Record<string, unknown>;
  try {
    const rawBody = await request.json();
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return toErrorResponse(
        new InvalidParamsError("Request body must be a JSON object")
      );
    }
    bodyRecord = rawBody as Record<string, unknown>;
  } catch {
    return toErrorResponse(
      new InvalidParamsError("Invalid JSON in request body")
    );
  }

  try {
    const targetId = parseStringId(bodyRecord.id, "id");
    const isGroup = parseBooleanParam(bodyRecord.isGroup, "isGroup");

    await markConversationRead(session.cookie, {
      id: targetId,
      isGroup,
    });

    const conversationKey = buildConversationKey(targetId, isGroup);

    return NextResponse.json({
      ok: true,
      accountId: session.accountId,
      conversationKey,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

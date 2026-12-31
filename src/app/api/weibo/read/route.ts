import { withDesktopView } from "@/server/accounts/desktop";
import { NextRequest } from "next/server";
import { sessionForAccount } from "@/server/weibo/mutation";
import { acknowledgeGroupHead } from "@/server/store/contacts";
import { referenceId } from "@/server/weibo/normalize";
import { markConversationRead } from "@/server/weibo/service";
import {
  parseStringId,
  parseBooleanParam,
  buildConversationKey,
} from "@/server/weibo/validation";
import { InvalidParamsError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";

export const dynamic = "force-dynamic";

export const POST = withDesktopView(async function POST(request: NextRequest) {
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
    const session = sessionForAccount(bodyRecord.accountId);
    const latestId = isGroup && referenceId(bodyRecord.latestId);

    await markConversationRead(session.cookie, {
      id: targetId,
      isGroup,
    });

    const conversationKey = buildConversationKey(targetId, isGroup);
    if (latestId) acknowledgeGroupHead(session.accountId, conversationKey, latestId);

    return jsonResponse({
      ok: true,
      accountId: session.accountId,
      conversationKey,
    });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
});

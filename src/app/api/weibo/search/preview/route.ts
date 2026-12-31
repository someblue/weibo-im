import type { NextRequest } from "next/server";
import { withDesktopView } from "@/server/accounts/desktop";
import { galleryPreview } from "@/server/image-proxy/gallery";
import { InvalidParamsError } from "@/server/weibo/errors";
import { toErrorResponse } from "@/server/weibo/http";
import { requireLocalOrigin, sessionForAccount } from "@/server/weibo/mutation";
import { parseConversationKeyParam } from "@/server/weibo/validation";

export const POST = withDesktopView(async function POST(request: NextRequest) {
  try {
    requireLocalOrigin(request);
    const input = await request.json().catch(() => null);
    const session = sessionForAccount(input?.accountId);
    const key = parseConversationKeyParam(input.conversationKey);
    if (!key || typeof input.messageId !== "string" || !/^[0-9]{1,32}$/.test(input.messageId))
      throw new InvalidParamsError("Invalid preview");
    return await galleryPreview(session.accountId, key, input.messageId, request.signal);
  } catch (error) {
    return toErrorResponse(error);
  }
});

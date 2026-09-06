import { NextRequest } from "next/server";
import { closeSession, getSessionDetail, parseSessionId } from "@/server/acp";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: NextRequest, context: RouteContext) {
  try {
    const id = parseSessionId((await context.params).id);
    return jsonResponse(getSessionDetail(id));
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

export async function DELETE(_request: NextRequest, context: RouteContext) {
  try {
    const id = parseSessionId((await context.params).id);
    await closeSession(id);
    return jsonResponse({ ok: true });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

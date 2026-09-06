import { NextRequest } from "next/server";
import { cancelSession, parseSessionId } from "@/server/acp";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** `session/cancel`; permission requests still pending are answered `cancelled` (ADR-0003). */
export async function POST(_request: NextRequest, context: RouteContext) {
  try {
    const id = parseSessionId((await context.params).id);
    await cancelSession(id);
    return jsonResponse({ ok: true });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

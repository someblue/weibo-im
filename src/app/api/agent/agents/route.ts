import { NextRequest } from "next/server";
import { listAgents } from "@/server/acp";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import type { AgentsResponse } from "@/types/agent";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const refresh = request.nextUrl.searchParams.get("refresh") === "1";
  try {
    const body: AgentsResponse = { ok: true, agents: await listAgents(refresh) };
    return jsonResponse(body);
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

import { withDesktopView } from "@/server/accounts/desktop";
import { installedAgents } from "@/server/acp/probe";
import { NextRequest } from "next/server";
import { listAgents, requireAgentRequestOrigin } from "@/server/acp";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import type { AgentsResponse } from "@/types/agent";

export const dynamic = "force-dynamic";

export const GET = withDesktopView(async function GET(request: NextRequest) {
  const refresh = request.nextUrl.searchParams.get("refresh") === "1";
  try {
    requireAgentRequestOrigin(request);
    const body: AgentsResponse = { ok: true, agents: request.nextUrl.searchParams.has("installed")
      ? await installedAgents(refresh) : await listAgents(refresh) };
    return jsonResponse(body);
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
});

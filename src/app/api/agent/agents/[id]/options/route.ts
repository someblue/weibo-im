import { withDesktopView } from "@/server/accounts/desktop";
import { isAgentId } from "@/server/acp/adapters";
import { optionsForAgentModel } from "@/server/acp/probe";
import { requireAgentRequestOrigin } from "@/server/acp/validation";
import { InvalidParamsError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";

export const dynamic = "force-dynamic";

export const GET = withDesktopView(async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    requireAgentRequestOrigin(request);
    const { id } = await context.params;
    const params = new URL(request.url).searchParams;
    const model = params.get("model");
    if (!isAgentId(id) || (model !== null && (!model.trim() || model.length > 200))) {
      throw new InvalidParamsError("Invalid Agent or model");
    }
    const catalog = await optionsForAgentModel(id, model ?? undefined, params.get("refresh") === "1");
    return jsonResponse({ ok: true, ...catalog });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
});

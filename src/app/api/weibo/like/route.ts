import type { NextRequest } from "next/server";
import { invalidateAfterSend, readGroupReactions } from "@/server/im/read-through";
import { activeMessageRaw } from "@/server/store/messages";
import { configuredReactions, supportsReactionPicker } from "@/domain/im/group-reactions";
import { normalizeMessage } from "@/server/weibo/normalize";
import { InvalidParamsError, UpstreamNetworkError, UpstreamTimeoutError, UpstreamProtocolError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import { requireLocalOrigin, sessionForAccount } from "@/server/weibo/mutation";
import { fetchReactionConfig, setGroupLike } from "@/server/weibo/service";
import { parseConversationKeyParam, parseStringId } from "@/server/weibo/validation";

let cached: { account: string; expires: number; names: Promise<string[]> } | undefined;

function choices(session: ReturnType<typeof sessionForAccount>) {
  if (cached?.account === session.accountId && cached.expires > Date.now()) return cached.names;
  const names = fetchReactionConfig(session.cookie).then(configuredReactions).catch(() => {
    if (cached?.names === names) cached = undefined;
    return ["good"];
  });
  cached = { account: session.accountId, expires: Date.now() + 300_000, names };
  return names;
}

export async function POST(request: NextRequest) {
  try {
    requireLocalOrigin(request);
    const body = await request.json().catch(() => null);
    const session = sessionForAccount(body?.accountId);
    const accountId = session.accountId;
    if (body.action === "choices") return jsonResponse({ accountId, names: await choices(session) });
    const key = parseConversationKeyParam(body.conversationKey);
    const refresh = body.action === "refresh";
    if (body.action !== undefined && !refresh && body.action !== "toggle") throw new InvalidParamsError("无效的回应操作");
    if (!key?.startsWith("group:") || (!refresh && typeof body.selected !== "boolean")) {
      throw new InvalidParamsError("Expected a group conversation and a reaction state");
    }
    const mid = parseStringId(body.messageId, "messageId");
    const raw = activeMessageRaw(accountId, key, mid);
    if (!raw) throw new InvalidParamsError("群消息不存在或已撤回");
    const gid = key.slice(6);
    const name = body.name === undefined ? "good" : body.name;
    if (!refresh) {
      const allowed = supportsReactionPicker(normalizeMessage(JSON.parse(raw))) ? await choices(session) : ["good"];
      if (!allowed.includes(name)) throw new InvalidParamsError("此消息不支持该回应");
      sessionForAccount(accountId);
      if (!activeMessageRaw(accountId, key, mid)) throw new InvalidParamsError("群消息不存在或已撤回");
      try {
        await setGroupLike(session.cookie, gid, mid, body.selected, name);
      } catch (error) {
        // The upstream may have committed before the connection failed. Only read back.
        if (!(error instanceof UpstreamTimeoutError || error instanceof UpstreamNetworkError)) throw error;
      }
      await invalidateAfterSend(accountId, key);
    }
    const reactions = await readGroupReactions(session, gid, mid);
    if (!refresh && reactions.some(item => item.name === name && item.selected) !== body.selected) {
      throw new UpstreamProtocolError("回应未确认");
    }
    return jsonResponse({ ok: true, accountId, conversationKey: key, messageId: mid, reactions });
  } catch (error) {
    return toErrorResponse(error);
  }
}

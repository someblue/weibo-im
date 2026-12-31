import { flightKey } from "@/server/im/history-queue";
import { storeGlobals } from "@/server/store/globals";
import { binding } from "@/server/accounts/registry";
import { withDesktopView } from "@/server/accounts/desktop";
import type { NextRequest } from "next/server";
import { invalidateAfterSend, readGroupReactions } from "@/server/im/read-through";
import { storedMessage } from "@/server/store/messages";
import { configuredReactions, canReactToMessage } from "@/domain/im/group-reactions";
import { visibleMessage } from "@/server/im/history";
import { InvalidParamsError, UpstreamNetworkError, UpstreamTimeoutError, UpstreamProtocolError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import { requireLocalOrigin, sessionForAccount } from "@/server/weibo/mutation";
import { fetchReactionConfig, setGroupLike } from "@/server/weibo/service";
import { parseConversationKeyParam, parseStringId } from "@/server/weibo/validation";

let cached: { account: string; expires: number; names: Promise<string[]> } | undefined;

function choices(session: ReturnType<typeof sessionForAccount>) {
  const account = flightKey(session.accountId);
  if (cached?.account === account && cached.expires > Date.now()) return cached.names;
  const names = fetchReactionConfig(session.cookie).then(raw => {
    const available = configuredReactions(raw);
    if (!available.length) throw new UpstreamProtocolError("暂时无法获取表情");
    return available;
  }).catch(error => {
    if (cached?.names === names) cached = undefined;
    throw error;
  });
  cached = { account, expires: Date.now() + 300_000, names };
  return names;
}

// Desktop and CLI writes to the same message must include their own read-back
// before the next mutation. A failed request must not poison the queue.
async function inOrder<T>(key: string, work: () => Promise<T>): Promise<T> {
  const tails = storeGlobals().reactionTails ??= new Map<string, Promise<void>>();
  const previous = tails.get(key);
  const result = (previous ?? Promise.resolve()).then(work);
  const tail = result.then(() => {}, () => {});
  tails.set(key, tail);
  try {
    return await result;
  } finally {
    if (tails.get(key) === tail) tails.delete(key);
  }
}

export const POST = withDesktopView(async function POST(request: NextRequest) {
  try {
    requireLocalOrigin(request);
    const body = await request.json().catch(() => null);
    const active = binding.getStore();
    const target = active?.desktop ? undefined : active;
    // Only the pinned v2 request may omit the desktop's accountId. No toggle or
    // action override: the caller always sets the desired state explicitly.
    if (target && (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
        !body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => !["conversationKey", "messageId", "selected"].includes(key)))) {
      throw new InvalidParamsError("Expected a group message and a like state");
    }
    const session = sessionForAccount(target ? "uid:" + target.uid : body?.accountId);
    const accountId = session.accountId;
    if (body.action === "choices") return jsonResponse({ accountId, names: await choices(session) });
    const key = parseConversationKeyParam(body.conversationKey);
    const refresh = body.action === "refresh";
    if (body.action !== undefined && !refresh && body.action !== "toggle") throw new InvalidParamsError("无效的回应操作");
    if (!key?.startsWith("group:") || (!refresh && typeof body.selected !== "boolean")) {
      throw new InvalidParamsError("Expected a group conversation and a reaction state");
    }
    const mid = parseStringId(body.messageId, "messageId");
    return await inOrder([accountId, key, mid].join("/"), async () => {
      const currentSession = sessionForAccount(accountId);
      const requireTarget = () => {
        const row = storedMessage(accountId, key, mid);
        const message = row && visibleMessage(row, session.ownUserId);
        if (!message || !canReactToMessage(key, message)) throw new InvalidParamsError("此消息不支持表态");
      };
      requireTarget();
      const gid = key.slice(6);
      const name = body.name === undefined ? "good" : body.name;
      if (!refresh) {
        const allowed = await choices(currentSession);
        if (!allowed.includes(name)) throw new InvalidParamsError("此消息不支持该回应");
        const current = sessionForAccount(accountId);
        requireTarget();
        try {
          await setGroupLike(current.cookie, gid, mid, body.selected, name);
        } catch (error) {
          // The upstream may have committed before the connection failed. Only read back.
          if (!(error instanceof UpstreamTimeoutError || error instanceof UpstreamNetworkError)) throw error;
        }
        await invalidateAfterSend(accountId, key);
      }
      const reactions = await readGroupReactions(sessionForAccount(accountId), gid, mid);
      if (!refresh && reactions.some(item => item.name === name && item.selected) !== body.selected) {
        throw new UpstreamProtocolError("回应未确认");
      }
      return jsonResponse({ ok: true, accountId, conversationKey: key, messageId: mid, reactions });
    });
  } catch (error) {
    return toErrorResponse(error);
  }
});

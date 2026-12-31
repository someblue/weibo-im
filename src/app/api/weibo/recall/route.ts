import { withDesktopView } from "@/server/accounts/desktop";
import type { NextRequest } from "next/server";
import { parseConversationKey } from "@/domain/im/conversation";
import { canRecall, type RecallResult } from "@/domain/im/recall";
import { historyPage, messageIdOf, storedPayload, toUpsert, visibleMessage } from "@/server/im/history";
import { singleFlight } from "@/server/im/history-queue";
import { invalidateAfterSend } from "@/server/im/read-through";
import { storedMessage, upsertMessages } from "@/server/store/messages";
import { InvalidParamsError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import { requireLocalOrigin, sessionForAccount } from "@/server/weibo/mutation";
import { matchesQuoteSender, referenceId } from "@/server/weibo/normalize";
import { recallText } from "@/server/weibo/service";
import type { ServerSession } from "@/server/weibo/session";
import { parseConversationKeyParam, parseStringId } from "@/server/weibo/validation";
import type { ConversationKey } from "@/types/api";

async function recall(session: ServerSession, key: ConversationKey, mid: string, refresh: boolean): Promise<RecallResult> {
  const { accountId, ownUserId } = session;
  const row = storedMessage(accountId, key, mid);
  const raw = row && storedPayload(row.rawJson, mid);
  const message = row && visibleMessage(row, ownUserId);
  if (message?.isRecalled) return { state: "confirmed", message };
  const { isGroup, id } = parseConversationKey(key);
  if (!row || !raw || !message || !canRecall(message) || !matchesQuoteSender(raw, ownUserId) ||
      (raw.gid != null && (!isGroup || referenceId(raw.gid) !== id)) ||
      (!isGroup && raw.recipient_id != null && referenceId(raw.recipient_id) !== id) ||
      (Array.isArray(raw.att_ids) && raw.att_ids.length)) {
    throw new InvalidParamsError("只能撤回自己已发送的普通文字或引用回复");
  }

  let result: RecallResult = { state: "pending" };
  let tombstone;
  if (!refresh) {
    const receipt = await recallText(session.cookie, key, mid).catch(() => ({ state: "pending" } as const));
    if (receipt.state === "confirmed") {
      tombstone = toUpsert({ id: mid, time: row.time, sender_id: ownUserId, text: receipt.notice, recall_status: 1 });
    } else result = receipt;
  }
  if (!tombstone && result.state === "pending") {
    // Look up only this identity. A missing row or a stale copy proves nothing.
    const page = await historyPage(session, { id, isGroup, maxMid: String(row.ord + BigInt(1)), count: 2 }).catch(() => []);
    const found = page.find(item => messageIdOf(item) === mid);
    if (found && (found.mid == null || referenceId(found.mid) === mid) &&
        (isGroup || (found.gid == null && (found.recipient_id == null || referenceId(found.recipient_id) === id)))) {
      tombstone = toUpsert(found);
    }
  }
  sessionForAccount(accountId);
  if (tombstone?.isRecalled && storedMessage(accountId, key, mid)) {
    upsertMessages(accountId, key, [tombstone], Math.floor(Date.now() / 1000));
    await invalidateAfterSend(accountId, key);
  }
  const latest = storedMessage(accountId, key, mid);
  const saved = latest && visibleMessage(latest, ownUserId);
  return saved?.isRecalled ? { state: "confirmed", message: saved } : result;
}

export const POST = withDesktopView(async function POST(request: NextRequest) {
  try {
    requireLocalOrigin(request);
    const body = await request.json().catch(() => null);
    const session = sessionForAccount(body?.accountId);
    const { accountId } = session;
    const conversationKey = parseConversationKeyParam(body.conversationKey);
    const messageId = parseStringId(body.messageId, "messageId");
    if (!conversationKey || !referenceId(messageId) || !["recall", "refresh"].includes(body.action)) {
      throw new InvalidParamsError("无效的撤回请求");
    }
    const result = await singleFlight(JSON.stringify(["recall", accountId, conversationKey, messageId, body.action]),
      () => recall(session, conversationKey, messageId, body.action === "refresh"));
    sessionForAccount(accountId);
    return jsonResponse({ accountId, conversationKey, messageId, ...result });
  } catch (error) {
    return toErrorResponse(error);
  }
});

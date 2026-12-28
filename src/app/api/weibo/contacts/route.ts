import type { ContactsResponse } from "@/types/api";
import { getServerSession } from "@/server/weibo/session";
import { getContactConversationKey } from "@/domain/im/conversation";
import { getMessageId, getRecallNotice, isMessageRecalled } from "@/domain/im/message";
import { readContacts, visibleMessage } from "@/server/im/read-through";
import { storedMessage } from "@/server/store/messages";
import { applyBannerFilters } from "@/server/im/banner-filter";
import { SessionMissingError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = getServerSession();
  if (!session) {
    return toErrorResponse(new SessionMissingError());
  }

  try {
    const result = await readContacts(session);
    const contacts = await applyBannerFilters(session, result.contacts);
    // A withdrawn head may already be outside the next poll. Use the same
    // account-scoped projection as history, never the client's cached text.
    for (const contact of contacts) {
      const notice = contact.message;
      if (!isMessageRecalled(notice)) continue;
      const id = getMessageId(notice);
      const row = storedMessage(session.accountId, getContactConversationKey(contact), id);
      const saved = row?.isRecalled && visibleMessage(row, session.ownUserId);
      if (saved && saved.hasRecallArchive && isMessageRecalled(saved) && getMessageId(saved) === id) {
        contact.message = { ...saved, groupNotice: notice.groupNotice,
          recallNotice: getRecallNotice(notice) ?? saved.recallNotice ?? "一条消息已撤回" };
      }
    }
    const body: ContactsResponse = {
      ok: true,
      accountId: session.accountId,
      contacts,
      upstream: result.upstream,
    };
    return jsonResponse(body);
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

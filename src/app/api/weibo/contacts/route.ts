import { withDesktopView } from "@/server/accounts/desktop";
import type { ContactsResponse } from "@/types/api";
import { getServerSession } from "@/server/weibo/session";
import { sessionForAccount } from "@/server/weibo/mutation";
import { getContactConversationKey } from "@/domain/im/conversation";
import { getMessageId, isMessageRecalled } from "@/domain/im/message";
import { readContacts, visibleMessage } from "@/server/im/read-through";
import { storedMessage } from "@/server/store/messages";
import { applyBannerFilters } from "@/server/im/banner-filter";
import { SessionMissingError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";

export const dynamic = "force-dynamic";

export const GET = withDesktopView(async function GET(request?: Request) {
  const session = getServerSession();
  if (!session) {
    return toErrorResponse(new SessionMissingError());
  }

  try {
    const result = await readContacts(session);
    const body: ContactsResponse = {
      ok: true,
      accountId: session.accountId,
      contacts: await applyBannerFilters(session, result.contacts),
      upstream: result.upstream,
    };
    // The next page may no longer include this withdrawal. Only the open
    // conversation requests its local copy. CLI and list previews stay intact.
    const key = request?.headers.get("X-Recall-Conversation");
    if (key && request?.headers.get("X-Recall-Account") === session.accountId && result.upstream.status === "ok") {
      sessionForAccount(session.accountId);
      const contact = body.contacts.find(item => getContactConversationKey(item) === key);
      if (contact && isMessageRecalled(contact.message)) {
        const id = getMessageId(contact.message);
        const row = storedMessage(session.accountId, key, id);
        const saved = row?.isRecalled && visibleMessage(row, session.ownUserId);
        if (saved && saved.hasRecallArchive && isMessageRecalled(saved) && getMessageId(saved) === id) {
          body.activeRecall = { conversationKey: getContactConversationKey(contact), message: saved };
        }
      }
    }
    return jsonResponse(body);
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
});

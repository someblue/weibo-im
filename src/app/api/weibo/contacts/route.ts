import type { ContactsResponse } from "@/types/api";
import { getServerSession } from "@/server/weibo/session";
import { readContacts } from "@/server/im/read-through";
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
    const body: ContactsResponse = {
      ok: true,
      accountId: session.accountId,
      contacts: result.contacts,
      upstream: result.upstream,
    };
    return jsonResponse(body);
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

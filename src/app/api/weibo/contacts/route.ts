import { NextResponse } from "next/server";
import { getServerSession } from "@/server/weibo/session";
import { getContacts } from "@/server/weibo/service";
import { SessionMissingError, toErrorResponse } from "@/server/weibo/errors";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = getServerSession();
  if (!session) {
    return toErrorResponse(new SessionMissingError());
  }

  try {
    const contacts = await getContacts(session.cookie, session.ownUserId);
    return NextResponse.json({
      source: "live",
      accountId: session.accountId,
      contacts,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

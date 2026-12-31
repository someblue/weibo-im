import { withDesktopView } from "@/server/accounts/desktop";
import { registry } from "@/server/accounts/registry";
import type { AccountProfileResponse } from "@/types/api";
import { SessionMissingError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import { fetchAccountProfile } from "@/server/weibo/profile";
import { getServerSession } from "@/server/weibo/session";

export const dynamic = "force-dynamic";

export const GET = withDesktopView(async function GET(_request?: Request) {
  const session = getServerSession();
  if (!session) return toErrorResponse(new SessionMissingError());
  try {
    const row = process.env.WEIBO_DESKTOP_KEY ? registry().current() : undefined;
    const profile = await fetchAccountProfile(session);
    if (row?.uid === session.ownUserId) registry().observe(row, "ok", profile.screen_name || profile.name);
    return jsonResponse<AccountProfileResponse>({
      ok: true,
      accountId: session.accountId,
      profile,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
});

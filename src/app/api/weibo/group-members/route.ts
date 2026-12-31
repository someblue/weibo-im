import { withDesktopView } from "@/server/accounts/desktop";
import type { NextRequest } from "next/server";
import { canonicalizePublicAvatarUrl } from "@/domain/im/avatar";
import { SessionMissingError, UpstreamProtocolError, WeiboApiError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import { checkBusinessError } from "@/server/weibo/protocol";
import { fetchUpstreamJson } from "@/server/weibo/service";
import { getServerSession } from "@/server/weibo/session";
import { parseStringId } from "@/server/weibo/validation";

function getAccount(account: unknown) {
  const session = getServerSession();
  if (!session) throw new SessionMissingError();
  if (session.accountId !== account) throw new WeiboApiError("账号已切换，请重新打开群聊", 409, "ACCOUNT_MISMATCH");
  return session;
}

async function readGroup(account: unknown, id: string) {
  const session = getAccount(account);
  const params = new URLSearchParams({ id, source: "209678993", is_pc: "1", query_member: "1", sort_by_jp: "1",
    query_all_member: "1", query_member_count: "5000", t: String(Date.now()) });
  const data = await fetchUpstreamJson("https://api.weibo.com/webim/query_group.json?" + params, session.cookie, 12000);
  checkBusinessError(data);
  const group = data as Record<string, unknown>;
  if (String(group.id ?? group.gid) !== id || !Array.isArray(group.member_infos)) {
    throw new UpstreamProtocolError("微博未返回本群成员");
  }
  const members = [];
  for (const m of group.member_infos) {
    if (m?.uid && String(m.uid) !== session.ownUserId && typeof m.screen_name === "string") {
      members.push({ id: String(m.uid), name: m.screen_name,
        qp: typeof m.qp === "string" ? m.qp : undefined,
        jp: typeof m.jp === "string" ? m.jp : undefined,
        avatar: canonicalizePublicAvatarUrl(typeof m.profile_image_url === "string" ? m.profile_image_url : "") });
    }
  }
  getAccount(account);
  return { accountId: session.accountId, id,
    members, truncated: Number(group.member_count) > group.member_infos.length };
}

export const GET = withDesktopView(async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams;
    return jsonResponse(await readGroup(q.get("accountId"), parseStringId(q.get("id"), "id")));
  } catch (error) { return toErrorResponse(error); }
});

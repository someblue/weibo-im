import type { NextRequest } from "next/server";
import { canonicalizePublicAvatarUrl } from "@/domain/im/avatar";
import type { GroupMember } from "@/domain/im/group-notifications";
import { InvalidParamsError, SessionMissingError, UpstreamProtocolError, WeiboApiError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import { checkBusinessError } from "@/server/weibo/protocol";
import { fetchUpstreamJson } from "@/server/weibo/service";
import { getServerSession } from "@/server/weibo/session";
import { parseStringId } from "@/server/weibo/validation";

function getAccount(account: unknown) {
  const session = getServerSession();
  if (!session) throw new SessionMissingError();
  if (session.accountId !== account) throw new WeiboApiError("账号已切换，请重新打开群通知", 409, "ACCOUNT_MISMATCH");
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
  const members: GroupMember[] = [];
  for (const m of group.member_infos) {
    if (m?.uid && String(m.uid) !== session.ownUserId && typeof m.screen_name === "string") {
      members.push({ id: String(m.uid), name: m.screen_name, avatar: canonicalizePublicAvatarUrl(typeof m.profile_image_url === "string" ? m.profile_image_url : "") });
    }
  }
  getAccount(account);
  return { accountId: session.accountId, id, setting: String(group.user_custom_msg_setting ?? ""),
    members, truncated: Number(group.member_count) > group.member_infos.length };
}

export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams;
    return jsonResponse(await readGroup(q.get("accountId"), parseStringId(q.get("id"), "id")));
  } catch (error) { return toErrorResponse(error); }
}

export async function POST(req: NextRequest) {
  try {
    if (req.headers.get("origin") !== req.nextUrl.protocol + "//" + req.headers.get("host")) {
      throw new WeiboApiError("Invalid origin", 403, "FORBIDDEN");
    }
    const input = await req.json().catch(() => null);
    const id = parseStringId(input?.id, "id");
    const session = getAccount(input.accountId);
    if (!["0", "1"].includes(input.setting)) throw new InvalidParamsError("Unsupported notification mode");
    const form = new URLSearchParams({ id, user_custom_msg_setting: input.setting, source: "209678993" });
    checkBusinessError(await fetchUpstreamJson("https://api.weibo.com/webim/groupchat/update_user_settings.json",
      session.cookie, 12000, form));
    const result = await readGroup(input.accountId, id);
    if (result.setting !== input.setting) throw new UpstreamProtocolError("微博尚未确认更改，请重新打开核对");
    return jsonResponse(result);
  } catch (error) { return toErrorResponse(error); }
}

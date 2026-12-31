import { createHash } from "node:crypto";
import { VERSION_QUESTION, type Inquiry } from "@/domain/im/support";
import { ownMessageText } from "@/domain/im/message-quote";
import { classifyMessage } from "@/domain/im/message-kind";
import { matchesQuoteSender, referenceId, type RawWeiboMsg } from "@/server/weibo/normalize";

const pairs = new Set([
  "ce4decdbd338a09422fd5c9e1c416fbcf9412f6f88316844b1d1634847fb717e",
  "ae2b2160d6e9e8a558498f3945204d59399dc039fd9d74c1a0affa6e3b6843a0",
]);

export function pairDigest(group: string, sender: string) {
  return createHash("sha256").update(group + ":" + sender).digest("hex");
}

export function approvedSender(
  raw: RawWeiboMsg, target: Inquiry, ownUid: string,
  allowed: ReadonlySet<string> = pairs,
) {
  const group = referenceId(target.conversationKey.slice(6));
  const sender = referenceId(raw.from_uid ?? raw.sender_id ?? raw.from_user?.id ?? raw.sender?.id);
  if (!group || target.conversationKey !== "group:" + group || !sender || sender === ownUid ||
      !allowed.has(pairDigest(group, sender)) || !matchesQuoteSender(raw, sender) ||
      (raw.gid !== undefined && referenceId(raw.gid) !== group) ||
      referenceId(raw.mid ?? raw.id) !== target.askMid || raw.groupNotice ||
      classifyMessage(raw) !== "chat") return false;
  return true;
}

export function supportQuestion(
  raw: RawWeiboMsg, target: Inquiry, ownUid: string, screenName: string, allowed?: ReadonlySet<string>,
) {
  if (!approvedSender(raw, target, ownUid, allowed)) return false;
  const text = raw.content || raw.text;
  if (typeof text !== "string" || !screenName || ["所有人", "全体成员", "全体"].includes(screenName)) return false;
  const body = ownMessageText(text);
  if (!body.includes(VERSION_QUESTION)) return false;
  // WebIM can omit the notification flag even for a real mention. It is
  // not a recipient UID and must never substitute for the author's text.
  const name = screenName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("@" + name + "(?![\\p{L}\\p{N}\\p{M}_-])", "u").test(body);
}

import { createHash, randomUUID } from "node:crypto";
import { LOG_NAME, type Action, type Inquiry, type SupportCard } from "@/domain/im/support";
import { appVersion, system } from "@/server/desktop-version";
import { getDatabase } from "@/server/store/db";
import { claim, finish, markBusy, status } from "@/server/store/support-replies";
import { InvalidParamsError, UpstreamBusinessError } from "@/server/weibo/errors";
import { sessionForAccount } from "@/server/weibo/mutation";
import { fetchAccountProfile } from "@/server/weibo/profile";
import { deliverOutgoing, type OutgoingDelivery } from "./deliver-outgoing";
import { approvedSender, supportQuestion } from "./support-question";

export interface SupportRequest {
  target: Inquiry;
  action: Action;
  attempt: number;
  retry?: number | null;
  text: string | null;
}

// A preview belongs to one credential epoch. Never return the credential to the WebView.
const credentialTag = (cookie: string) => createHash("sha256").update(cookie).digest("hex");
let identity: { account: string; tag: string; id: string; name: string; checked: number } | undefined;
async function identify(q: Inquiry) {
  const session = sessionForAccount(q.accountId);
  const tag = credentialTag(session.cookie);
  if (identity?.tag === tag && identity.account === session.accountId && Date.now() - identity.checked < 300000) {
    return identity;
  }
  const profile = await fetchAccountProfile(session);
  if (sessionForAccount(q.accountId).cookie !== session.cookie) throw new InvalidParamsError("Account changed");
  if (identity?.tag !== tag || identity.account !== session.accountId || identity.name !== profile.screen_name) {
    identity = { account: session.accountId, tag, name: profile.screen_name, id: randomUUID(), checked: Date.now() };
  } else identity.checked = Date.now();
  return identity;
}

function source(q: Inquiry) {
  const row = getDatabase().prepare(`select raw_json from messages where account_id=? and conversation_key=?
    and message_id=? and is_recalled=0 and summary_only=0 and from_history=1`)
    .get(q.accountId, q.conversationKey, q.askMid);
  return typeof row?.raw_json === "string" ? JSON.parse(row.raw_json) : null;
}

export async function supportReply(
  { target: q, action, attempt, retry, text }: SupportRequest,
  allowed?: ReadonlySet<string>,
): Promise<SupportCard | null> {
  const raw = source(q);
  if (!raw || !approvedSender(raw, q, sessionForAccount(q.accountId).ownUserId, allowed)) return null;
  const person = await identify(q);
  if (action !== "inspect" && q.session !== person.id) return null;
  const eligible = () => {
    const session = sessionForAccount(q.accountId);
    const current = source(q);
    return current && credentialTag(session.cookie) === person.tag &&
      supportQuestion(current, q, session.ownUserId, person.name, allowed);
  };
  if (!eligible()) return null;
  const versionText = "操作系统版本：" + system + "\n微博 IM 版本：" + appVersion();
  const card = () => ({ ...status(q), session: person.id, versionText });
  if (action === "inspect") return card();

  if ((action === "log" || action === "both") && !text) return null;
  const beforePublish = () => {
    if (!eligible()) throw new InvalidParamsError("询问已失效");
  };
  const destination = { accountId: q.accountId, conversationKey: q.conversationKey };
  async function send(choice: Action, expected: number) {
    beforePublish();
    const part = claim(q, choice, expected, retry);
    if (!part) return false;
    markBusy(q, true);
    try {
      let confirmed = false;
      const onReceipt: OutgoingDelivery["onReceipt"] = receipt => {
        confirmed = finish(q, expected + 1, part, receipt.verified ? "sent" : "unknown", receipt);
      };
      await deliverOutgoing(part === "version"
        ? { ...destination, text: versionText, replyTo: q.askMid, onReceipt }
        : { ...destination, text: LOG_NAME, upload: { kind: "file", file: new File([text!], LOG_NAME, { type: "text/plain" }) }, beforePublish, onReceipt });
      return confirmed;
    } catch (error) {
      // All transport failures, incomplete receipts and process exits stay unknown.
      if (error instanceof InvalidParamsError || error instanceof UpstreamBusinessError) {
        finish(q, expected + 1, part, "failed");
      }
      return false;
    } finally {
      markBusy(q, false);
    }
  }
  if (await send(action, attempt) && action === "both") await send("log", attempt + 1);
  return card();
}

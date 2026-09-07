/**
 * The single message classifier (ADR-0004 §I).
 *
 * Before this module, "is this a recall?" and "is this a system notice?" were two independent
 * booleans computed in three places, so a message could be both at once. `sub_type === 101` was
 * read as recall evidence, which is what made a group anti-fraud tip render as recalled.
 *
 * A message now has exactly one kind, chosen by a single ordered chain of early returns. The
 * exclusivity is a property of this function, not of the order in which a caller happens to
 * evaluate a set of predicates.
 */

export type MessageKind = "system-notice" | "join-notice" | "recalled" | "chat";

/** The sender fields the classifier reads; both raw and normalized users satisfy it. */
interface ClassifiableSender {
  name?: string;
  screen_name?: string;
}

/**
 * The upstream fields the classifier reads, declared structurally so that both the raw wire
 * record (`RawWeiboMsg`) and the normalized `WeiboMessage` satisfy it without this module
 * importing either of them — which is also what keeps it free of import cycles.
 */
export interface ClassifiableMessage {
  text?: string;
  content?: string;
  type?: number;
  sub_type?: number;
  recall_status?: number;
  from_uid?: number | string;
  sender_id?: number | string;
  from_user?: ClassifiableSender;
  sender?: ClassifiableSender;
}

/** Upstream envelope types that only ever carry platform notices. */
const SYSTEM_NOTICE_TYPES = new Set<number>([3, 12]);

/**
 * Platform broadcasts the app has always dropped before the reader ever sees them — the
 * "屏蔽系统粉丝群广播" rule of ADR-0001. These are addressed to the account, not to the
 * conversation.
 */
const BROADCAST_SUB_TYPES = new Set<number>([102]);

/**
 * Platform tips that belong *inside* a conversation, such as the group anti-fraud warning
 * ("涉及资金问题请务必提高警惕，谨防诈骗"). They are system-authored, so they are not chat — but
 * they are addressed to the people in the group and stay on screen.
 *
 * `101` used to be read as recall evidence in `normalizeMessage` and `isMessageRecalled`, which
 * is the reported bug: the tip rendered as recalled, and the misjudgement was then persisted in
 * the sticky `messages.is_recalled` column.
 */
const CONVERSATION_NOTICE_SUB_TYPES = new Set<number>([101]);

/** Sender display names upstream reserves for platform broadcasts. */
const SYSTEM_SENDER_NAMES = new Set<string>([
  "粉丝群助手",
  "系统通知",
  "微博群助手",
  "微博管理员",
]);

/*
 * Join announcements upstream sends without a dedicated envelope type.
 *
 * Substring matching here is a known imprecision carried over unchanged: a member writing
 * "谁能拉我入群" is read as a join notice and rendered as a centred line rather than as their
 * message. Tightening it needs real upstream samples to avoid trading this false positive for a
 * false negative, and this issue reported neither — so it is recorded rather than guessed at.
 * `type === 322` is the reliable signal and is checked first.
 */
const JOIN_NOTICE_PHRASES = ["加入群聊", "加入了群聊", "入群"];

/** Upstream envelope type dedicated to recall tombstones. */
const RECALL_TYPE = 344;

/**
 * The recall tombstone as a whole body: a sender name followed by the recall sentence, with an
 * optional full stop. Anchored on purpose, because a chat message that merely mentions the phrase
 * mid-sentence is not a recall and a bare `includes` cannot tell the two apart. `.` does not match
 * a newline, so a multi-line body never matches either.
 */
const RECALL_TOMBSTONE_PATTERN = /^.{0,40}撤回了一条消息。?$/;

function bodyOf(message: ClassifiableMessage): string {
  return (message.content || message.text || "").trim();
}

function senderNameOf(message: ClassifiableMessage): string {
  return (
    message.from_user?.screen_name ||
    message.from_user?.name ||
    message.sender?.screen_name ||
    message.sender?.name ||
    ""
  );
}

/**
 * Whether upstream authored this as an account-level broadcast rather than as part of the
 * conversation. This is the **suppression** question, kept separate from the kind on purpose:
 * "what is this message" and "should the reader ever see it" are different decisions, and
 * collapsing them is what would make a fix for the anti-fraud tip's badge silently delete the tip.
 */
export function isBroadcastNotice(message: ClassifiableMessage): boolean {
  if (message.type !== undefined && SYSTEM_NOTICE_TYPES.has(message.type)) {
    return true;
  }
  if (message.sub_type !== undefined && BROADCAST_SUB_TYPES.has(message.sub_type)) {
    return true;
  }
  const senderName = senderNameOf(message);
  if (SYSTEM_SENDER_NAMES.has(senderName)) {
    return true;
  }
  // A broadcast with no real author: upstream leaves the sender id at zero for these.
  const senderId = Number(message.from_uid || message.sender_id || 0);
  return senderId <= 0 && (senderName.includes("系统") || senderName.includes("助手"));
}

function hasSystemNoticeEvidence(message: ClassifiableMessage): boolean {
  if (message.sub_type !== undefined && CONVERSATION_NOTICE_SUB_TYPES.has(message.sub_type)) {
    return true;
  }
  return isBroadcastNotice(message);
}

function hasJoinNoticeEvidence(message: ClassifiableMessage): boolean {
  if (message.type === 322) {
    return true;
  }
  const body = bodyOf(message);
  return JOIN_NOTICE_PHRASES.some((phrase) => body.includes(phrase));
}

/**
 * Recall-only evidence. `sub_type === 101` is deliberately absent: it is system-notice evidence
 * (see `SYSTEM_NOTICE_SUB_TYPES`), and treating it as a recall is the defect this module exists
 * to remove.
 */
function hasRecallEvidence(message: ClassifiableMessage): boolean {
  if (message.recall_status === 1) {
    return true;
  }
  if (message.type === RECALL_TYPE) {
    return true;
  }
  return RECALL_TOMBSTONE_PATTERN.test(bodyOf(message));
}

/**
 * Picks exactly one kind, in priority order: system-notice, join-notice, recalled, chat.
 *
 * Written as one chain of early returns so that "a system notice is never also a recall" holds by
 * construction. Callers must not re-derive any of these predicates.
 *
 * The kind says nothing about visibility — ask `isBroadcastNotice` for that. A `system-notice`
 * that survives the upstream filter is rendered as a centred line in the conversation.
 */
export function classifyMessage(message: ClassifiableMessage): MessageKind {
  if (hasSystemNoticeEvidence(message)) {
    return "system-notice";
  }
  if (hasJoinNoticeEvidence(message)) {
    return "join-notice";
  }
  if (hasRecallEvidence(message)) {
    return "recalled";
  }
  return "chat";
}

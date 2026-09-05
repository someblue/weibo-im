import { WeiboContact, WeiboMessage, WeiboUser, WeiboUrlObject, WeiboBulletin } from "@/types/im";

export interface RawWeiboUser {
  id?: number | string;
  name?: string;
  screen_name?: string;
  profile_image_url?: string;
  avatar_large?: string;
  verified?: boolean;
  verified_type?: number;
  type?: number;
  remindSetting?: number;
  creator?: number;
  admins?: number[];
  member_count?: number;
  max_member_count?: number;
  description?: string;
  [key: string]: unknown;
}

export interface RawWeiboMsg {
  id?: number | string;
  mid?: number | string;
  text?: string;
  content?: string;
  time?: number | string;
  created_at?: string;
  from_uid?: number | string;
  sender_id?: number | string;
  recipient_id?: number | string;
  from_user?: RawWeiboUser;
  sender?: RawWeiboUser;
  media_type?: number;
  fids?: (number | string)[];
  imageUrl?: string;
  type?: number;
  sub_type?: number;
  recall_status?: number;
  group_chat_xinfo?: { at?: number };
  url_objects?: WeiboUrlObject[];
  [key: string]: unknown;
}

export interface RawWeiboContact {
  user?: RawWeiboUser;
  message?: RawWeiboMsg;
  unread_count?: number;
  bulletin?: WeiboBulletin;
  is_top?: boolean;
  [key: string]: unknown;
}

export function isSystemNotice(rawMessage: RawWeiboMsg): boolean {
  const messageType = rawMessage.type;
  const subType = rawMessage.sub_type;
  if (messageType === 3 || messageType === 12) {
    return true;
  }
  if (subType === 102) {
    return true;
  }
  const senderScreenName =
    rawMessage.from_user?.screen_name ||
    rawMessage.from_user?.name ||
    rawMessage.sender?.screen_name ||
    rawMessage.sender?.name ||
    "";
  if (
    senderScreenName === "粉丝群助手" ||
    senderScreenName === "系统通知" ||
    senderScreenName === "微博群助手" ||
    senderScreenName === "微博管理员"
  ) {
    return true;
  }
  const rawSenderId = Number(rawMessage.from_uid || rawMessage.sender_id || 0);
  if (rawSenderId <= 0 && (senderScreenName.includes("系统") || senderScreenName.includes("助手"))) {
    return true;
  }
  return false;
}

export function normalizeUser(rawUser?: RawWeiboUser): WeiboUser | undefined {
  if (!rawUser) {
    return undefined;
  }
  return {
    id: String(rawUser.id || ""),
    name: rawUser.name || rawUser.screen_name || "用户",
    screen_name: rawUser.screen_name || rawUser.name || "用户",
    profile_image_url: rawUser.profile_image_url || "",
    avatar_large: rawUser.avatar_large || rawUser.profile_image_url || "",
    verified: Boolean(rawUser.verified),
    verified_type: rawUser.verified_type,
    type: rawUser.type,
    remindSetting: rawUser.remindSetting,
    creator: rawUser.creator,
    admins: rawUser.admins,
    member_count: rawUser.member_count,
    max_member_count: rawUser.max_member_count,
    description: rawUser.description,
  };
}

export function normalizeMessage(rawMessage: RawWeiboMsg, ownUserId?: string): WeiboMessage {
  const messageId = String(rawMessage.id || rawMessage.mid || "");
  const messageMid = String(rawMessage.mid || rawMessage.id || "");
  const bodyContent = rawMessage.content || rawMessage.text || "";

  let timeSeconds = 0;
  if (rawMessage.time !== undefined && rawMessage.time !== null) {
    timeSeconds = Number(rawMessage.time) || 0;
  } else if (rawMessage.created_at) {
    const parsedDate = new Date(rawMessage.created_at);
    timeSeconds = Number.isNaN(parsedDate.getTime())
      ? Math.floor(Date.now() / 1000)
      : Math.floor(parsedDate.getTime() / 1000);
  } else {
    timeSeconds = Math.floor(Date.now() / 1000);
  }

  const timeString = new Date(timeSeconds * 1000).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });

  const senderIdNumber = Number(rawMessage.from_uid || rawMessage.sender_id) || undefined;
  const recipientIdNumber = Number(rawMessage.recipient_id) || undefined;
  const rawSenderUser = rawMessage.from_user || rawMessage.sender;
  const senderScreenName =
    rawSenderUser?.screen_name ||
    rawSenderUser?.name ||
    "群成员";

  let imageUrl = rawMessage.imageUrl;
  if (!imageUrl && rawMessage.fids && rawMessage.fids.length > 0) {
    imageUrl = `https://upload.api.weibo.com/2/mss/msget?fid=${rawMessage.fids[0]}&source=209678993`;
  }

  const isRecalled = Boolean(
    rawMessage.type === 344 ||
      rawMessage.sub_type === 101 ||
      rawMessage.recall_status === 1 ||
      (rawMessage.content && rawMessage.content.includes("撤回了一条消息")) ||
      (rawMessage.text && rawMessage.text.includes("撤回了一条消息"))
  );

  const isJoinNotice = Boolean(
    rawMessage.type === 322 ||
      bodyContent.includes("加入群聊") ||
      bodyContent.includes("加入了群聊") ||
      bodyContent.includes("入群")
  );

  let isSelf = false;
  if (ownUserId && ownUserId.trim().length > 0) {
    const senderIdString = String(rawMessage.from_uid || rawMessage.sender_id || "");
    isSelf = senderIdString === ownUserId.trim();
  }

  return {
    id: messageId,
    mid: messageMid,
    text: bodyContent,
    content: bodyContent,
    created_at: timeString,
    time: timeSeconds,
    sender_id: senderIdNumber,
    from_uid: senderIdNumber,
    sender_screen_name: senderScreenName,
    from_user: normalizeUser(rawMessage.from_user || rawMessage.sender),
    sender: normalizeUser(rawMessage.sender || rawMessage.from_user),
    recipient_id: recipientIdNumber,
    media_type: rawMessage.media_type,
    fids: rawMessage.fids,
    imageUrl,
    type: rawMessage.type,
    sub_type: rawMessage.sub_type,
    recall_status: rawMessage.recall_status,
    isRecalled,
    isJoinNotice,
    group_chat_xinfo: rawMessage.group_chat_xinfo,
    url_objects: rawMessage.url_objects,
    isSelf,
  };
}

export function normalizeMessageList(
  rawMessages: RawWeiboMsg[],
  ownUserId?: string
): WeiboMessage[] {
  const filteredMessages = rawMessages.filter((message) => !isSystemNotice(message));
  const normalizedMessages = filteredMessages.map((message) =>
    normalizeMessage(message, ownUserId)
  );

  normalizedMessages.sort((firstMessage, secondMessage) => {
    const timeDifference = (firstMessage.time || 0) - (secondMessage.time || 0);
    if (timeDifference !== 0) {
      return timeDifference;
    }
    return String(firstMessage.id).localeCompare(String(secondMessage.id));
  });

  return normalizedMessages;
}

export function filterAndNormalizeContacts(
  rawContacts: RawWeiboContact[],
  ownUserId?: string
): WeiboContact[] {
  const validContacts = rawContacts.filter((contact) => {
    const targetUser = contact.user;
    if (!targetUser || !targetUser.id) {
      return false;
    }
    const userIdNumber = Number(targetUser.id);
    if (userIdNumber <= 0) {
      return false;
    }
    if (targetUser.type === 12 || targetUser.type === 3) {
      return false;
    }
    return true;
  });

  return validContacts.map((contact) => {
    const targetUser = contact.user!;
    const normalizedUser: WeiboUser = {
      id: String(targetUser.id),
      name: targetUser.name || targetUser.screen_name || "未知联系人",
      screen_name: targetUser.screen_name || targetUser.name || "未知联系人",
      profile_image_url: targetUser.profile_image_url || "",
      avatar_large: targetUser.avatar_large || targetUser.profile_image_url || "",
      verified: Boolean(targetUser.verified),
      verified_type: targetUser.verified_type,
      type: targetUser.type,
      remindSetting: targetUser.remindSetting,
      creator: targetUser.creator,
      admins: targetUser.admins,
      member_count: targetUser.member_count,
      max_member_count: targetUser.max_member_count,
      description: targetUser.description,
    };

    const isMuted = targetUser.remindSetting === 1;

    let normalizedMessage: WeiboMessage;
    if (contact.message) {
      normalizedMessage = normalizeMessage(contact.message, ownUserId);
    } else {
      normalizedMessage = {
        id: "0",
        mid: "0",
        text: "",
        content: "",
        created_at: "",
        time: 0,
      };
    }

    const hasMention = Boolean(
      contact.message?.group_chat_xinfo?.at === 1 ||
        (contact.message?.text && contact.message.text.includes("@"))
    );

    return {
      user: normalizedUser,
      message: normalizedMessage,
      unread_count: Number(contact.unread_count) || 0,
      bulletin: contact.bulletin,
      is_top: Boolean(contact.is_top),
      isMuted,
      hasMention,
    };
  });
}

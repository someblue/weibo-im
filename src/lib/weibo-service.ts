import mockData from "./weibo-mock-data.json";
import { WeiboContact, WeiboMessage, WeiboUser, IMSettings, WeiboUrlObject, WeiboBulletin } from "@/types/im";

export function playMessageSound() {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.08);

    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.15);
  } catch {
    // AudioContext autoplay restrictions or disabled
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "denied";
  }
  if (Notification.permission === "granted") {
    return "granted";
  }
  return await Notification.requestPermission();
}

export function sendDesktopNotification(
  title: string,
  options: { body: string; icon?: string; tag?: string }
) {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return;
  }
  if (Notification.permission === "granted") {
    try {
      new Notification(title, {
        body: options.body,
        icon: options.icon || "/weibo-icon.png",
        tag: options.tag,
      });
    } catch {
      // Fallback
    }
  }
}

interface RawContactItem {
  user: WeiboUser;
  message?: WeiboMessage;
  unread_count?: number;
  bulletin?: WeiboBulletin;
}

export function getInitialContacts(): WeiboContact[] {
  const rawContacts = (mockData.contacts?.contacts || []) as unknown as RawContactItem[];
  return rawContacts.map((c) => {
    const isMuted = c.user?.remindSetting === 1;
    // Check if latest message has @ me
    const hasMention =
      Boolean(c.message?.group_chat_xinfo?.at === 1) ||
      Boolean(c.message?.text && c.message.text.includes("@SomeBule"));

    const fallbackMsg: WeiboMessage = c.message || {
      id: "m-0",
      text: "",
      created_at: "",
    };

    return {
      user: {
        ...c.user,
        name: c.user?.name || c.user?.screen_name || "未知联系人",
      },
      message: fallbackMsg,
      unread_count: String(c.user?.id) === "5316587410166089" ? (c.unread_count || 3) : (c.unread_count || 0),
      bulletin: c.bulletin,
      isMuted,
      hasMention,
    };
  });
}

interface RawGroupMessage {
  id: number | string;
  content?: string;
  text?: string;
  time: number;
  from_uid: number;
  from_user?: WeiboUser;
  media_type?: number;
}

interface RawDirectMessage {
  id: number | string;
  mid?: number | string;
  text?: string;
  created_at?: string;
  sender_id?: number;
  sender?: WeiboUser;
  url_objects?: WeiboUrlObject[];
  media_type?: number;
}

export function getInitialMessages(contactId: number | string): WeiboMessage[] {
  const idStr = String(contactId);
  // Group chat 5316587410166089
  if (idStr === "5316587410166089" || idStr === "5316320321339847") {
    const rawMsgs = ((mockData.groupMsgs?.messages || []) as unknown as RawGroupMessage[]).map((m) => ({
      id: m.id,
      mid: m.id,
      text: m.content || m.text,
      content: m.content,
      created_at: new Date(m.time * 1000).toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      }),
      time: m.time,
      sender_id: m.from_uid,
      from_uid: m.from_uid,
      sender_screen_name: m.from_user?.screen_name || m.from_user?.name,
      from_user: m.from_user ? {
        ...m.from_user,
        name: m.from_user.name || m.from_user.screen_name || "群成员",
      } : undefined,
      isSelf: m.from_uid === 2830586215,
      media_type: m.media_type,
    }));

    // Strictly ascending: oldest at top (index 0), newest at bottom
    return rawMsgs.sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0));
  }

  // 1-on-1 chat (e.g. 5111873803 股涨贵1108)
  if (idStr === "5111873803") {
    const rawDms = ((mockData.dmMsgs?.direct_messages || []) as unknown as RawDirectMessage[]).map((m) => ({
      id: m.id,
      mid: m.mid,
      text: m.text,
      created_at: m.created_at,
      sender_id: m.sender_id,
      sender_screen_name: m.sender?.screen_name || m.sender?.name,
      sender: m.sender ? {
        ...m.sender,
        name: m.sender.name || m.sender.screen_name || "联系人",
      } : undefined,
      isSelf: m.sender_id === 2830586215,
      url_objects: m.url_objects,
      media_type: m.media_type,
    }));
    return rawDms.reverse();
  }

  // Default fallback messages for other contacts
  const contact = getInitialContacts().find(
    (c) => String(c.user.id) === idStr
  );
  if (contact?.message) {
    return [
      {
        id: contact.message.id || Date.now(),
        text: contact.message.text,
        created_at: contact.message.created_at || "今天",
        sender_id: contact.message.sender_id || 0,
        sender_screen_name:
          contact.message.sender_screen_name || contact.user.name,
        from_user: contact.user,
        url_objects: contact.message.url_objects,
        isSelf: false,
      },
    ];
  }

  return [];
}

export function getHistoryMessages(
  contactId: number | string
): WeiboMessage[] {
  const idStr = String(contactId);
  if (idStr === "5316587410166089") {
    // Return the history batch from mock data
    const rawHistory = ((mockData.groupHistoryMsgs || []) as unknown as RawGroupMessage[]).map((m) => ({
      id: m.id,
      mid: m.id,
      text: m.content || m.text,
      content: m.content,
      created_at: new Date(m.time * 1000).toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      }),
      time: m.time,
      sender_id: m.from_uid,
      from_uid: m.from_uid,
      sender_screen_name: m.from_user?.screen_name || m.from_user?.name,
      from_user: m.from_user ? {
        ...m.from_user,
        name: m.from_user.name || m.from_user.screen_name || "群成员",
      } : undefined,
      isSelf: m.from_uid === 2830586215,
    }));
    // Strictly ascending: oldest at top, newest at bottom
    return rawHistory.sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0));
  }

  // Simulated earlier history for other chats
  return [
    {
      id: "hist-" + Date.now() + "-1",
      text: "更早的历史消息记录：双方在此进行了关于市场走势的探讨与交流。",
      created_at: "更早时间",
      sender_id: 0,
      sender_screen_name: "系统提示",
      isSelf: false,
    },
  ];
}

export const CURRENT_USER: WeiboUser = {
  id: 2830586215,
  name: "SomeBule",
  screen_name: "SomeBule",
  profile_image_url:
    "https://tva4.sinaimg.cn/crop.0.0.199.199.50/a8b75167gw1e6slhxc191j205k05kwen.jpg",
  avatar_large:
    "https://tva4.sinaimg.cn/crop.0.0.199.199.180/a8b75167gw1e6slhxc191j205k05kwen.jpg",
  verified: false,
  description: "We will be bonded together in love for ever.",
};

export const DEFAULT_SETTINGS: IMSettings = {
  doNotDisturb: false,
  soundEnabled: true,
  desktopNotification: true,
  notifyOnMentionOnly: false,
};

export async function fetchLiveContacts(): Promise<{ source: string; contacts: WeiboContact[] }> {
  if (typeof window === "undefined") {
    return { source: "fallback", contacts: getInitialContacts() };
  }
  try {
    const res = await fetch("/api/weibo/contacts");
    if (res.ok) {
      const data = await res.json();
      if (data.contacts && Array.isArray(data.contacts)) {
        const mapped = data.contacts.map((c: { user: WeiboUser; message?: WeiboMessage; unread_count?: number; bulletin?: WeiboBulletin }) => ({
          user: {
            ...c.user,
            name: c.user?.name || c.user?.screen_name || "未知联系人",
          },
          message: c.message || { id: "m-0", text: "", created_at: "" },
          unread_count: c.unread_count || 0,
          bulletin: c.bulletin,
          isMuted: c.user?.remindSetting === 1,
          hasMention:
            Boolean(c.message?.group_chat_xinfo?.at === 1) ||
            Boolean(c.message?.text && c.message.text.includes("@SomeBule")),
        }));
        return { source: data.source || "live", contacts: mapped };
      }
    }
  } catch (err) {
    console.warn("fetchLiveContacts error:", err);
  }
  return { source: "fallback", contacts: getInitialContacts() };
}

export async function fetchLiveMessages(
  contactId: number | string,
  isGroup: boolean,
  maxMid?: string | number
): Promise<{ source: string; messages: WeiboMessage[]; hasMore: boolean }> {
  if (typeof window === "undefined") {
    return { source: "fallback", messages: getInitialMessages(contactId), hasMore: true };
  }
  try {
    const url = `/api/weibo/messages?id=${contactId}&isGroup=${isGroup}&maxMid=${maxMid || 0}`;
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      if (data.messages && Array.isArray(data.messages)) {
        return {
          source: data.source || "live",
          messages: data.messages,
          hasMore: Boolean(data.hasMore),
        };
      }
    }
  } catch (err) {
    console.warn("fetchLiveMessages error:", err);
  }
  return {
    source: "fallback",
    messages: getInitialMessages(contactId),
    hasMore: true,
  };
}

export async function pollLiveUpdates(
  activeId?: number | string,
  isGroup?: boolean,
  sinceTime?: number
): Promise<{ ok: boolean; newMessages: WeiboMessage[] }> {
  if (typeof window === "undefined" || !activeId) {
    return { ok: false, newMessages: [] };
  }
  try {
    const url = `/api/weibo/poll?activeId=${activeId}&isGroup=${Boolean(isGroup)}&sinceTime=${sinceTime || 0}`;
    const res = await fetch(url);
    if (res.ok) {
      return await res.json();
    }
  } catch {
    // Ignore polling errors
  }
  return { ok: false, newMessages: [] };
}

export async function markWeiboAsRead(id: number | string, isGroup: boolean): Promise<boolean> {
  if (typeof window === "undefined" || !id) return false;
  try {
    const res = await fetch("/api/weibo/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, isGroup }),
    });
    const json = await res.json();
    return Boolean(json.ok);
  } catch (err) {
    console.warn("markWeiboAsRead error:", err);
    return false;
  }
}

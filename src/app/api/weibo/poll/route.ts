import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";

interface RawWeiboMsg {
  id?: number | string;
  mid?: number | string;
  text?: string;
  content?: string;
  time?: number;
  created_at?: string;
  from_uid?: number;
  sender_id?: number;
  from_user?: { screen_name?: string; name?: string; profile_image_url?: string };
  sender?: { screen_name?: string; name?: string; profile_image_url?: string };
  group_chat_xinfo?: { at?: number };
  url_objects?: unknown[];
  media_type?: number;
}
function getCookie(): string {
  try {
    const sessionPath = path.join(process.cwd(), "src/lib/weibo-session.json");
    if (fs.existsSync(sessionPath)) {
      const data = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
      return data.cookie || "";
    }
  } catch (e) {
    console.error("Failed to read weibo-session.json:", e);
  }
  return "";
}

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const activeId = searchParams.get("activeId");
  const isGroup = searchParams.get("isGroup") === "true";
  const sinceTime = Number(searchParams.get("sinceTime")) || 0;

  const cookie = getCookie();
  if (!cookie) {
    return NextResponse.json({ ok: false, newMessages: [] });
  }

  try {
    let newMessages: Record<string, unknown>[] = [];

    // If active conversation is open, poll recent messages to detect incoming ones
    if (activeId) {
      let targetUrl = "";
      if (isGroup) {
        targetUrl = `https://api.weibo.com/webim/groupchat/query_messages.json?convert_emoji=1&query_sender=1&count=8&id=${activeId}&max_mid=0&source=209678993&t=${Date.now()}`;
      } else {
        targetUrl = `https://api.weibo.com/webim/2/direct_messages/conversation.json?convert_emoji=1&count=8&max_id=0&uid=${activeId}&is_include_group=0&from_contacts=1&source=209678993&t=${Date.now()}`;
      }

      const res = await fetch(targetUrl, {
        headers: {
          Cookie: cookie,
          Referer: "https://api.weibo.com/chat",
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        },
        signal: AbortSignal.timeout(5000),
      });

      if (res.ok) {
        const json = await res.json();
        const rawMsgs: RawWeiboMsg[] = isGroup ? json.messages || [] : json.direct_messages || [];

        const normalized = rawMsgs.map((m: RawWeiboMsg) => {
          const timeSec = m.time || (m.created_at ? Math.floor(new Date(m.created_at).getTime() / 1000) : Math.floor(Date.now() / 1000));
          const timeStr = new Date(timeSec * 1000).toLocaleTimeString("zh-CN", {
            hour: "2-digit",
            minute: "2-digit",
          });

          return {
            id: m.id || m.mid,
            mid: m.id || m.mid,
            text: m.content || m.text,
            content: m.content || m.text,
            created_at: timeStr,
            time: timeSec,
            sender_id: m.from_uid || m.sender_id,
            from_uid: m.from_uid || m.sender_id,
            sender_screen_name: m.from_user?.screen_name || m.sender?.screen_name || m.from_user?.name || m.sender?.name,
            from_user: m.from_user || m.sender,
            isSelf: (m.from_uid || m.sender_id) === 2830586215,
            group_chat_xinfo: m.group_chat_xinfo,
            url_objects: m.url_objects,
            media_type: m.media_type,
          };
        });

        // Filter to only messages strictly newer than sinceTime
        if (sinceTime > 0) {
          newMessages = normalized.filter((m: { time: number; isSelf: boolean }) => m.time > sinceTime && !m.isSelf);
        }
      }
    }

    return NextResponse.json({
      ok: true,
      timestamp: Math.floor(Date.now() / 1000),
      newMessages,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: msg, newMessages: [] });
  }
}

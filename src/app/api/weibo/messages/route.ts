import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import mockData from "@/lib/weibo-mock-data.json";

interface RawWeiboMsg {
  id?: number | string;
  mid?: number | string;
  text?: string;
  content?: string;
  time?: number;
  created_at?: string;
  from_uid?: number;
  sender_id?: number;
  from_user?: { screen_name?: string; name?: string; profile_image_url?: string; verified?: boolean };
  sender?: { screen_name?: string; name?: string; profile_image_url?: string; verified?: boolean };
  group_chat_xinfo?: { at?: number };
  url_objects?: unknown[];
  media_type?: number;
  fids?: (number | string)[];
  type?: number;
  sub_type?: number;
  recall_status?: number;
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
  console.log("DEBUG headers: JSON.stringify(Object.fromEntries(request.headers.entries())), rawUrl: request.url,", request.nextUrl.toString(), "search:", request.nextUrl.search, "keys:", Array.from(request.nextUrl.searchParams.keys()));
  const searchParams = request.nextUrl.searchParams;
  const id = searchParams.get("id");
  const isGroup = searchParams.get("isGroup") === "true";
  const maxMid = searchParams.get("maxMid") || "0";
  const count = searchParams.get("count") || "20";

  if (!id) {
    return new NextResponse("Missing id parameter", { status: 400 });
  }

  const cookie = getCookie();

  if (cookie) {
    try {
      let targetUrl = "";
      if (isGroup) {
        targetUrl = `https://api.weibo.com/webim/groupchat/query_messages.json?convert_emoji=1&query_sender=1&count=${count}&id=${id}&max_mid=${maxMid}&source=209678993&t=${Date.now()}`;
      } else {
        targetUrl = `https://api.weibo.com/webim/2/direct_messages/conversation.json?convert_emoji=1&count=${count}&max_id=${maxMid}&uid=${id}&is_include_group=0&from_contacts=1&source=209678993&t=${Date.now()}`;
      }

      const res = await fetch(targetUrl, {
        headers: {
          Cookie: cookie,
          Referer: "https://api.weibo.com/chat",
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        },
        signal: AbortSignal.timeout(8000),
      });

      if (res.ok) {
        const json = await res.json();
        const rawMsgs: RawWeiboMsg[] = isGroup ? json.messages || [] : json.direct_messages || [];

        // Filter out "粉丝群" system notifications (Requirement 6)
        const filtered = rawMsgs.filter((m) => {
          const body = m.content || m.text || "";
          const sender = m.from_user?.screen_name || m.from_user?.name || m.sender?.screen_name || "";
          if (body.includes("粉丝群") || sender.includes("粉丝群")) return false;
          return true;
        });

        // Normalize messages
        const normalized = filtered.map((m: RawWeiboMsg) => {
          const timeSec = Number(m.time) || (m.created_at ? Math.floor(new Date(m.created_at).getTime() / 1000) : Math.floor(Date.now() / 1000));
          const timeStr = new Date(timeSec * 1000).toLocaleTimeString("zh-CN", {
            hour: "2-digit",
            minute: "2-digit",
          });

          const bodyContent = m.content || m.text || "";
          const isRecalled = m.type === 344 || m.sub_type === 101 || bodyContent.includes("撤回了一条消息");
          const isJoinNotice = (bodyContent.includes("加入群聊") || bodyContent.includes("加入了群聊") || bodyContent.includes("入群")) || m.type === 322;

          let imageUrl: string | undefined = undefined;
          if (m.fids && m.fids.length > 0) {
            imageUrl = `https://upload.api.weibo.com/2/mss/msget?fid=${m.fids[0]}&source=209678993`;
          }

          return {
            id: m.id || m.mid,
            mid: m.id || m.mid,
            text: bodyContent,
            content: bodyContent,
            created_at: timeStr,
            time: timeSec,
            sender_id: m.from_uid || m.sender_id,
            from_uid: m.from_uid || m.sender_id,
            sender_screen_name: m.from_user?.screen_name || m.sender?.screen_name || m.from_user?.name || m.sender?.name || "群成员",
            from_user: m.from_user || m.sender,
            isSelf: (m.from_uid || m.sender_id) === 2830586215,
            group_chat_xinfo: m.group_chat_xinfo,
            url_objects: m.url_objects,
            media_type: m.media_type,
            fids: m.fids,
            imageUrl,
            type: m.type,
            sub_type: m.sub_type,
            recall_status: m.recall_status,
            isRecalled,
            isJoinNotice,
          };
        });

        // Ensure chronological sorting (ascending: oldest to newest)
        normalized.sort((a, b) => a.time - b.time);

        return NextResponse.json({
          source: "live",
          messages: normalized,
          hasMore: normalized.length >= Number(count),
        });
      }
    } catch (err) {
      console.warn("Live messages fetch failed, falling back to cached mock:", err);
    }
  }

  // Graceful fallback
  const fallback = (mockData.groupMsgs?.messages || []).map((m: RawWeiboMsg) => {
    let imageUrl: string | undefined = undefined;
    if (m.fids && m.fids.length > 0) {
      imageUrl = `https://upload.api.weibo.com/2/mss/msget?fid=${m.fids[0]}&source=209678993`;
    }
    return {
      id: m.id,
      mid: m.id,
      text: m.content || m.text,
      content: m.content || m.text,
      created_at: new Date((Number(m.time) || 0) * 1000).toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      }),
      time: Number(m.time) || 0,
      sender_id: m.from_uid,
      from_uid: m.from_uid,
      sender_screen_name: m.from_user?.screen_name || m.from_user?.name || "群成员",
      from_user: m.from_user,
      isSelf: m.from_uid === 2830586215,
      imageUrl,
      fids: m.fids,
    };
  });
  fallback.sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0));

  return NextResponse.json({
    source: "fallback",
    messages: fallback,
    hasMore: true,
  });
}

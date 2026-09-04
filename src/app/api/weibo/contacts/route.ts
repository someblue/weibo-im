import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import mockData from "@/lib/weibo-mock-data.json";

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

interface RawContact {
  user?: {
    id?: number | string;
    type?: number;
    name?: string;
    screen_name?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

// Filter to only user-focused conversations: Group chats (type 2) and 1-on-1 Direct Messages (type 1)
// Exclude system notification folders (type 12) and boards (type 3)
function filterValidContacts(rawContacts: RawContact[]): RawContact[] {
  return rawContacts.filter((c) => {
    const u = c.user;
    if (!u || !u.id) return false;
    const uidNum = Number(u.id);
    if (uidNum <= 0) return false; // exclude negative ids like -100 留言板
    if (u.type === 12) return false; // exclude system folders (活动通知, 系统通知, 服务通知, 热搜简报)
    if (u.type === 3) return false;
    return true;
  });
}

export async function GET() {
  const cookie = getCookie();

  if (cookie) {
    try {
      const url =
        "https://api.weibo.com/webim/2/direct_messages/contacts.json?special_source=3&add_virtual_user=3,4&is_include_group=0&need_back=0,0&is_include_folder=1&count=50&source=209678993&t=" +
        Date.now();

      const res = await fetch(url, {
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
        if (json.contacts && Array.isArray(json.contacts)) {
          const filtered = filterValidContacts(json.contacts);
          return NextResponse.json({
            source: "live",
            contacts: filtered,
            total_number: filtered.length,
          });
        }
      }
    } catch (err) {
      console.warn("Live contacts fetch failed, falling back to cached mock:", err);
    }
  }

  // Graceful fallback to mock data
  const fallbackFiltered = filterValidContacts(mockData.contacts?.contacts || []);
  return NextResponse.json({
    source: "fallback",
    contacts: fallbackFiltered,
    total_number: fallbackFiltered.length,
  });
}

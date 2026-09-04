import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";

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

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { id, isGroup } = body;

    if (!id) {
      return new NextResponse("Missing id parameter", { status: 400 });
    }

    const cookie = getCookie();
    if (!cookie) {
      return NextResponse.json({ ok: false, error: "No active session cookie" });
    }

    let targetUrl = "";
    let formBody = "";

    if (isGroup) {
      targetUrl = "https://api.weibo.com/webim/groupchat/clear_unread.json";
      formBody = `id=${encodeURIComponent(id)}&source=209678993`;
    } else {
      targetUrl = "https://api.weibo.com/webim/2/direct_messages/set_unread_count.json";
      formBody = `type=2&is_folder=1&uid=${encodeURIComponent(id)}&source=209678993`;
    }

    const res = await fetch(targetUrl, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Referer: "https://api.weibo.com/chat",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
      },
      body: formBody,
      signal: AbortSignal.timeout(6000),
    });

    if (res.ok) {
      const json = await res.json();
      return NextResponse.json({ ok: true, data: json });
    } else {
      const text = await res.text();
      return NextResponse.json({ ok: false, status: res.status, error: text }, { status: res.status });
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}

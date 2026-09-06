import fs from "node:fs";
import path from "node:path";
import { hashCookie, resolveAccountId } from "@/server/im/account";

export interface ServerSession {
  cookie: string;
  accountId: string;
  ownUserId?: string;
}

/** Kept for compatibility; the store namespace now comes from `resolveAccountId` (ADR-0003). */
export function computeAccountId(cookie: string): string {
  return hashCookie(cookie);
}

export function loadSessionCookie(): string | null {
  const environmentCookie = process.env.WEIBO_COOKIE;
  if (environmentCookie && environmentCookie.trim().length > 0) {
    return environmentCookie.trim();
  }

  if (process.env.NODE_ENV === "test" || process.env.VITEST) {
    if (!process.env.WEIBO_SESSION_FILE) {
      return null;
    }
  }

  let sessionFilePath = path.join(process.cwd(), ".local", "weibo-session.json");
  const customFilePath = process.env.WEIBO_SESSION_FILE;
  if (customFilePath && customFilePath.trim().length > 0) {
    sessionFilePath = customFilePath.trim();
  }

  try {
    if (fs.existsSync(sessionFilePath)) {
      const fileContent = fs.readFileSync(sessionFilePath, "utf8");
      const parsedData = JSON.parse(fileContent);
      if (
        parsedData &&
        typeof parsedData.cookie === "string" &&
        parsedData.cookie.trim().length > 0
      ) {
        return parsedData.cookie.trim();
      }
    }
  } catch {
    return null;
  }

  return null;
}

export function getServerSession(): ServerSession | null {
  const cookie = loadSessionCookie();
  if (!cookie) {
    return null;
  }

  const accountId = resolveAccountId(cookie);
  const ownUserId =
    process.env.WEIBO_ACCOUNT_ID && process.env.WEIBO_ACCOUNT_ID.trim().length > 0
      ? process.env.WEIBO_ACCOUNT_ID.trim()
      : undefined;

  return {
    cookie,
    accountId,
    ownUserId,
  };
}

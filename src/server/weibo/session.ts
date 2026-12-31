import { assertView, binding, registry } from "@/server/accounts/registry";
import fs from "node:fs";
import path from "node:path";
import { accountIdForUid } from "@/server/im/account";

export interface ServerSession {
  cookie: string;
  /** `uid:<ownUserId>`: the account, not the credential, names the stored history. */
  accountId: string;
  /** The signed-in account's numeric Weibo UID. */
  ownUserId: string;
}

interface Credential {
  cookie: string;
  uid: string;
}

const UID_PATTERN = /^[0-9]{1,20}$/;

function credentialFrom(cookie: unknown, uid: unknown): Credential | null {
  if (typeof cookie !== "string" || typeof uid !== "string") {
    return null;
  }
  const trimmedCookie = cookie.trim();
  const trimmedUid = uid.trim();
  if (trimmedCookie.length === 0 || !UID_PATTERN.test(trimmedUid)) {
    return null;
  }
  return { cookie: trimmedCookie, uid: trimmedUid };
}

function resolveSessionFilePath(): string {
  const customFilePath = process.env.WEIBO_SESSION_FILE?.trim();
  return customFilePath && customFilePath.length > 0
    ? customFilePath
    : path.join(process.cwd(), ".local", "weibo-session.json");
}

/** The desktop and v2 CLI read the registry. Only standalone test harnesses
 * can fall back to an injected pair or legacy fixture. */
function loadCredential(): Credential | null {
  assertView();
  const target=binding.getStore();
  if (target || process.env.WEIBO_SHELL_KEY || process.env.WEIBO_DESKTOP_KEY) {
    const row=target ? registry().check(target,true) : registry().current();
    return row && row.login === "signed_in" ? credentialFrom(row.cookie,row.uid) : null;
  }
  if (process.env.WEIBO_COOKIE?.trim()) {
    return credentialFrom(process.env.WEIBO_COOKIE, process.env.WEIBO_ACCOUNT_ID);
  }

  if ((process.env.NODE_ENV === "test" || process.env.VITEST) && !process.env.WEIBO_SESSION_FILE) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(resolveSessionFilePath(), "utf8"));
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    return credentialFrom(record.cookie, record.uid);
  } catch {
    return null;
  }
}

export function getServerSession(): ServerSession | null {
  const credential = loadCredential();
  if (!credential) {
    return null;
  }
  return {
    cookie: credential.cookie,
    accountId: accountIdForUid(credential.uid),
    ownUserId: credential.uid,
  };
}

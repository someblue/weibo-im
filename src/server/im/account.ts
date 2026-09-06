import crypto from "node:crypto";

/**
 * Account identity is the namespace for every stored row (ADR-0003 §account-identity).
 *
 * `uid:<WEIBO_ACCOUNT_ID>` survives re-login; the cookie hash fallback does not, so history
 * written under it lands in a fresh namespace once the session is replaced. Clients only ever
 * compare the string, never parse the prefix.
 */
export function hashCookie(cookie: string): string {
  return crypto.createHash("sha256").update(cookie.trim()).digest("hex");
}

export function resolveAccountId(cookie: string): string {
  const configuredUserId = process.env.WEIBO_ACCOUNT_ID?.trim();
  if (configuredUserId && configuredUserId.length > 0) {
    return `uid:${configuredUserId}`;
  }
  return `cookie:${hashCookie(cookie)}`;
}

/** Whether history stored under this identity survives a re-login; surfaced by CLI `whoami`. */
export function isPersistentAccountId(accountId: string): boolean {
  return accountId.startsWith("uid:");
}

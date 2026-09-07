/**
 * The browser-side half of desktop login (ADR-0005).
 *
 * The page is served over loopback HTTP, so it is a *remote* origin as far as Tauri is concerned
 * and reaches these commands only because `capabilities/weibo-login.json` names our own two
 * origins. Outside the desktop app there is no bridge at all, which is the honest answer to give:
 * logging in is a thing the desktop app can do and a browser cannot.
 */

export type LoginOutcome =
  | { status: "ok"; cookieCount: number }
  | { status: "cancelled" }
  | { status: "unsupported" }
  | { status: "failed"; message: string };

/** Whether the page is running inside the desktop shell rather than a plain browser. */
export function isDesktopApp(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function invokeCommand<Result>(command: string, args?: Record<string, unknown>) {
  // Imported lazily so the Tauri bridge never has to exist for the module to load — the dev
  // server and the Playwright suite both run this code in an ordinary browser.
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<Result>(command, args);
}

/**
 * Opens Weibo's own sign-in page in a dedicated desktop window and waits for it to finish.
 *
 * Resolves rather than throwing: "the user closed the window" is an ordinary outcome, not an
 * error, and the caller renders all four cases the same way — as a state, not as a stack trace.
 */
export async function startWeiboLogin(options?: { fresh?: boolean }): Promise<LoginOutcome> {
  if (!isDesktopApp()) {
    return { status: "unsupported" };
  }
  try {
    const summary = await invokeCommand<{ cookie_count: number; has_session: boolean }>(
      "start_weibo_login",
      { fresh: options?.fresh ?? false }
    );
    return { status: "ok", cookieCount: summary.cookie_count };
  } catch (error) {
    const message = typeof error === "string" ? error : String(error);
    if (message === "cancelled") {
      return { status: "cancelled" };
    }
    return { status: "failed", message: message === "timeout" ? "登录超时，请重试" : message };
  }
}

/** Drops the stored credential. Local history is kept; the same account reconnects to it. */
export async function weiboLogout(): Promise<LoginOutcome> {
  if (!isDesktopApp()) {
    return { status: "unsupported" };
  }
  try {
    await invokeCommand<null>("weibo_logout");
    return { status: "ok", cookieCount: 0 };
  } catch (error) {
    return { status: "failed", message: typeof error === "string" ? error : String(error) };
  }
}

/**
 * Sound and operating-system notifications for new messages.
 *
 * There are two delivery channels, and which one exists is decided by where the page runs.
 * A plain browser has the Web Notification API. The desktop shell does not: its WebView is
 * WKWebView on macOS and WebView2 on Windows, and neither exposes that API reliably, which is
 * why `new Notification(...)` used to be a silent no-op in the packaged app. There the native
 * `send_desktop_notification` command is the channel, reached the same way as desktop login
 * (`@/client/desktop/login`): loopback HTTP is a *remote* origin to Tauri, so the command is
 * only allowed because `src-tauri/capabilities/notification.json` names our own origins.
 */

import { isDesktopApp } from "@/client/desktop/login";
import type { ConversationKey } from "@/types/api";
import { IMSettings } from "@/types/im";

// Keep a burst bounded even if the media backend never settles. Do not queue late
// retries: the next arrival can use any slot as soon as it is released.
const MAX_ACTIVE_SOUNDS = 20;
const SOUND_TIMEOUT_MS = 10_000;

// Slots are shared by previews and arrivals. A delayed cancellation can never
// silence a later occupant, even if the IPC runtime schedules requests out of order.
const usedSlots = new Set<number>();
let nextSlot = 0;
let serial = 0;
let macPage: Promise<number | null> | undefined;

export class MessageSounds<T> {
  private active = new Map<() => void, T | undefined>();

  get hasActive() { return this.active.size > 0; }

  cancelWhere(matches: (source: T | undefined) => boolean) {
    for (const [cancel, source] of this.active) if (matches(source)) cancel();
  }

  clear() {
    this.cancelWhere(() => true);
  }

  play(source?: T) {
    if (typeof window === "undefined" || this.active.size >= MAX_ACTIVE_SOUNDS) return;
    if ("__IM_MAC_TONE__" in window) {
      this.playMac(source);
      return;
    }
    let sound: HTMLAudioElement;
    try {
      // A live AudioContext can synchronously wait for the output device's sample rate.
      sound = new window.Audio("/message.wav");
    } catch {
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      this.active.delete(cancel);
      sound.onended = sound.onerror = null;
    };
    const cancel = () => {
      if (!this.active.has(cancel)) return;
      finish();
      try {
        // Detach the resource too: a pending play() can outlive its login or message.
        sound.pause();
        sound.removeAttribute("src");
        sound.load();
      } catch {
        // A broken media backend must not interrupt notification delivery.
      }
    };
    const timer = setTimeout(cancel, SOUND_TIMEOUT_MS);
    this.active.set(cancel, source);
    sound.onended = finish;
    sound.onerror = cancel;
    try {
      void sound.play().catch(cancel);
    } catch {
      cancel();
    }
  }

  private playMac(source?: T) {
    if (usedSlots.size >= MAX_ACTIVE_SOUNDS) return;
    while (usedSlots.has(nextSlot)) nextSlot = (nextSlot + 1) % MAX_ACTIVE_SOUNDS;
    const slot = nextSlot;
    nextSlot = (nextSlot + 1) % MAX_ACTIVE_SOUNDS;
    usedSlots.add(slot);
    const expires = Date.now() + SOUND_TIMEOUT_MS;
    let stop: (() => Promise<unknown>) | undefined;
    const finish = () => {
      if (!this.active.delete(cancel)) return;
      clearTimeout(timer);
      usedSlots.delete(slot);
    };
    const cancel = () => {
      if (!this.active.has(cancel)) return;
      finish();
      if (!stop) macPage = undefined;
      void stop?.().catch(() => {});
    };
    const timer = setTimeout(cancel, SOUND_TIMEOUT_MS);
    this.active.set(cancel, source);
    void (async () => {
      const { invoke } = await import("@tauri-apps/api/core");
      if (!this.active.has(cancel)) return;
      const pending = macPage ??= invoke<number | null>("message_sound_page");
      const page = await pending;
      if (page == null && pending === macPage) macPage = undefined;
      if (page == null || !this.active.has(cancel) || Date.now() >= expires) return;
      const change = async (play: boolean) =>
        invoke("message_sound", { page, slot, serial: ++serial, play, expires });
      stop = () => change(false);
      await change(true);
    })().then(finish, cancel);
  }
}

/**
 * Where the permission actually lives.
 *
 * Desktop permissions are managed by the OS. A successful platform call does not
 * establish whether the user has enabled banners.
 */
export type NotificationPermissionState = NotificationPermission | "system-managed";

/** Resolved rather than thrown: a notification that did not appear is a state, not a crash. */
export type NotificationOutcome =
  /** The browser constructor accepted the notification synchronously. */
  | { status: "delivered" }
  /** The platform call returned successfully. Banner visibility is still unknown. */
  | { status: "submitted" }
  /** No notification channel at all: a browser whose WebView lacks the Web Notification API. */
  | { status: "unsupported" }
  /** A browser that has the API but was refused permission. */
  | { status: "denied" }
  | {
      status: "failed";
      reason: "bridge-timeout" | "not-allowed" | "native-error" | "web-error";
      message: string;
    };

type NativeFailureReason = "bridge-timeout" | "not-allowed" | "native-error";
type NativeNotificationFailure = {
  status: "failed";
  reason: NativeFailureReason;
  message: string;
};
type NativeDiagnosticResult = "submitted" | "bridge_timeout" | "not_allowed" | "native_error";

const MAX_DIAGNOSTIC_ELAPSED_MS = 60_000;
const DIAGNOSTIC_RESULT_BY_FAILURE: Record<NativeFailureReason, NativeDiagnosticResult> = {
  "bridge-timeout": "bridge_timeout",
  "not-allowed": "not_allowed",
  "native-error": "native_error",
};

export interface NotificationTarget {
  accountId: string;
  key: ConversationKey;
  messageId: string;
}

/** Listen first, then drain a click from before mount. Never navigate from event data. */
export function watchNotificationClicks(open: (target: NotificationTarget) => void) {
  if (!isDesktopApp()) return;
  let stopped = false;
  let unlisten: (() => void) | undefined;
  void (async () => {
    const [{ invoke }, { listen }] = await Promise.all([
      import("@tauri-apps/api/core"), import("@tauri-apps/api/event"),
    ]);
    if (stopped) return;
    let pending = Promise.resolve();
    const drain = () => {
      pending = pending.then(async () => {
        if (stopped) return;
        const target = await invoke<NotificationTarget | null>("take_notification_click");
        if (!stopped && target && /^(dm|group):[0-9]{1,32}$/.test(target.key) &&
            /^[0-9]{1,32}$/.test(target.messageId)) open(target);
      }).catch(() => {});
    };
    unlisten = await listen("notification-click", drain, { target: "main" });
    if (stopped) unlisten();
    else drain();
  })().catch(() => {}); // Isolated QA and older hosts have no notification bridge.
  return () => {
    stopped = true;
    unlisten?.();
  };
}

export interface NotificationContent {
  target?: NotificationTarget;
  body: string;
  icon?: string;
  /** Browser-only key for collapsing repeats of the same message. */
  tag?: string;
}

export function readNotificationPermission(): NotificationPermissionState {
  if (isDesktopApp()) {
    return "system-managed";
  }
  if (typeof window !== "undefined" && "Notification" in window) {
    return Notification.permission;
  }
  return "default";
}

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (isDesktopApp()) {
    return "system-managed";
  }
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "denied";
  }
  if (Notification.permission === "granted") {
    return "granted";
  }
  return await Notification.requestPermission();
}

export async function sendDesktopNotification(
  title: string,
  content: NotificationContent
): Promise<NotificationOutcome> {
  return isDesktopApp()
    ? await sendNativeNotification(title, content)
    : sendWebNotification(title, content);
}

/**
 * Delivery for the message loop, where nothing is waiting on the result: the in-app toast is
 * raised either way, so a failure needs to be recorded rather than surfaced twice.
 */
export function notifyDesktop(title: string, content: NotificationContent): void {
  void sendDesktopNotification(title, content).then(outcome => {
    if (outcome.status === "failed") {
      console.warn(`Desktop notification failed: ${outcome.message}`);
    }
  });
}

async function sendNativeNotification(
  title: string,
  content: NotificationContent
): Promise<NotificationOutcome> {
  const startedAt = Date.now();
  let nativeInvoke: typeof import("@tauri-apps/api/core").invoke | undefined;
  try {
    // Imported lazily so this module still loads in a plain browser, as desktop login does.
    const { invoke } = await import("@tauri-apps/api/core");
    nativeInvoke = invoke;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        invoke("send_desktop_notification", { title, body: content.body, ...(content.target && { target: content.target }) }),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new NotificationBridgeTimeout()), 5_000);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    recordNativeDiagnostic(invoke, "submitted", elapsedSince(startedAt));
    return { status: "submitted" };
  } catch (error) {
    const failure = describeNativeFailure(error);
    if (nativeInvoke) {
      recordNativeDiagnostic(
        nativeInvoke,
        DIAGNOSTIC_RESULT_BY_FAILURE[failure.reason],
        elapsedSince(startedAt)
      );
    }
    return failure;
  }
}

class NotificationBridgeTimeout extends Error {}

/**
 * Deliberately sends no title, body, account, URL, or raw exception. Rust accepts only this fixed
 * result enum and a bounded duration, then appends the breadcrumb to desktop.log. Logging stays
 * fire-and-forget so a full or unavailable log cannot turn a successful notification into a
 * visible failure.
 */
function recordNativeDiagnostic(
  invoke: typeof import("@tauri-apps/api/core").invoke,
  result: NativeDiagnosticResult,
  elapsedMs: number
): void {
  void invoke("record_notification_diagnostic", {
    event: "notification_delivery",
    result,
    elapsedMs,
  }).catch(() => {});
}

function elapsedSince(startedAt: number): number {
  const elapsedMs = Math.round(Date.now() - startedAt);
  if (!Number.isFinite(elapsedMs)) return 0;
  return Math.min(MAX_DIAGNOSTIC_ELAPSED_MS, Math.max(0, elapsedMs));
}

function describeNativeFailure(error: unknown): NativeNotificationFailure {
  if (error instanceof NotificationBridgeTimeout) {
    return {
      status: "failed",
      reason: "bridge-timeout",
      message: "等待系统通知调用结果超时，暂时无法确认是否已发送。",
    };
  }

  const rawMessage = describeFailure(error).toLowerCase();
  if (rawMessage.includes("not allowed") || rawMessage.includes("permission")) {
    return {
      status: "failed",
      reason: "not-allowed",
      message: "应用没有调用系统通知的权限，请更新或重新安装当前版本后重试。",
    };
  }

  return {
    status: "failed",
    reason: "native-error",
    message: "未能发送系统通知，请重试。",
  };
}

function sendWebNotification(title: string, content: NotificationContent): NotificationOutcome {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return { status: "unsupported" };
  }
  if (Notification.permission !== "granted") {
    return { status: "denied" };
  }
  try {
    new Notification(title, { body: content.body, icon: content.icon, tag: content.tag });
    return { status: "delivered" };
  } catch (error) {
    return { status: "failed", reason: "web-error", message: describeFailure(error) };
  }
}

function describeFailure(error: unknown): string {
  return typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
}

export const DEFAULT_SETTINGS: IMSettings = {
  doNotDisturb: false,
  soundEnabled: true,
  desktopNotification: true,
  notifyOnMentionOnly: false,
};

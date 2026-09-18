import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

class FakeNotification {
  static permission: NotificationPermission = "granted";
  static created: { title: string; options: NotificationOptions | undefined }[] = [];

  constructor(title: string, options?: NotificationOptions) {
    FakeNotification.created.push({ title, options });
  }
}

/** The desktop shell is recognised by the Tauri bridge, exactly as desktop login recognises it. */
function runInDesktopShell() {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
}

function runInBrowser(permission: NotificationPermission | "missing") {
  if (permission === "missing") {
    vi.stubGlobal("window", {});
    return;
  }
  FakeNotification.permission = permission;
  vi.stubGlobal("window", { Notification: FakeNotification });
  vi.stubGlobal("Notification", FakeNotification);
}

beforeEach(() => {
  vi.resetModules();
  invoke.mockReset();
  invoke.mockResolvedValue(null);
  FakeNotification.created = [];
});
afterEach(() => vi.unstubAllGlobals());

describe("operating-system notifications", () => {
  it("posts through the native plugin in the desktop shell, where the Web API does not exist", async () => {
    runInDesktopShell();
    const { sendDesktopNotification } = await import("@/client/im/notifications");

    expect(await sendDesktopNotification("张三", { body: "张三: 在吗", tag: "user:1:1014" }))
      .toEqual({ status: "delivered" });
    expect(invoke).toHaveBeenCalledWith("plugin:notification|notify", {
      // `tag` has no counterpart in the plugin's payload; sending it would be silently dropped.
      options: { title: "张三", body: "张三: 在吗" },
    });
    expect(FakeNotification.created).toHaveLength(0);
  });

  it("reports a refused native delivery instead of losing it", async () => {
    runInDesktopShell();
    invoke.mockRejectedValueOnce("notification.notify not allowed");
    const { sendDesktopNotification } = await import("@/client/im/notifications");

    expect(await sendDesktopNotification("张三", { body: "张三: 在吗" })).toEqual({
      status: "failed",
      message: "notification.notify not allowed",
    });
  });

  it("never asks the desktop for a permission it cannot grant", async () => {
    runInDesktopShell();
    const { readNotificationPermission, requestNotificationPermission } =
      await import("@/client/im/notifications");

    expect(readNotificationPermission()).toBe("system-managed");
    expect(await requestNotificationPermission()).toBe("system-managed");
    // `request-permission` is absent from the capability precisely because nothing calls it.
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps using the Web API in a plain browser, with the tag that collapses repeats", async () => {
    runInBrowser("granted");
    const { readNotificationPermission, sendDesktopNotification } =
      await import("@/client/im/notifications");

    expect(readNotificationPermission()).toBe("granted");
    expect(await sendDesktopNotification("张三", { body: "张三: 在吗", tag: "user:1:1014" }))
      .toEqual({ status: "delivered" });
    expect(FakeNotification.created).toEqual([
      { title: "张三", options: { body: "张三: 在吗", icon: undefined, tag: "user:1:1014" } },
    ]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("separates an unauthorised browser from one that has no notifications at all", async () => {
    runInBrowser("default");
    const denied = await import("@/client/im/notifications");
    expect(await denied.sendDesktopNotification("张三", { body: "在吗" }))
      .toEqual({ status: "denied" });
    expect(FakeNotification.created).toHaveLength(0);

    vi.resetModules();
    runInBrowser("missing");
    const unsupported = await import("@/client/im/notifications");
    expect(await unsupported.sendDesktopNotification("张三", { body: "在吗" }))
      .toEqual({ status: "unsupported" });
    expect(unsupported.readNotificationPermission()).toBe("default");
  });

  it("lets the message loop fire and forget: a failed banner never breaks polling", async () => {
    runInDesktopShell();
    invoke.mockRejectedValue("state_failed");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { notifyDesktop } = await import("@/client/im/notifications");

    expect(() => notifyDesktop("张三", { body: "在吗" })).not.toThrow();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(
      "Desktop notification failed: state_failed"
    ));
    warn.mockRestore();
  });
});

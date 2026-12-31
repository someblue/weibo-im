import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const listen = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/event", () => ({ listen }));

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
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("packaged Mac message sound", () => {
  it("limits both commands to the packaged Mac main webview at its exact origin", () => {
    const capability = JSON.parse(readFileSync("src-tauri/capabilities/message-sound.json", "utf8"));
    expect(capability).toMatchObject({
      platforms: ["macOS"], local: false, webviews: ["main"],
      remote: { urls: ["http://127.0.0.1:43183"] }, permissions: ["allow-message-sound"],
    });
    expect(capability.windows).toBeUndefined();
    const permission = readFileSync("src-tauri/permissions/message_sound.toml", "utf8");
    expect(permission).toContain('commands.allow = ["message_sound_page", "message_sound"]');
  });

  it("uses only opaque slots, keeps the source until completion and cancels in order", async () => {
    const Audio = vi.fn();
    vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke }, __IM_MAC_TONE__: true, Audio });
    const { MessageSounds } = await import("@/client/im/notifications");
    const sounds = new MessageSounds<string>();
    const done: (() => void)[] = [];
    invoke.mockImplementation((name, args) => {
      if (name === "message_sound_page") return Promise.resolve(7);
      return args.play ? new Promise<void>(resolve => done.push(resolve)) : Promise.resolve();
    });
    sounds.play("cancelled before dispatch");
    sounds.clear();
    sounds.play("first");
    sounds.play("second");
    await vi.waitFor(() => expect(done).toHaveLength(2));
    const [, first] = invoke.mock.calls[1];
    expect(first).toEqual({ page: 7, slot: expect.any(Number), serial: expect.any(Number),
      play: true, expires: expect.any(Number) });
    sounds.cancelWhere(item => item === "first");
    const [, cancel] = invoke.mock.calls[3];
    expect(cancel).toMatchObject({ page: 7, slot: first.slot, play: false });
    expect(cancel.serial).toBeGreaterThan(first.serial);
    done[0]();
    await Promise.resolve();
    expect(sounds.hasActive).toBe(true);
    done[1]();
    await vi.waitFor(() => expect(sounds.hasActive).toBe(false));
    expect(Audio).not.toHaveBeenCalled();
  });

  it("does not fall back on rejection and can submit the next arrival", async () => {
    const Audio = vi.fn();
    vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke }, __IM_MAC_TONE__: true, Audio });
    const { MessageSounds } = await import("@/client/im/notifications");
    const sounds = new MessageSounds();
    invoke.mockRejectedValueOnce(new Error("bridge")).mockResolvedValueOnce(3);
    sounds.play();
    await vi.waitFor(() => expect(sounds.hasActive).toBe(false));
    sounds.play();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("message_sound",
      expect.objectContaining({ page: 3, play: true })));
    expect(Audio).not.toHaveBeenCalled();
  });
});

describe("message sound", () => {
  it("submits the first sound and later sounds independently, even if playback stalls or fails", async () => {
    const { MessageSounds } = await import("@/client/im/notifications");
    const sounds = new MessageSounds();
    const coldStart = vi.fn();
    const play = vi.fn<() => Promise<void>>()
      .mockReturnValueOnce(new Promise(() => {}))
      .mockRejectedValueOnce(new Error("playback denied"))
      .mockImplementationOnce(() => { throw new Error("unavailable"); })
      .mockResolvedValue(undefined);
    const sources: string[] = [];
    class Audio {
      constructor(src: string) { sources.push(src); }
      play = play;
    }
    const browser = { AudioContext: coldStart, webkitAudioContext: coldStart };
    vi.stubGlobal("window", browser);
    sounds.play(); // no media element support
    Object.assign(browser, { Audio });
    for (let i = 0; i < 4; i++) sounds.play();
    expect(coldStart).not.toHaveBeenCalled();
    expect(sources).toEqual(Array(4).fill("/message.wav"));
    expect(play).toHaveBeenCalledTimes(4);
    sounds.clear();
  });

  it("bounds stalled bursts, reuses finished slots and clears remaining loads without a retry queue", async () => {
    vi.useFakeTimers();
    const { MessageSounds } = await import("@/client/im/notifications");
    const sounds = new MessageSounds();
    const requests: Audio[] = [];
    class Audio {
      constructor(public src: string) { requests.push(this); }
      onended?: () => void;
      onerror?: () => void;
      play = () => new Promise<void>(() => {});
      pause = vi.fn();
      removeAttribute(name: string) { if (name === "src") this.src = ""; }
      load = vi.fn();
    }
    vi.stubGlobal("window", { Audio });
    for (let i = 0; i < 200; i++) sounds.play();
    expect(requests).toHaveLength(20);
    expect(requests[0].src).toBe("/message.wav");
    expect(requests[1].src).toBe("/message.wav");
    requests[0].onended!();
    requests[1].onerror!();
    sounds.play();
    sounds.play();
    expect(requests).toHaveLength(22);
    vi.advanceTimersByTime(10_000);
    expect(requests[0].pause).not.toHaveBeenCalled();
    for (const request of requests.slice(1)) {
      expect(request.src).toBe("");
      expect(request.load).toHaveBeenCalledOnce();
    }
    expect(vi.getTimerCount()).toBe(0);
    sounds.play();
    expect(requests).toHaveLength(23);
    expect(requests[22].src).toBe("/message.wav");
    sounds.clear();
  });

  it("ships the original 150 ms sine sweep and exponential gain in a mono PCM file", () => {
    const wave = readFileSync("public/message.wav");
    expect(wave.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wave.readUInt32LE(4)).toBe(wave.length - 8);
    expect(wave.toString("ascii", 8, 16)).toBe("WAVEfmt ");
    expect(wave.readUInt16LE(20)).toBe(1);
    expect(wave.readUInt16LE(22)).toBe(1);
    const rate = wave.readUInt32LE(24);
    expect(rate).toBe(48_000);
    expect(wave.readUInt16LE(34)).toBe(16);
    expect(wave.toString("ascii", 36, 40)).toBe("data");
    const samples = rate * 0.15;
    expect(wave.readUInt32LE(40)).toBe(samples * 2);
    expect(wave.length).toBe(44 + samples * 2);
    // Integrate the original exponential 880 → 1320 Hz ramp, then hold 1320 Hz.
    const k = Math.log(1320 / 880) / 0.08;
    let maxError = 0;
    for (let i = 0; i < samples; i++) {
      const t = i / rate;
      const cycles = 880 * Math.expm1(k * Math.min(t, 0.08)) / k + 1320 * Math.max(0, t - 0.08);
      const gain = 0.08 * (0.001 / 0.08) ** (t / 0.15);
      const sample = 32767 * gain * Math.sin(2 * Math.PI * cycles);
      maxError = Math.max(maxError, Math.abs(wave.readInt16LE(44 + i * 2) - sample));
    }
    expect(maxError).toBeLessThanOrEqual(0.501);
  });
});

describe("operating-system notifications", () => {
  it("waits for the native command in the desktop shell, where the Web API does not exist", async () => {
    runInDesktopShell();
    const { sendDesktopNotification } = await import("@/client/im/notifications");

    expect(await sendDesktopNotification("张三", { body: "张三: 在吗", tag: "user:1:1014" }))
      .toEqual({ status: "submitted" });
    expect(invoke).toHaveBeenNthCalledWith(1, "send_desktop_notification", {
      title: "张三", body: "张三: 在吗",
    });
    expect(invoke).toHaveBeenNthCalledWith(2, "record_notification_diagnostic", {
      event: "notification_delivery",
      result: "submitted",
      elapsedMs: expect.any(Number),
    });
    expect(FakeNotification.created).toHaveLength(0);
  });

  it.each(["success", "failure"])("waits for asynchronous platform %s before logging", async result => {
    runInDesktopShell();
    vi.useFakeTimers();
    const platform = Promise.withResolvers<void>();
    invoke.mockReturnValueOnce(platform.promise);
    const { sendDesktopNotification } = await import("@/client/im/notifications");

    const settled = vi.fn();
    const outcome = sendDesktopNotification("测试", { body: "合成通知" });
    void outcome.then(settled);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();

    if (result === "success") {
      platform.resolve();
      await expect(outcome).resolves.toEqual({ status: "submitted" });
    } else {
      platform.reject("notification_delivery_failed");
      await expect(outcome).resolves.toMatchObject({ status: "failed", reason: "native-error" });
    }
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenLastCalledWith("record_notification_diagnostic", {
      event: "notification_delivery",
      result: result === "success" ? "submitted" : "native_error",
      elapsedMs: 1_000,
    });
  });

  it("reports a refused native delivery instead of losing it", async () => {
    runInDesktopShell();
    invoke.mockRejectedValueOnce("send_desktop_notification not allowed");
    const { sendDesktopNotification } = await import("@/client/im/notifications");

    expect(await sendDesktopNotification("张三", { body: "张三: 在吗" })).toEqual({
      status: "failed",
      reason: "not-allowed",
      message: "应用没有调用系统通知的权限，请更新或重新安装当前版本后重试。",
    });
    expect(invoke).toHaveBeenNthCalledWith(2, "record_notification_diagnostic", {
      event: "notification_delivery",
      result: "not_allowed",
      elapsedMs: expect.any(Number),
    });
  });

  it("bounds a native bridge that never answers, so the test button cannot wait forever", async () => {
    vi.useFakeTimers();
    runInDesktopShell();
    invoke.mockImplementationOnce(() => new Promise(() => {}));
    const { sendDesktopNotification } = await import("@/client/im/notifications");

    const outcome = sendDesktopNotification("测试", { body: "合成通知" });
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(outcome).resolves.toEqual({
      status: "failed",
      reason: "bridge-timeout",
      message: "等待系统通知调用结果超时，暂时无法确认是否已发送。",
    });
    expect(invoke).toHaveBeenNthCalledWith(2, "record_notification_diagnostic", {
      event: "notification_delivery",
      result: "bridge_timeout",
      elapsedMs: 5_000,
    });
  });

  it("does not let a desktop.log failure change a submitted notification result", async () => {
    runInDesktopShell();
    invoke.mockResolvedValueOnce(null).mockRejectedValueOnce("diagnostic_unavailable");
    const { sendDesktopNotification } = await import("@/client/im/notifications");

    await expect(sendDesktopNotification("测试", { body: "合成通知" }))
      .resolves.toEqual({ status: "submitted" });
    expect(invoke).toHaveBeenNthCalledWith(2, "record_notification_diagnostic", {
      event: "notification_delivery",
      result: "submitted",
      elapsedMs: expect.any(Number),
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
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("record_notification_diagnostic", expect.anything()));
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

it("keeps the precise desktop click target out of the diagnostic", async () => {
  runInDesktopShell();
  const { sendDesktopNotification } = await import("@/client/im/notifications");
  const target = { accountId: "uid:42", key: "dm:303" as const, messageId: "3001" };
  await sendDesktopNotification("same", { body: "same", target });
  expect(invoke.mock.calls[0]).toEqual(["send_desktop_notification", { title: "same", body: "same", target }]);
  expect(invoke.mock.calls[1][1]).not.toHaveProperty("target");
});

it("pulls after subscribing, ignores event payloads and refuses malformed click targets", async () => {
  runInDesktopShell();
  const { watchNotificationClicks } = await import("@/client/im/notifications");
  const open = vi.fn();
  const remove = vi.fn();
  listen.mockResolvedValue(remove);
  const target = { accountId: "uid:42", key: "dm:303", messageId: "3001" };
  invoke.mockResolvedValueOnce(target).mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...target, key: "dm:303:400" })
    .mockResolvedValueOnce({ ...target, messageId: "../123" });
  const stop = watchNotificationClicks(open);
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith(target));
  expect(listen).toHaveBeenCalledWith("notification-click", expect.any(Function), { target: "main" });
  expect(listen).toHaveBeenCalledBefore(invoke);
  const wake = listen.mock.calls[0][1];
  for (let i = 0; i < 3; i++) wake({ payload: target });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(4));
  expect(open).toHaveBeenCalledTimes(1);
  stop?.();
  expect(remove).toHaveBeenCalledOnce();
});

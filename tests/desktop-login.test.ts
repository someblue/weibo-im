import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

beforeEach(() => {
  vi.resetModules();
  invoke.mockReset();
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
});
afterEach(() => vi.unstubAllGlobals());

describe("desktop authentication contract", () => {
  it("does not claim success from an unverified or malformed native response", async () => {
    const { startWeiboLogin } = await import("@/client/desktop/login");
    for (const summary of [null, {}, { has_session: false, cookie_count: 6 }, { has_session: true, cookie_count: 0 }]) {
      invoke.mockResolvedValueOnce(summary);
      expect((await startWeiboLogin()).status).toBe("failed");
    }
  });

  it("coalesces repeated clicks into one isolated authentication attempt", async () => {
    const { startWeiboLogin } = await import("@/client/desktop/login");
    let resolve!: (value: unknown) => void;
    invoke.mockReturnValue(new Promise(settle => { resolve = settle; }));
    const first = startWeiboLogin();
    expect(startWeiboLogin()).toBe(first);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    expect(invoke).toHaveBeenCalledWith("start_weibo_login", undefined);
    resolve({ has_session: true, cookie_count: 2 });
    expect(await first).toEqual({ status: "ok", cookieCount: 2 });
  });

  it("logout discards a successful login response already in transit", async () => {
    const { startWeiboLogin, weiboLogout } = await import("@/client/desktop/login");
    let resolve!: (value: unknown) => void;
    invoke.mockImplementation(command => command === "start_weibo_login"
      ? new Promise(settle => { resolve = settle; }) : Promise.resolve(null));
    const pending = startWeiboLogin();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    expect((await weiboLogout()).status).toBe("ok");
    resolve({ has_session: true, cookie_count: 2 });
    expect(await pending).toEqual({ status: "cancelled" });
  });

  it("allows retry after cancellation, and gives actionable errors without raw details", async () => {
    const { startWeiboLogin, weiboLogout } = await import("@/client/desktop/login");
    invoke.mockRejectedValueOnce("cancelled");
    expect(await startWeiboLogin()).toEqual({ status: "cancelled" });
    invoke.mockRejectedValueOnce("save_failed");
    expect(await startWeiboLogin()).toMatchObject({ status: "failed", message: expect.stringContaining("无法保存") });
    invoke.mockRejectedValueOnce("raw diagnostic containing SUB=secret");
    expect(await startWeiboLogin()).toEqual({ status: "failed", message: "登录未完成，请重试。" });
    invoke.mockRejectedValueOnce("logout_failed");
    expect(await weiboLogout()).toMatchObject({ status: "failed", message: expect.stringContaining("可能仍被保留") });
  });

  it("never invokes native authentication from a plain browser", async () => {
    vi.stubGlobal("window", {});
    const { startWeiboLogin, weiboLogout } = await import("@/client/desktop/login");
    expect(await startWeiboLogin()).toEqual({ status: "unsupported" });
    expect(await weiboLogout()).toEqual({ status: "unsupported" });
    expect(invoke).not.toHaveBeenCalled();
  });
});

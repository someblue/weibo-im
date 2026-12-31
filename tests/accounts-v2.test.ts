import { closeDatabases } from "@/server/store/close";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { registry, resetRegistryForTests, binding, instanceId } from "@/server/accounts/registry";
import { finish } from "@/server/accounts/operations";
import { getServerSession } from "@/server/weibo/session";
import { GET, POST } from "@/app/api/cli/v2/[...path]/route";
import { GET as health } from "@/app/api/desktop/health/route";
import { GET as video, HEAD as videoHead } from "@/app/api/video/route";
import { GET as desktopMessages } from "@/app/api/weibo/messages/route";
import { desktopView } from "@/server/accounts/registry";
import { readDesktopReminder, writeDesktopReminder } from "@/client/im/desktop-group-reminder";
import { savedSelection, saveSelection } from "@/client/agent/preference";
import { readTemplates, writeTemplates } from "@/client/agent/templates";
import { claim, status } from "@/server/store/support-replies";
import { flightKey, singleFlight } from "@/server/im/history-queue";
import { resolveAgentWorkspace } from "@/server/acp/env";
import { insertAgentSession, getAgentSession } from "@/server/store/agent-sessions";
import { proxy } from "@/proxy";
import { runCli } from "@/cli/run";
import { createTestContext, startMockServer, makeContactsResponse } from "./cli/helpers";
import { storeGlobals } from "@/server/store/globals";
import { searchFileDatabase } from "@/server/store/search-worker";
import { getDatabase, resetStoreForTests } from "@/server/store/db";

let root: string;
const one = { uid: "101", store: "1".repeat(32), cookie: "test-a" };
const two = { uid: "202", store: "2".repeat(32), cookie: "test-b" };
const origin = "http://127.0.0.1:39998";
function request(path: string, body?: object, target?: { uid: string; revision: string }) {
  const req = new NextRequest(origin + "/api/cli/v2/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      origin,
      host: "127.0.0.1:39998",
      "Content-Type": "application/json",
      "X-CLI-Protocol": "2",
      "X-IM-Instance": instanceId,
      ...(target ? { "X-IM-UID": target.uid, "X-IM-Revision": target.revision } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return body ? POST(req) : GET(req);
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "im-67-"));
  vi.stubEnv("WEIBO_IM_DATA_DIR", root);
  vi.stubEnv("WEIBO_SESSION_FILE", join(root, "weibo-session.json"));
  vi.stubEnv("WEIBO_DESKTOP_KEY", "synthetic-desktop");
  vi.stubEnv("WEIBO_IM_DB", join(root, "history.sqlite"));
  vi.stubEnv("PORT", "39998");
  resetStoreForTests();
});
afterEach(async () => {
  await closeDatabases();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
describe("account registry and CLI v2", () => {
  it("closes both writers and retired search readers across directory changes without reopening", async () => {
    const previous = registry().db;
    const history = getDatabase();
    await searchFileDatabase({ sql: "select 1", bindings: [] });
    const next = join(root, "next");
    vi.stubEnv("WEIBO_IM_DATA_DIR", next);
    vi.stubEnv("WEIBO_IM_DB", join(next, "history.sqlite"));
    const current = registry().db;
    const other = getDatabase();
    expect(previous.isOpen).toBe(false);
    expect(current.isOpen).toBe(true);
    await searchFileDatabase({ sql: "select 1", bindings: [] });
    await Promise.all([closeDatabases(), closeDatabases()]);
    expect(history.isOpen).toBe(false);
    expect(current.isOpen).toBe(false);
    expect(other.isOpen).toBe(false);
    expect(storeGlobals().db).toBeNull();
    for (const folder of [root, next]) {
      for (const suffix of ["-wal", "-shm"]) expect(existsSync(join(folder, "history.sqlite" + suffix))).toBe(false);
    }
  });

  it("closes databases when initialization fails before publishing a handle", async () => {
    await closeDatabases();
    const broken = join(root, "broken.sqlite");
    writeFileSync(broken, "invalid database");
    writeFileSync(join(root, "accounts.sqlite"), "invalid database");
    vi.stubEnv("WEIBO_IM_DB", broken);
    const closed = vi.spyOn(DatabaseSync.prototype, "close");
    try {
      expect(() => registry()).toThrow();
      expect(() => getDatabase()).toThrow();
      expect(closed).toHaveBeenCalledTimes(2);
      expect(storeGlobals().db).toBeNull();
    } finally {
      closed.mockRestore();
    }
  });

  it("adopts one legacy session exactly once and never chooses a current or online account among two", async () => {
    const file = join(root, "weibo-session.json");
    expect((await (await request("resolve", {})).json()).error.code).toBe("NO_ACCOUNTS");
    resetRegistryForTests();
    writeFileSync(file, JSON.stringify(one));
    const a = registry().resolve({});
    expect(a.uid).toBe(one.uid);
    expect(existsSync(file)).toBe(false);
    expect(getServerSession()?.cookie).toBe(one.cookie);
    resetRegistryForTests();
    expect(registry().resolve({})).toEqual(a);
    registry().change({ action: "add" }, two);
    const b = registry().resolve({ uid: two.uid });
    registry().change({ action: "logout", target: b });
    expect((await (await request("resolve", {})).json()).error.code).toBe("ACCOUNT_REQUIRED");
    expect((await request("search?q=x", undefined, b)).status).toBe(401);
    expect((await request("search?q=x", undefined, a)).headers.get("x-im-uid")).toBe("101");
    registry().change({ action: "remove", target: registry().resolve({ uid: two.uid }) });
    expect(registry().resolve({})).toEqual(a);
    expect((await health().json()).cliProtocol).toBe(2);
    const list = await (await request("accounts")).json();
    expect(Object.keys(list.accounts[0]).sort()).toEqual([
      "desktopCurrent",
      "login",
      "name",
      "online",
      "profile",
      "uid",
    ]);
    expect(JSON.stringify(list)).not.toContain(one.cookie);
  });
  it("rejects unpinned likes and desktop overrides before any upstream write", async () => {
    const db = registry();
    db.change({ action: "add" }, one);
    const target = db.resolve({});
    const body = { conversationKey: "group:3", messageId: "5", selected: true };
    expect((await health().json()).capabilities).toContain("like");
    expect(proxy(new NextRequest(origin + "/api/weibo/like", { method: "POST", headers: { host: "127.0.0.1:39998", origin } })).status).toBe(426);
    expect((await (await request("like", body)).json()).error.code).toBe("ACCOUNT_REQUIRED");
    for (const extra of [{ uid: "101" }, { accountId: "uid:101" }, { action: "refresh" }, { selected: 1 },
      { conversationKey: "dm:3" }, { name: "good" }]) {
      expect((await request("like", { ...body, ...extra }, target)).status).toBe(400);
    }
    db.change({ action: "bind", name: "day", target });
    expect((await (await request("like", body, target)).json()).error.code).toBe("ACCOUNT_CHANGED");
  });
  it("pins concurrent requests independently of desktop selection and refuses stale renewal", async () => {
    const db = registry();
    db.change({ action: "add" }, one);
    db.change({ action: "add" }, two);
    const [a, b] = db.rows();
    const results = await Promise.all(
      [a, b].map((row) =>
        binding.run(row, async () => {
          await Promise.resolve();
          db.select(b);
          await Promise.resolve();
          return getServerSession()?.cookie;
        }),
      ),
    );
    expect(results).toEqual([one.cookie, two.cookie]);
    expect(db.current()?.uid).toBe(two.uid);
    db.change({ action: "renew", target: a }, { ...one, cookie: "fresh" });
    expect(db.check(a, true).cookie).toBe("fresh");
    expect(() => db.change({ action: "login", target: a }, two)).toThrow(/目标/);
    db.change({ action: "logout", target: a });
    expect(() => db.change({ action: "renew", target: a }, one)).toThrow(/状态/);
    expect(db.check(b, true).cookie).toBe(two.cookie);
    db.observe(b, "SESSION_EXPIRED");
    expect((await (await request("search?q=x", undefined, b)).json()).error.code).toBe("SESSION_EXPIRED");
  });
  it("rejects an old document after A to B to A even between proxy and handler", async () => {
    const db = registry();
    db.change({ action: "add" }, one);
    db.change({ action: "add" }, two);
    const [a, b] = db.rows();
    const view = db.viewToken();
    const req = new NextRequest(origin + "/api/weibo/messages?id=301&isGroup=true", {
      headers: {
        host: "127.0.0.1:39998",
        cookie: "im_desktop_39998=synthetic-desktop; im_view_39998=" + view,
        "x-im-desktop-view": view,
      },
    });
    expect(proxy(req).status).toBe(200);
    db.select(b);
    expect(proxy(req).status).toBe(409);
    expect((await desktopMessages(req)).status).toBe(409);
    expect((await video(req)).status).toBe(409);
    expect((await videoHead(req)).status).toBe(409);
    db.select(a);
    expect(proxy(req).status).toBe(409);
    expect(db.check(a, true).revision).toBe(a.revision);
  });
  it("does not join a desktop request whose view can expire while CLI is reading the same page", async () => {
    const db = registry();
    db.change({action:"add"},one);
    db.change({action:"add"},two);
    const [a,b]=db.rows();
    const who = { uid:a.uid,revision:a.revision,credentialGeneration:a.generation };
    let release!:()=>void;
    const gate = new Promise<void>(resolve => { release=resolve; });
    const load = () => singleFlight("same-page", async () => {
      await gate;
      return getServerSession()?.ownUserId;
    });
    const desktop = desktopView.run(db.viewToken(), () => binding.run({...who,desktop:true},load));
    const cli = binding.run(who,load);
    db.select(b);
    release();
    await expect(desktop).rejects.toThrow(/状态/);
    await expect(cli).resolves.toBe(a.uid);
  });
  it("keeps group reminders, Agent settings, templates and support receipts with the displayed UID", () => {
    const db = registry();
    db.change({ action: "add" }, one);
    db.change({ action: "add" }, two);
    const [a, b] = db.rows();
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    const account = () => getServerSession()!.accountId;
    const inquiry = () => ({ accountId: account(), conversationKey: "group:30" as const, askMid: "7", session: "" });
    const selection = { agentId: "codex" as const, model: "synthetic", effort: "high" };
    const reminder = { enabled: true, mentions: true, redPackets: false, airborne: false, keywords: ["值班"], members: [] };
    const templates = [{ id: "test", title: "值班记录", prompt: "汇总值班记录" }];
    try {
      saveSelection(account(), selection);
      writeDesktopReminder(account(), "30", reminder);
      expect(writeTemplates(account(), readTemplates(account()), templates).status).toBe("ready");
      expect(claim(inquiry(), "version", 0)).toBe("version");
      db.select(b);
      expect(savedSelection(account())).toBeNull();
      expect(readDesktopReminder(account(), "30")).toBeUndefined();
      expect(readTemplates(account())).toMatchObject({ status: "ready", raw: null });
      expect(status(inquiry()).attempt).toBe(0);
      db.select(a);
      expect(savedSelection(account())).toEqual(selection);
      expect(readDesktopReminder(account(), "30")).toEqual(reminder);
      expect(readTemplates(account())).toMatchObject({ status: "ready", items: templates });
      expect(status(inquiry()).attempt).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("keeps Agent workspaces and old conversations private across switches", () => {
    const db = registry();
    db.change({ action: "add" }, one);
    db.change({ action: "add" }, two);
    const [a, b] = db.rows();
    const workspace = resolveAgentWorkspace();
    insertAgentSession({
      id: "id",
      agentId: "codex",
      acpSessionId: "abc",
      title: "private",
      cwd: workspace,
      model: null,
      effort: null,
      conversationKey: null,
      promptCount: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    db.select(b);
    expect(resolveAgentWorkspace()).not.toBe(workspace);
    expect(getAgentSession("id")).toBeNull();
    db.select(a);
    expect(getAgentSession("id")?.title).toBe("private");
  });
  it("separates old and renewed upstream flights and ignores the old credential's late failure", () => {
    const db = registry();
    db.change({ action: "add" }, one);
    const old = db.current()!;
    const key = (row: typeof old) =>
      binding.run({ ...row, credentialGeneration: row.generation }, () => flightKey("same"));
    db.change({ action: "renew", target: old }, { ...one, cookie: "new" });
    const next = db.current()!;
    expect(key(old)).not.toBe(key(next));
    db.observe(old, "SESSION_EXPIRED");
    expect(db.check({ uid: old.uid, revision: old.revision }, true).cookie).toBe("new");
    db.observe(next, "ACCOUNT_BLOCKED");
    expect(() => db.check(next, true)).toThrow(/禁用/);
  });
  it("commits confirmed changes once and invalidates both sides of a binding move", async () => {
    const db = registry();
    db.change({ action: "add" }, one);
    db.change({ action: "add" }, two);
    const [a, b] = db.rows();
    const op = await request("profiles/bind", { name: "a" }, a);
    expect(op.status).toBe(202);
    const { operationId } = await op.json();
    expect((await request("operations/" + operationId)).status).toBe(202);
    finish(operationId, true);
    expect((await request("operations/" + operationId)).status).toBe(200);
    expect(() => finish(operationId, true)).toThrow();
    expect(() => db.check(a)).toThrow();
    expect(() => db.change({ action: "bind", target: b, name: "a" })).toThrow();
    db.change({ action: "rename", target: db.resolve({ profile: "a" }), name: "a", newName: "observer" });
    const original = db.resolve({ profile: "observer" });
    db.change({
      action: "rebind",
      target: b,
      name: "observer",
      fromUid: a.uid,
      fromRevision: original.revision,
    });
    expect(() => db.check(original)).toThrow();
    expect(() => db.check(b)).toThrow();
    const moved = db.resolve({ profile: "observer" });
    expect(moved.uid).toBe(two.uid);
    db.change({ action: "unbind", target: moved, name: "observer" });
    expect(() => db.resolve({ profile: "observer" })).toThrow();
  });
  it("requires a private desktop channel even with same-origin headers", () => {
    for (const path of ["weibo/contacts", "weibo/send-batch", "backup", "avatar", "agent/sessions"]) {
      const req = new NextRequest(origin + "/api/" + path, { headers: { origin, host: "127.0.0.1:39998" } });
      expect(proxy(req).status).toBe(426);
      req.cookies.set("im_desktop_39998", "synthetic-desktop");
      expect(proxy(req).status).toBe(409);
      req.cookies.set("im_view_39998", registry().viewToken());
      expect(proxy(req).status).toBe(200);
    }
  });
  it.each([
    ["--uid 01", "INVALID_UID"],
    ["--uid uid:1", "INVALID_UID"],
    ["--profile All", "INVALID_PROFILE"],
    ["--profile current", "INVALID_PROFILE"],
    ["--uid=1 --profile=a", "ACCOUNT_CONFLICT"],
    ["--uid 1 --uid 1", "ACCOUNT_DUPLICATE"],
    ["--account uid:1", "ACCOUNT_FLAG_REMOVED"],
    ["--as uid:1", "AS_UNSUPPORTED"],
  ])("rejects %s before connecting", async (args, code) => {
    const out = createTestContext();
    expect(await runCli(["contacts", ...args.split(" ")], out.context)).toBe(2);
    expect(JSON.parse(out.stderr().trim().split("\n").at(-1)!).error.code).toBe(code);
  });
  it("rejects incompatible health, unknown aliases, implicit multiple accounts and mismatched replies", async () => {
    const old = await startMockServer({}, { health: { json: { service: "weibo-im-desktop" } } });
    try {
      const out = createTestContext();
      expect(await runCli(["contacts", "--server", old.url], out.context)).toBe(3);
      expect(out.stderr()).toContain("CLI_INCOMPATIBLE");
      expect(old.requests).toHaveLength(1);
    } finally {
      await old.close();
    }
    const mock = await startMockServer({
      "/api/cli/v2/resolve": ({ body }) => {
        const selector = JSON.parse(body.toString());
        return selector.uid === "5566"
          ? { json: { ok: true, uid: "5566", profile: null, revision: "r1" } }
          : {
              status: 400,
              json: {
                ok: false,
                error: {
                  code: selector.profile
                    ? "PROFILE_NOT_FOUND"
                    : selector.uid
                      ? "ACCOUNT_NOT_FOUND"
                      : "ACCOUNT_REQUIRED",
                },
              },
            };
      },
      "/api/cli/v2/contacts": { json: { ...makeContactsResponse([]), uid: "5567" } },
    });
    try {
      for (const [args, code] of [
        ["", "ACCOUNT_REQUIRED"],
        ["--profile=a", "PROFILE_NOT_FOUND"],
        ["--uid=9", "ACCOUNT_NOT_FOUND"],
        ["--uid=5566", "ACCOUNT_MISMATCH"],
      ]) {
        const out = createTestContext();
        expect(await runCli(["contacts", "--server", mock.url, ...(args ? [args] : [])], out.context)).toBe(
          code === "ACCOUNT_MISMATCH" ? 1 : 2,
        );
        expect(out.stderr()).toContain(code);
        expect(out.stdout()).toBe("");
      }
    } finally {
      await mock.close();
    }
  });
});

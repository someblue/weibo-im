import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import http from "node:http";
import os from "node:os";
import { chromium, webkit, expect } from "@playwright/test";

const token = randomBytes(32).toString("hex");
const port = 43184;
const origin = `http://127.0.0.1:${port}`;
const cookie = `weibo-desktop=${token}`;
let child;
let directory;
let manifest;
let output = "";

before(async () => {
  mkdirSync("artifacts", { recursive: true });
  directory = mkdtempSync(path.join(os.tmpdir(), "weibo-desktop-relocated-"));
  cpSync(process.env.DESKTOP_RUNTIME_DIR || "src-tauri/runtime", directory, { recursive: true, verbatimSymlinks: true });
  manifest = JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8"));
  child = spawn(path.join(directory, "node"), [path.join(directory, "launcher.cjs")], {
    cwd: directory,
    env: { HOME: process.env.HOME, PATH: "/usr/bin:/bin", WEIBO_DESKTOP_TOKEN: token,
      WEIBO_DESKTOP_PARENT_PID: String(process.pid), WEIBO_DESKTOP_PORT: String(port),
      WEIBO_SESSION_FILE: path.join(directory, "missing-session.json") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", bytes => { output += bytes; });
  child.stderr.on("data", bytes => { output += bytes; });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Server exited: ${output}`);
    try {
      const response = await fetch(`${origin}/api/desktop/health`, { headers: { "x-weibo-desktop-token": token } });
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Server failed to become ready: ${output}`);
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill();
    await once(child, "exit");
  }
  if (directory) rmSync(directory, { recursive: true, force: true });
});

test("relocated bundled Node serves exact build without system Node, pnpm, or port 3000", async () => {
  const response = await fetch(`${origin}/api/desktop/health`, { headers: { "x-weibo-desktop-token": token } });
  assert.deepEqual(await response.json(), { service: "weibo-im-desktop", buildId: manifest.buildId, revision: manifest.revision });
  const html = await (await fetch(origin, { headers: { cookie } })).text();
  const asset = html.match(/src="([^"]+\.js[^\"]*)"/)[1];
  assert.equal((await fetch(new URL(asset, origin), { headers: { cookie } })).status, 200);
});

test("unauthenticated, wrong-token, and foreign-origin requests cannot access desktop APIs", async () => {
  assert.equal((await fetch(`${origin}/api/weibo/contacts`)).status, 401);
  assert.equal((await fetch(`${origin}/desktop-start?token=wrong`)).status, 401);
  assert.equal((await fetch(`${origin}/api/weibo/read`, { method: "POST", headers: { cookie, origin: "https://example.com" } })).status, 403);
  const foreignHostStatus = await new Promise(resolve => {
    http.get(`${origin}/api/weibo/contacts`, { headers: { cookie, host: "example.com" } }, response => {
      response.resume();
      resolve(response.statusCode);
    });
  });
  assert.equal(foreignHostStatus, 403);
});

test("bootstrap is private and missing Weibo credentials yield an error, never sample history", async () => {
  const response = await fetch(`${origin}/desktop-start?token=${token}`, { redirect: "manual" });
  assert.equal(response.status, 307);
  assert.match(response.headers.get("set-cookie"), /HttpOnly/);
  assert.match(response.headers.get("set-cookie"), /SameSite=strict/i);
  assert.equal(new URL(response.headers.get("location"), origin).href, `${origin}/`);
  for (const endpoint of ["contacts", "messages?id=101&isGroup=true"]) {
    const result = await fetch(`${origin}/api/weibo/${endpoint}`, { headers: { cookie } });
    assert.equal(result.status, 401);
    assert.equal((await result.json()).ok, false);
  }
});

test("occupied port fails instead of reusing a different service", async () => {
  const duplicate = spawn(path.join(directory, "node"), [path.join(directory, "launcher.cjs")], {
    cwd: directory, stdio: "ignore", env: { WEIBO_DESKTOP_TOKEN: "another-token",
      WEIBO_DESKTOP_PARENT_PID: String(process.pid), WEIBO_DESKTOP_PORT: String(port),
      WEIBO_SESSION_FILE: path.join(directory, "missing-session.json") },
  });
  const timeout = setTimeout(() => duplicate.kill(), 5000);
  try {
    const [code] = await once(duplicate, "exit");
    assert.equal(code, 1);
    assert.equal((await fetch(`${origin}/api/desktop/health`, { headers: { cookie } })).status, 200);
  } finally { clearTimeout(timeout); }
});

test("same-origin production read reaches validation, not a false internal-host CSRF rejection", async () => {
  const session = path.join(directory, "missing-session.json");
  writeFileSync(session, JSON.stringify({ cookie: "synthetic-not-a-real-weibo-session" }), { mode: 0o600 });
  try {
    const response = await fetch(`${origin}/api/weibo/read`, { method: "POST",
      headers: { cookie, Origin: origin, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).ok, false);
  } finally { rmSync(session); }
});

test("server exits when its owning process no longer exists", async () => {
  const orphan = spawn(path.join(directory, "node"), [path.join(directory, "launcher.cjs")], {
    cwd: directory, stdio: "ignore", env: { WEIBO_DESKTOP_TOKEN: "orphan-test-token",
      WEIBO_DESKTOP_PARENT_PID: "99999999", WEIBO_DESKTOP_PORT: "43185",
      WEIBO_SESSION_FILE: path.join(directory, "missing-session.json") },
  });
  const timeout = setTimeout(() => orphan.kill(), 5000);
  try {
    const [code] = await once(orphan, "exit");
    assert.equal(code, 0);
  } finally { clearTimeout(timeout); }
});

for (const [engine, browserType] of [["Chromium", chromium], ["WebKit", webkit]]) {
  test(`${engine}: production assets switch groups, auto-read, and receive a later poll`, async () => {
    const browser = await browserType.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const accountId = "desktop-synthetic-account";
      const reads = [];
      const message = (id, text) => ({ id, content: text, text, time: 1700000000, sender_id: "9001", sender_screen_name: "测试成员" });
      await page.route("**/api/weibo/contacts*", route => route.fulfill({ json: { source: "live", accountId,
        contacts: ["101", "202"].map(id => ({ user: { id, type: 2, name: `测试群${id}`, screen_name: `测试群${id}` },
          message: message(`${id}1`, `会话${id}最新内容`), unread_count: reads.includes(id) ? 0 : 2 })) } }));
      await page.route("**/api/weibo/messages*", route => {
        const id = new URL(route.request().url()).searchParams.get("id");
        return route.fulfill({ json: { source: "live", accountId, conversationKey: `group:${id}`, messages: [message(`${id}1`, `会话${id}最新内容`)], hasMore: false, nextCursor: null } });
      });
      await page.route("**/api/weibo/read", route => {
        const id = route.request().postDataJSON().id;
        reads.push(id);
        return route.fulfill({ json: { ok: true, accountId, conversationKey: `group:${id}` } });
      });
      await page.route("**/api/weibo/poll*", route => {
        const id = new URL(route.request().url()).searchParams.get("activeId");
        return route.fulfill({ json: { ok: true, accountId, conversationKey: `group:${id}`,
          newMessages: [{ ...message(`${id}2`, `会话${id}轮询新增`), time: 1700000010 }] } });
      });
      await page.goto(`${origin}/desktop-start?token=${token}`);
      try { await expect(page.getByTestId("message-1011")).toBeVisible(); }
      catch { throw new Error(JSON.stringify({ errors, body: await page.locator("body").innerText() })); }
      await expect.poll(() => reads.includes("101")).toBe(true);
      await page.getByTestId("conversation-group-202").click();
      await expect(page.getByTestId("message-2021")).toBeVisible();
      await expect(page.getByTestId("message-1011")).toHaveCount(0);
      await expect.poll(() => reads.includes("202")).toBe(true);
      await expect(page.getByTestId("message-2022")).toBeVisible({ timeout: 10000 });
      await expect(page.getByTestId("conversation-group-202").locator("span.bg-rose-500")).toHaveCount(0);
      await page.screenshot({ path: `artifacts/desktop-${engine.toLowerCase()}.png` });
    } finally { await browser.close(); }
  });
}

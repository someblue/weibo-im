import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import http from "node:http";
import os from "node:os";
import { chromium, webkit, expect } from "@playwright/test";

const port = 43184;
const origin = `http://127.0.0.1:${port}`;
let child;
let directory;
let manifest;
let output = "";

function launcherEnvironment(overrides = {}) {
  return {
    HOME: process.env.HOME,
    PATH: "/usr/bin:/bin",
    WEIBO_DESKTOP_PARENT_PID: String(process.pid),
    PORT: String(port),
    WEIBO_SESSION_FILE: path.join(directory, "missing-session.json"),
    ...overrides,
  };
}

// Sends a request with an explicit Host header; fetch() refuses to override Host, so use node:http directly.
function statusWithHost(host, pathname = "/api/desktop/health") {
  return new Promise((resolve, reject) => {
    http.get(`${origin}${pathname}`, { headers: { host } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject);
  });
}

before(async () => {
  mkdirSync("artifacts", { recursive: true });
  directory = mkdtempSync(path.join(os.tmpdir(), "weibo-desktop-relocated-"));
  cpSync(process.env.DESKTOP_RUNTIME_DIR || "src-tauri/runtime", directory, { recursive: true, verbatimSymlinks: true });
  manifest = JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8"));
  child = spawn(path.join(directory, "node"), [path.join(directory, "launcher.cjs")], {
    cwd: directory,
    env: launcherEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", bytes => { output += bytes; });
  child.stderr.on("data", bytes => { output += bytes; });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Server exited: ${output}`);
    try {
      const response = await fetch(`${origin}/api/desktop/health`);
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

test("relocated bundled Node serves exact build without system Node, pnpm, port 3000, tokens, or cookies", async () => {
  const response = await fetch(`${origin}/api/desktop/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { service: "weibo-im-desktop", buildId: manifest.buildId, revision: manifest.revision });
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  const html = await page.text();
  const asset = html.match(/src="([^"]+\.js[^\"]*)"/)[1];
  assert.equal((await fetch(new URL(asset, origin))).status, 200);
});

test("Host allow list admits loopback names and refuses everything else (ADR-0003 D2)", async () => {
  assert.equal(await statusWithHost(`127.0.0.1:${port}`), 200);
  assert.equal(await statusWithHost(`localhost:${port}`), 200);
  assert.equal(await statusWithHost("example.com"), 403);
  assert.equal(await statusWithHost(`127.0.0.1:${port + 1}`), 403);
  assert.equal(await statusWithHost("example.com", "/"), 403);
  assert.equal(await statusWithHost("example.com", "/api/weibo/contacts"), 403);
});

test("missing Weibo credentials yield a session error, never sample history", async () => {
  for (const endpoint of ["contacts", "messages?id=101&isGroup=true"]) {
    const result = await fetch(`${origin}/api/weibo/${endpoint}`);
    assert.equal(result.status, 401);
    const body = await result.json();
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "SESSION_MISSING");
  }
});

test("occupied port fails instead of reusing a different service", async () => {
  const duplicate = spawn(path.join(directory, "node"), [path.join(directory, "launcher.cjs")], {
    cwd: directory, stdio: "ignore", env: launcherEnvironment(),
  });
  const timeout = setTimeout(() => duplicate.kill(), 5000);
  try {
    const [code] = await once(duplicate, "exit");
    assert.equal(code, 1);
    assert.equal((await fetch(`${origin}/api/desktop/health`)).status, 200);
  } finally { clearTimeout(timeout); }
});

test("read reaches parameter validation regardless of Origin: no CSRF origin check remains", async () => {
  const session = path.join(directory, "missing-session.json");
  writeFileSync(session, JSON.stringify({ cookie: "synthetic-not-a-real-weibo-session" }), { mode: 0o600 });
  try {
    for (const requestOrigin of [origin, "https://example.com"]) {
      const response = await fetch(`${origin}/api/weibo/read`, { method: "POST",
        headers: { Origin: requestOrigin, "Content-Type": "application/json" }, body: "{}" });
      assert.equal(response.status, 400, `Origin ${requestOrigin}`);
      const body = await response.json();
      assert.equal(body.ok, false);
      assert.equal(body.error.code, "INVALID_PARAMS");
    }
  } finally { rmSync(session); }
});

test("server exits when its owning process no longer exists", async () => {
  const orphan = spawn(path.join(directory, "node"), [path.join(directory, "launcher.cjs")], {
    cwd: directory, stdio: "ignore",
    env: launcherEnvironment({ WEIBO_DESKTOP_PARENT_PID: "99999999", PORT: "43185" }),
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
      const upstream = { status: "ok", fetchedAt: 1700000000 };
      const reads = [];
      const message = (id, text) => ({ id, content: text, text, time: 1700000000, sender_id: "9001", sender_screen_name: "测试成员" });
      await page.route("**/api/weibo/contacts*", route => route.fulfill({ json: { ok: true, source: "live", accountId, upstream,
        contacts: ["101", "202"].map(id => ({ user: { id, type: 2, name: `测试群${id}`, screen_name: `测试群${id}` },
          message: message(`${id}1`, `会话${id}最新内容`), unread_count: reads.includes(id) ? 0 : 2 })) } }));
      await page.route("**/api/weibo/messages*", route => {
        const id = new URL(route.request().url()).searchParams.get("id");
        return route.fulfill({ json: { ok: true, source: "live", accountId, upstream, conversationKey: `group:${id}`,
          messages: [message(`${id}1`, `会话${id}最新内容`)], hasMore: false, nextCursor: null } });
      });
      await page.route("**/api/weibo/read", route => {
        const id = route.request().postDataJSON().id;
        reads.push(id);
        return route.fulfill({ json: { ok: true, accountId, conversationKey: `group:${id}` } });
      });
      await page.route("**/api/weibo/poll*", route => {
        const id = new URL(route.request().url()).searchParams.get("activeId");
        return route.fulfill({ json: { ok: true, accountId, upstream, conversationKey: `group:${id}`,
          newMessages: [{ ...message(`${id}2`, `会话${id}轮询新增`), time: 1700000010 }] } });
      });
      await page.goto(`${origin}/`);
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

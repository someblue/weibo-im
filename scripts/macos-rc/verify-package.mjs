import { createServer as refusalServer } from "node:http";
// Exercise only the signed runtime in a reviewed QA bundle. Never start the native application.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { checkedRuntime, quotes } from "./products.mjs";

const [input, revision, engine, ...extra] = process.argv.slice(2);
const { runtime, manifest, version } = checkedRuntime(input, revision);
assert.ok(!extra.length && (engine === undefined || ["chromium", "webkit"].includes(engine)));
const cli = join(runtime, "cli/weibo-im");
for (const file of [cli, join(runtime, "cli/cli.cjs"), join(runtime, "node")]) {
  assert.equal(lstatSync(file).mode & 0o777, 0o755);
}
assert.match(readFileSync(join(runtime, "cli/cli.cjs"), "utf8"), /local access disabled/);
const home = realpathSync(mkdtempSync(join(tmpdir(), "qa-synthetic-")));
const env = { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin" };
const profile = join(home, "Library/Application Support/com.someblue.weibo-im.rc2.local");
const session = join(profile, "weibo-session.json");
const user = "21", peer = "22";
const random = () => randomBytes(16).toString("hex");
const cookie = random();

const record = uid => writeFileSync(session, JSON.stringify({ cookie, uid }), { mode: 0o600 });
const calls = () => readFileSync(join(home, "requests"), "utf8").trim().split("\n").filter(Boolean);
const identity = uid => writeFileSync(join(home, "identity"), uid);
let child;
async function stopFixture() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit");
    child.kill("SIGKILL");
    await exit;
  }
}
try {
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  writeFileSync(join(home, "requests"), "");
  writeFileSync(join(profile, "runtime.json"), JSON.stringify({ port: 43183 }));
  const fixture = fileURLToPath(new URL("mock-upstream.cjs", import.meta.url));
  const address = "http://127.0.0.1:";
  for (const [args, extra] of [
    [[], {}], [[], { WEIBO_IM_SERVER: address + 43183 }], [[], { WEIBO_IM_DATA_DIR: profile }],
    [["--server", address + 43183], {}], [["--server", address + 43242], {}],
  ]) {
    for (const [entry, prepend] of [[cli, []], [join(runtime, "node"), ["--require", fixture, join(runtime, "cli/cli.cjs")]]]) {
      const run = spawnSync(entry, [...prepend, "whoami", ...args], {
        cwd: home, timeout: 15000, env: { ...env, ...extra },
      });
      if (run.error) throw run.error;
      assert.equal(run.status, 2);
    }
  }
  assert.deepEqual(calls(), []);
  const modes = ["bad-gate", "bad-target", "bad-session", "bad-identity", "home-conflict", "home-duplicate",
    "history-duplicate", "history-alias", "history-recipient", "history-id", "history-group",
    "ack-only-id", "ack-accepted", "ack-duplicate", "ack-sender", "ack-reversed", "ack-group", "ack-timeout"];
  if (revision === quotes && !engine) modes.push("quote-context", "quote-probe");
  for (const mode of [...(engine ? ["ack-only-id"] : modes), "positive"]) {
    try { await exercise(mode); } finally { await stopFixture(); }
  }

  async function exercise(mode) {
    const instance = random(), gate = random();
    const deadline = Date.now() + 300_000;
    writeFileSync(join(home, "requests"), "");
    const reservation = createServer().listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const { port } = reservation.address();
    assert.ok(port > 49151);
    reservation.close();
    await once(reservation, "close");
    const origin = address + port;
    record(user);
    identity(user);
    // Pass a private high-port listener on fd 0, as the native host does. execv preserves the PID.
    const bind = [
      "import os,socket,sys",
      "s=socket.socket()",
      "s.bind(('127.0.0.1',int(os.environ['PORT'])))",
      "s.listen()",
      "os.dup2(s.fileno(),0)",
      "os.execv(sys.argv[1],sys.argv[1:])",
    ].join("\n");
    child = spawn("/usr/bin/python3", ["-IB", "-c", bind, join(runtime, "node"), "--require", fixture, join(runtime, "launcher.cjs")], {
      cwd: home, stdio: "ignore", env: {
        ...env, PORT: String(port), QA_MOCK_CASE: mode, QA_FIXTURE_REVISION: revision, WEIBO_QA_DEADLINE: String(deadline), WEIBO_DESKTOP_PARENT_PID: String(process.pid), WEIBO_SESSION_FILE: session,
        WEIBO_IM_DATA_DIR: home, WEIBO_IM_DB: ":memory:", WEIBO_QA_OWNER: user, WEIBO_QA_PEER: peer,
        WEIBO_QA_GATE: gate, WEIBO_QA_INSTANCE: instance, WEIBO_QA_SEND_TEXT: mode.startsWith("quote-") ? "0" : "1",
      },
    });
    let health;
    for (let i = 0; i < 80 && child.exitCode === null; i++) {
      await delay(125);
      try {
        const response = await fetch(origin + "/api/desktop/health", { redirect: "error", signal: AbortSignal.timeout(2000) });
        assert.equal(response.status, 200);
        health = await response.json();
        break;
      } catch (error) { if (error.cause?.code !== "ECONNREFUSED") throw error; }
    }
    assert.ok(health, "Fixture did not start");
    assert.equal(health.instance === instance, true);
    assert.equal(health.serverPid, child.pid);
    assert.equal(health.buildId, manifest.buildId);
    assert.equal(health.revision, revision);
    assert.equal(health.version, version);
    assert.equal(health.service, "weibo-im-desktop");
    // Match the native HTTP/1.0 probe exactly. A chunked response would not parse in the host.
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.setTimeout(3000, () => socket.destroy(Error("health timeout")));
    let raw = "";
    socket.on("data", data => { raw += data; });
    socket.write("GET /api/desktop/health HTTP/1.0\r\nHost: 127.0.0.1:" + port + "\r\nConnection: close\r\n\r\n");
    await once(socket, "end");
    assert.ok(raw.startsWith("HTTP/1.1 200 ") && raw.length < 16384);
    assert.deepEqual(JSON.parse(raw.split("\r\n\r\n")[1]), health);
    const scope = { accountId: "uid:" + user, conversationKey: "dm:" + peer };
    const request = async (route, status, body, key = gate) => {
      const response = await fetch(origin + "/api/" + route, {
        method: body ? "POST" : "GET", headers: { "X-DM-QA": key, Origin: origin, "Content-Type": "application/json" },
        body: typeof body === "string" ? body : body ? JSON.stringify(body) : undefined, redirect: "error", signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, status, route + " expected " + status + ", got " + response.status);
      if (status === 200 || status === 502) return response.json();
    };
    if (mode === "positive") await delay(1300);
    assert.deepEqual(calls(), []);
    const latest = "weibo/messages?id=" + peer + "&isGroup=false&count=20";
    const text = { ...scope, text: "fixture-text" };

    if (mode.startsWith("quote-")) {
      const ids = rows => rows.map(row => String(row.id));
      const page = await request(latest, 200);
      assert.equal(page.conversationKey, scope.conversationKey);
      assert.equal(page.messages.length, 19);
      assert.equal(page.messages.at(-1).quote.id, "14");
      assert.ok(!ids(page.messages).some(id => ["9", "12", "14"].includes(id)));
      for (const messageId of mode === "quote-context" ? ["14"] : ["14", "9"]) {
        const query = new URLSearchParams({ ...scope, messageId });
        const lookup = "weibo/quote-record?" + query + "&resolveReply=false&upstream=";
        assert.deepEqual((await request(lookup + "false", 200)).messages, []);
        const hit = (await request(lookup + "true", 200)).messages.find(row => String(row.id) === messageId);
        assert.equal(hit.text, "offline-row-" + messageId + ".");
        const timeline = await request("weibo/timeline?" + query + "&direction=around", 200);
        const rows = timeline.page.messages;
        assert.equal(rows.filter(row => String(row.id) === messageId).length, 1);
        assert.ok(ids(rows).includes("12"));
        assert.equal(ids(rows).includes("9"), mode === "quote-context" || messageId === "9");
        if (messageId === "14") assert.equal(hit.quote.id, "9");
      }
      assert.deepEqual(calls(), ["verify", "latest", "lookup-14", ...(mode === "quote-probe" ? ["lookup-9"] : [])]);
      console.log(mode, "read-only DM history and exact probes passed");
      return;
    }

    if (mode !== "positive" && !engine) {
      if (mode === "bad-session") record(peer);
      if (mode === "bad-gate") await request(latest, 403, null, random());
      else if (mode === "bad-target") await request("weibo/messages?id=23&isGroup=false", 403);
      else if (mode.startsWith("history-")) await request(latest, 403);
      else if (mode.startsWith("ack-")) {
        const receipt = await request("weibo/send", 502, text);
        assert.equal(receipt.error.code, "UPSTREAM_UNCONFIRMED");
        assert.equal(receipt.attempted, true);
        if (!["ack-duplicate", "ack-timeout"].includes(mode)) assert.equal(receipt.messageId, "81");
      } else if (mode === "bad-identity") {
        await request("weibo/contacts", 200);
        identity(peer);
        await request("weibo/send", 403, text);
      } else await request("weibo/send", 403, text);
      const observed = calls();
      if (mode.startsWith("history-")) assert.deepEqual(observed, ["verify", "latest"]);
      else if (mode.startsWith("ack-")) assert.deepEqual(observed, ["verify", "send"]);
      else if (mode.startsWith("home-")) assert.deepEqual(observed, ["verify"]);
      else if (mode === "bad-identity") assert.deepEqual(observed, ["verify", "verify"]);
      else assert.deepEqual(observed, []);
      record(user);
      identity(user);
      if (mode === "bad-identity") await delay(12500);
      for (const route of ["weibo/contacts", latest, "weibo/poll?activeId=22&isGroup=false"]) await request(route, 403);
      await request("weibo/send", 403, text);
      assert.deepEqual(calls(), observed);
      console.log(mode, "locked until restart");
      return;
    }
    for (const route of ["weibo/profile", "weibo/group-members", "weibo/search", "weibo/group-notifications", "file",
      "video", "avatar", "backup", "agent/sessions"]) await request(route, 403);
    for (const route of ["weibo/read", "weibo/send-batch", "weibo/like", "backup", "file"]) await request(route, 403, text);
    const contacts = await request("weibo/contacts", 200);
    assert.deepEqual(contacts.contacts.map(row => row.user.id), [peer]);
    const page = await request(latest, 200);
    assert.equal(page.conversationKey, scope.conversationKey);
    assert.equal(page.messages.length, 20);
    assert.ok(page.nextCursor);
    const older = await request(latest + "&maxMid=" + page.nextCursor, 200);
    assert.equal(older.messages.length, 20);
    assert.equal(new Set([...older.messages, ...page.messages].map(row => row.id)).size, 40);
    const target = new URLSearchParams({ ...scope, messageId: "79" });
    const timeline = await request("weibo/timeline?" + target + "&direction=around", 200);
    assert.ok(timeline.page.messages.some(row => String(row.id) === "79"));
    const quote = await request("weibo/quote-record?" + target + "&upstream=false&resolveReply=false", 200);
    assert.ok(quote.messages.some(row => String(row.id) === "79"));
    const poll = await request("weibo/poll?activeId=22&isGroup=false&sinceTime=0", 200);
    assert.equal(poll.conversationKey, scope.conversationKey);
    if (mode === "positive") {
      const result = await request("weibo/send", 200, { ...text, replyTo: "79" });
      assert.equal(result.ok, true);
      assert.equal(result.conversationKey, scope.conversationKey);
      assert.equal(result.quoteRelationStored, true);
      assert.equal(calls().filter(label => label === "send").length, 1);
    }
    if (engine) {
      assert.ok(["chromium", "webkit"].includes(engine));
      const playwright = createRequire(join(process.cwd(), "package.json"))("@playwright/test");
      const browser = await playwright[engine].launch({ headless: true, env: {
        ...env, PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
      } });
      try {
        const page = await browser.newPage({ serviceWorkers: "block" });
        page.setDefaultTimeout(8000);
        const invalid = [];
        await page.route("**/*", route => {
          const url = new URL(route.request().url());
          if (url.origin !== origin) { invalid.push("external"); return route.abort(); }
          if (url.pathname.startsWith("/api/") && url.pathname !== "/api/desktop/health" &&
              !/^\/api\/weibo\/(contacts|messages|poll|timeline|quote-record|send)$/.test(url.pathname)) {
            invalid.push(url.pathname);
            return route.abort();
          }
          return route.continue();
        });
        await page.addInitScript(config => { window.__dmQA = config; }, { gate, send: true, instance, deadline });
        await page.goto(origin);
        await page.getByTestId("message-80").waitFor();
        await page.getByRole("button", { name: "刷新当前私聊" }).click();
        await page.getByTestId("message-search-toggle").click();
        await page.getByRole("textbox", { name: "搜索本会话消息" }).fill("fixture-row-78");
        await page.getByTestId("message-search-result").click();
        await page.getByTestId("message-78").waitFor();
        assert.equal(await page.locator('input[type=file]').count(), 0);
        await page.getByRole("textbox", { name: "消息内容" }).fill("fixture-text");
        const response = page.waitForResponse(r => r.url() === origin + "/api/weibo/send");
        await page.getByRole("button", { name: "发送", exact: true }).click();
        if (mode === "ack-only-id") {
          assert.equal((await response).status(), 502);
          await page.getByRole("alert").filter({ hasText: /未确认.*ID 81.*勿重发/ }).waitFor();
          assert.equal(await page.getByRole("textbox", { name: "消息内容" }).count(), 0);
          await page.reload();
          await page.getByRole("alert").filter({ hasText: "锁停" }).waitFor();
          assert.equal(calls().filter(label => label === "send").length, 1);
          assert.ok(!calls().includes("forbidden"));
          console.log(engine, "unconfirmed ID retained, reload remains locked");
          return;
        }
        assert.equal((await response).status(), 200);
        assert.equal(calls().filter(label => label === "send").length, 2);
        assert.deepEqual(invalid, []);
        // Let the successful send's immediate refresh finish before the deliberate handover.
        await page.waitForLoadState("networkidle");
        await delay(800);
        await page.getByRole("button", { name: "刷新当前私聊" }).waitFor();
        // Simulate replacement even though the native parent normally keeps this port reserved.
        await stopFixture();
        const seen = [];
        const replacement = refusalServer((req, res) => {
          seen.push(req.url === "/api/desktop/health" && !req.headers["x-dm-qa"] && req.method === "GET");
          res.writeHead(403).end();
        }).listen(port, "127.0.0.1");
        await once(replacement, "listening");
        try {
          await page.getByRole("alert").filter({ hasText: "锁停" }).waitFor({ timeout: 15000 });
          assert.equal(await page.getByRole("textbox", { name: "消息内容" }).count(), 0);
          await delay(500);
          assert.ok(seen.length && seen.every(Boolean), "replacement must see only an anonymous probe");
        } finally { replacement.closeAllConnections(); replacement.close(); }
        console.log(engine, "synthetic UI passed, no gate or business call to replacement");
      } finally { await browser.close(); }
    }
    assert.ok(calls().includes("older") && calls().includes("latest") && !calls().includes("forbidden"));
    console.log("Verified", manifest.buildId, Object.keys(manifest.files).length, "entries. Mocked calls:", calls().join(" "));
  }
} finally {
  await stopFixture();
  rmSync(home, { recursive: true, force: true });
}

import { parser } from "./macos-rc/overlay.mjs";
import { checkedHostMarkers } from "./macos-rc/lifecycle-result.mjs";
import { base, previous, quotes, reviewedProduct, checkedRuntime } from "./macos-rc/products.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const script = "scripts/prepare-macos-rc.mjs";
const product = process.env.RC_PRODUCT_SHA || base;
const template = name => fs.readFileSync(new URL("./macos-rc/" + name + ".in", import.meta.url), "utf8");
const random = () => randomBytes(16).toString("hex");

function sandbox(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "mac-rc-test-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("complete fixture markers cannot hide a host failure after teardown", () => {
  for (const [scenario, action, outcome] of [
    ["native-exit", "exit", "fixture mock exited, port still held"],
    ["quote-context", "back", "fixture quotes passed"],
  ]) {
    const markers = ["fixture hidden page ready", outcome, "fixture destroyed", "fixture exited"];
    const stderr = markers.join("\n") + "\n";
    const check = result => checkedHostMarkers({ stderr, status: 0, signal: null, ...result }, scenario, action);
    assert.deepEqual(check({}), markers);
    for (const status of [1, 67, null, undefined]) assert.throws(() => check({ status }), /host status/);
    assert.throws(() => check({ status: null, signal: "SIGABRT" }), /host signal/);
    assert.throws(() => check({ signal: "SIGTERM" }), /host signal/);
    assert.throws(() => check({ error: Error("timed out") }), /timed out/);
    assert.throws(() => check({ stderr: markers.slice(0, -1).join("\n") }));
  }
});

test("pins the same complete products, versions and trees as the manual", () => {
  const doc = fs.readFileSync("docs/testing/macos-rc.md", "utf8");
  const table = [...doc.matchAll(/^\| (0\.4\.[23]) \| `([0-9a-f]{40})` \| `([0-9a-f]{40})` \|$/gm)];
  assert.deepEqual(table.map(row => row[2]), [base, previous, quotes]);
  for (const [, version, sha, tree] of table) {
    assert.deepEqual(reviewedProduct(sha), { version, tree });
    assert.equal(execFileSync("git", ["rev-parse", sha + "^{tree}"], { encoding: "utf8" }).trim(), tree);
  }
});

test("rejects moving refs and unreviewed products without emitting a partial patch", () => {
  for (const ref of ["HEAD", quotes.slice(0, 7), previous.slice(0, -1) + "c", quotes.toUpperCase(),
    "11ff045d4ce6030fb41856c39812861bf6903001", // Intermediate #83 change, never a candidate.
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()]) {
    if ([base, previous, quotes].includes(ref)) continue;
    assert.throws(() => reviewedProduct(ref), /Unreviewed product/);
    const run = spawnSync(process.execPath, [script, ref]);
    assert.notEqual(run.status, 0);
    assert.equal(run.stdout.length, 0);
  }
});

test("rejects cross-candidate substitution before running the payload or hidden host", t => {
  const dir = sandbox(t);
  const runtime = "scripts/macos-rc/verify-package.mjs";
  const life = "scripts/macos-rc/lifecycle-fixture.mjs";
  const rejected = (args, message) => {
    const run = spawnSync(process.execPath, args, { encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.match(run.stderr, message);
    assert.equal(run.stdout, "");
  };
  const wrong = quotes.slice(0, -1) + "d";
  rejected([runtime, dir, wrong], /Unreviewed product/);
  rejected([life, dir, dir, wrong], /Unreviewed product/);
  rejected([life, dir, dir, base], /0\.4\.2/);
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ revision: previous }));
  rejected([runtime, dir, quotes], /strictly equal/);
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "0.4.2" }));
  rejected([life, dir, dir, quotes], /0\.4\.2/);
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "0.4.3" }));
  fs.mkdirSync(path.join(dir, "src-tauri/src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src-tauri/tauri.conf.json"), JSON.stringify({ identifier: "com.someblue.weibo-im.rc2.local" }));
  fs.writeFileSync(path.join(dir, "src-tauri/src/lib.rs"), template("lib.rs").replace("__PRODUCT_SHA__", previous));
  rejected([life, dir, dir, quotes, "--verify"], /strictly equal/);
});

test("binds both 0.4.3 runtimes to their own revision, inventory, build ID and version", t => {
  const dir = sandbox(t);
  const manifest = { revision: quotes, platform: "darwin-arm64", dirty: true, buildId: "offline", files: {} };
  const save = () => fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  const put = (name, data) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), data);
    manifest.files[name] = createHash("sha256").update(data).digest("hex");
  };
  for (const name of ["node", "launcher.cjs", "cli/weibo-im", "cli/cli.cjs", "server/.next/BUILD_ID"]) put(name, "offline");
  put("server/package.json", JSON.stringify({ version: "0.4.3" }));
  for (const revision of [previous, quotes]) {
    manifest.revision = revision;
    save();
    assert.equal(checkedRuntime(dir, revision).version, "0.4.3");
    assert.throws(() => checkedRuntime(dir, revision === quotes ? previous : quotes));
  }
  put("server/package.json", JSON.stringify({ version: "0.4.2" }));
  save();
  assert.throws(() => checkedRuntime(dir, quotes), /0\.4\.2/);
  put("server/package.json", JSON.stringify({ version: "0.4.3" }));
  manifest.buildId = "other";
  save();
  assert.throws(() => checkedRuntime(dir, quotes), /other/);
  manifest.buildId = "offline";
  save();
  fs.writeFileSync(path.join(dir, "extra"), "not inventoried");
  assert.throws(() => checkedRuntime(dir, quotes), /extra/);
  fs.unlinkSync(path.join(dir, "extra"));
  fs.unlinkSync(path.join(dir, "launcher.cjs"));
  assert.throws(() => checkedRuntime(dir, quotes));
  delete manifest.files["launcher.cjs"];
  save();
  assert.throws(() => checkedRuntime(dir, quotes), /Missing runtime entry/);
  put("launcher.cjs", "offline");
  save();
  fs.writeFileSync(path.join(dir, "node"), "changed");
  assert.throws(() => checkedRuntime(dir, quotes), /node/);
});

test("replays both directions without editing the checkout or starting a service", t => {
  const temp = sandbox(t);
  const env = { ...process.env, GIT_INDEX_FILE: path.join(temp, "index") };
  const git = (args, input) => execFileSync("git", args, { env, input, encoding: "utf8" });
  const show = file => git(["show", ":" + file]);
  const json = file => JSON.parse(show(file));
  git(["read-tree", product]);
  const before = git(["write-tree"]);
  const result = spawnSync(process.execPath, [script, product], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(["write-tree"]), before);
  git(["apply", "--cached", "--whitespace=error", "-"], result.stdout);
  assert.ok(result.stderr.includes("Isolated tree " + git(["write-tree"]).trim()));
  const config = json("src-tauri/tauri.conf.json");
  assert.equal(config.identifier, "com.someblue.weibo-im.rc2.local");
  assert.equal(config.productName, "Weibo IM RC2");
  assert.deepEqual(config.plugins.updater.endpoints, []);
  assert.equal(git(["ls-files", "src-tauri/capabilities"]).trim(), "src-tauri/capabilities/default.json");
  assert.deepEqual(json("src-tauri/capabilities/default.json").permissions, []);
  const host = show("src-tauri/src/lib.rs");
  assert.match(host, /127\.0\.0\.1:43242/);
  assert.match(host, new RegExp(product));
  assert.match(host, /owns_port\(pid\)/);
  assert.match(host, /incognito\(true\)/);
  assert.match(host, /reservation\.try_clone\(\)/);
  assert.match(host, /window\.destroy\(\)/);
  assert.doesNotMatch(host, /drop\(reservation\)/);
  assert.match(show("scripts/desktop-launcher.cjs"), /listen.call\(this, \{ fd: 0 \}\)/);
  assert.doesNotMatch(host, /43183|login_env|start_renewal|prune_stores|activate_existing_instance/);
  assert.equal(show("src/server/dm-scope.ts"), template("scope.ts"));
  assert.equal(show("src/server/qa-profile.ts"), template("profile.ts"));
  assert.equal(show("src/cli/main.ts"), template("cli.ts"));
  assert.doesNotMatch(show("src/cli/discovery.ts"), /43183|readRuntimePort\(/);
  assert.doesNotMatch(show("scripts/build-cli.mjs"), /exec node /);
  assert.doesNotMatch(show("src/instrumentation.ts"), /archive/);
  assert.doesNotMatch(show("src/components/im/MessageComposer.tsx"), /type="file"|await fetchPastedImage/);
  assert.equal(show("src/app/page.tsx").includes("retryPollGap"), product !== base);
  for (const file of git(["ls-files", "src/app/api"]).trim().split("\n")) {
    if (!file.endsWith("/route.ts") || file === "src/app/api/desktop/health/route.ts") continue;
    if (/^src\/app\/api\/weibo\/(contacts|messages|poll|quote-record|timeline|send)\//.test(file)) {
      assert.match(show(file), /await reject\(request,/);
    } else {
      assert.match(show(file), /status: 403/);
      assert.doesNotMatch(show(file), /import |fetch\(/);
    }
  }
  for (const file of ["src/server/im/read-through.ts", "src/server/store/ranges.ts", "src/server/weibo/protocol.ts",
    "src/client/im/controller.ts", "src/client/im/quote-navigation.ts", "src/client/im/useImController.ts", "src/components/im/MessagePane.tsx"]) {
    assert.equal(show(file), git(["show", product + ":" + file]));
  }
  const pack = show("scripts/package-macos.sh");
  execFileSync("bash", ["-n"], { input: pack });
  for (const mode of ["preview", "release", "release-adhoc"]) {
    assert.equal(spawnSync("bash", ["-s", "--", mode], { input: pack, cwd: temp }).status, 2);
  }
  git(["apply", "--cached", "--reverse", "-"], result.stdout);
  assert.equal(git(["write-tree"]), before);
});

function compiled(name, imports, exports) {
  const source = stripTypeScriptTypes(template(name).replace(/^import .*$/gm, "").replace(/^export /gm, ""));
  return new Function(...Object.keys(imports), '"use strict";\n' + source + "\nreturn { " + exports + " };")(...Object.values(imports));
}

test("private session metadata rejects symlinks, hardlinks, wrong modes and overrides", t => {
  const root = sandbox(t);
  const suffix = "Library/Application Support/com.someblue.weibo-im.rc2.local";
  const dir = path.join(root, suffix);
  const file = path.join(dir, "weibo-session.json");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = { WEIBO_SESSION_FILE: file };
  const { readPrivateSession } = compiled("profile.ts", { fs, path, process: { env, getuid: process.getuid } }, "readPrivateSession");
  const check = () => readPrivateSession(env.WEIBO_SESSION_FILE);
  fs.writeFileSync(file, "fixture", { mode: 0o600 });
  assert.equal(check(), "fixture");
  env.WEIBO_COOKIE = "override";
  assert.throws(check);
  delete env.WEIBO_COOKIE;
  fs.chmodSync(dir, 0o755);
  assert.throws(check);
  fs.chmodSync(dir, 0o700);
  fs.chmodSync(file, 0o644);
  assert.throws(check);
  fs.chmodSync(file, 0o600);
  const alias = path.join(root, "fixture");
  fs.linkSync(file, alias);
  assert.throws(check);
  fs.unlinkSync(file);
  fs.symlinkSync(alias, file);
  assert.throws(check);
  fs.unlinkSync(file);
  fs.renameSync(alias, file);
  fs.symlinkSync(root, alias);
  env.WEIBO_SESSION_FILE = path.join(alias, suffix, "weibo-session.json");
  assert.throws(check);
  env.WEIBO_SESSION_FILE = path.join(root, "weibo-session.json");
  assert.throws(check);
});

const readProduct = file => execFileSync("git", ["show", product + ":" + file], { encoding: "utf8" });
const ids = readProduct("src/server/weibo/normalize.ts").match(/export function referenceId[\s\S]*?\n}/)[0];
const helpers = stripTypeScriptTypes((parser(readProduct("src/server/weibo/service.ts")) + ids).replace(/^export /gm, ""));
const { strictJson, referenceId } = new Function(helpers + "\nreturn {strictJson, referenceId};")();
const read = "messages?id=22&isGroup=false";
const send = { text: "fixture", accountId: "uid:21", conversationKey: "dm:22" };
const row = { id: "81", sender_id: "21", recipient_id: "22" };

function fixture(probe) {
  const env = { PORT: "51000", WEIBO_QA_OWNER: "21", WEIBO_QA_PEER: "22", WEIBO_QA_GATE: random(),
    WEIBO_QA_DEADLINE: String(Date.now() + 300_000), WEIBO_IM_DB: ":memory:", WEIBO_QA_SEND_TEXT: "1" };
  const session = { ownUserId: "21", accountId: "uid:21", cookie: random() };
  const state = {};
  let checks = 0;
  const api = compiled("scope.ts", {
    process: { env }, getServerSession: () => ({ ...session }), globalThis: state, strictJson, referenceId,
    fetch: async url => {
      assert.equal(url, "https://weibo.com/");
      checks++;
      return new Response("window.$CONFIG = " + (probe ? await probe(checks) : '{"user":{"id":21,"idstr":"21"}}'));
    },
  }, "reject, assertMembers, assertTarget, assertUpstream, signedInUid, beginAttempt, confirmAttempt, finish");
  async function check(target, body, overrides = {}) {
    const host = "127.0.0.1:" + env.PORT;
    const origin = "http://" + host;
    const request = new Request(origin + "/api/weibo/" + target, {
      method: body ? "POST" : "GET", body: typeof body === "string" ? body : body && JSON.stringify(body),
      headers: { host, origin, "x-dm-qa": env.WEIBO_QA_GATE, "content-type": "application/json", ...overrides },
    });
    return (await api.reject(request, target.split("?")[0]))?.status;
  }
  async function locked() {
    const before = checks;
    assert.equal(state.dmQAStopped, true);
    assert.equal(await check(read), 403);
    assert.equal(await check("send", send), 403);
    assert.equal(checks, before);
    assert.throws(() => api.assertTarget(session.cookie, "22"));
  }
  return { ...api, env, state, session, check, locked, checks: () => checks };
}

test("strict product JSON rejects duplicate keys at any depth and preserves exact ID tokens", () => {
  assert.equal(strictJson('{"id":9007199254740993}').id, "9007199254740993");
  for (const text of ['{"uid":23,"uid":21}', '{"user":{"idstr":"23","idstr":"21"}}',
    '{"direct_messages":[{"sender_id":23,"sender_\\u0069d":21}]}', '{"id":81,"id":81}']) {
    assert.throws(() => strictJson(text));
  }
  const { signedInUid } = fixture();
  assert.equal(signedInUid('window.$CONFIG = window.$CONFIG || {};window.$CONFIG={"user":{"idstr":"21"}}'), "21");
  assert.equal(signedInUid('window.$CONFIG={"user":{"idstr":"21"}};window.$CONFIG={"user":{"idstr":"22"}}'), undefined);
});

test("authorization failure is terminal even when the cause disappears", async () => {
  for (const args of [
    ["send", send, { origin: "https://invalid.example" }], ["send", send, { "content-type": "multipart/form-data" }],
    ["send", { ...send, file: "x" }], ["send", { ...send, accountId: "uid:23" }],
    ["send", { ...send, conversationKey: "group:22" }], ["send", { ...send, conversationKey: "dm:23" }],
    ["send", '{"accountId":"uid:21","conversationKey":"dm:23","conversationKey":"dm:22","text":"x"}'],
    [read, undefined, { host: "localhost:51000" }], [read, undefined, { "x-dm-qa": random() }],
    ["contacts?account=21"], ["read"], [read + "&id=22"], ["messages?id=22&isGroup=true"],
    ["messages?id=23&isGroup=false"], ["poll?activeId=22&isGroup=true"], ["timeline?accountId=uid:21&conversationKey=dm:23"],
  ]) {
    const f = fixture();
    assert.equal(await f.check(...args), 403);
    await f.locked();
    assert.equal(f.checks(), 0);
  }
  for (const value of ["", "21", " 22", "00", "22,23"]) {
    const f = fixture();
    f.env.WEIBO_QA_PEER = value;
    assert.equal(await f.check("contacts"), 403);
    f.env.WEIBO_QA_PEER = "22";
    await f.locked();
  }
  for (const key of ["WEIBO_QA_SEND_TEXT", "WEIBO_QA_DEADLINE"]) {
    const f = fixture();
    delete f.env[key];
    assert.equal(await f.check("send", send), 403);
    await f.locked();
  }
});

test("a late successful homepage check cannot undo a failed concurrent check", async () => {
  let release;
  const late = new Promise(resolve => { release = resolve; });
  const f = fixture(n => n === 1 ? late : '{"user":{"idstr":"21","id":"23"}}');
  const pending = f.check(read);
  assert.equal(await f.check("contacts"), 403);
  release('{"user":{"idstr":"21"}}');
  assert.equal(await pending, 403);
  await f.locked();
  assert.equal(f.checks(), 2);
  const changed = fixture();
  assert.equal(await changed.check(read), undefined);
  const original = changed.session.cookie;
  changed.session.cookie = random();
  assert.equal(await changed.check(read), 403);
  changed.session.cookie = original;
  await changed.locked();
});

test("valid history and text retain their protocol, misdirected forms and stale grants lock", async () => {
  const baseUrl = "https://api.weibo.com/webim/2/direct_messages/";
  const history = baseUrl + "conversation.json?uid=22&is_include_group=0";
  const f = fixture();
  assert.equal(await f.check(read), undefined);
  assert.equal(await f.check("contacts"), undefined);
  assert.equal(f.checks(), 1);
  f.assertUpstream(history, f.session.cookie);
  f.assertUpstream(baseUrl + "new.json", f.session.cookie, new URLSearchParams("uid=22&text=test"));
  f.state.dmQA.until = 0;
  assert.equal(await f.check(read), undefined);
  assert.equal(f.checks(), 2);
  f.env.WEIBO_QA_DEADLINE = String(Date.now() - 1);
  assert.throws(() => f.assertTarget(f.session.cookie, "22"));
  await f.locked();
  for (const [url, body] of [[history + "&uid=23"], [history.replace("22", "23")], [history.replace("=0", "=1")],
    [baseUrl + "contacts.json"], [baseUrl + "set_unread_count.json"], [baseUrl + "new.json"],
    [baseUrl + "new.json", "uid=22&text=test&fids=1"], [baseUrl + "new.json", "uid=23&text=test"]]) {
    const g = fixture();
    await g.check(read);
    assert.throws(() => g.assertUpstream(url, g.session.cookie, body && new URLSearchParams(body)));
    await g.locked();
  }
});

test("all participant aliases, message IDs, conversation and group markers must agree", async () => {
  for (const change of [{ idstr: "82" }, { mid: "82" }, { from_uid: "23" }, { gid: 0 }, { isGroup: true },
    { sender: { id: 21, idstr: "23" } }, { recipient: { id: 23 } }, { recipient_idstr: "23" },
    { recipient_id: "23" }, { group_id: "23" }, { group_chat_xinfo: {} }, { conversationKey: "group:22" },
    { source_msg: { id: "80", sender_id: "23", recipient_id: "22" } }, { sender_id: [21] }]) {
    const f = fixture();
    assert.throws(() => f.assertMembers({ ...row, ...change }));
    await f.locked();
  }
  fixture().assertMembers({ ...row, sender: { id: 21, idstr: "21" }, recipient: { id: 22 } });
  fixture().assertMembers({ ...row, sender_id: "22", recipient_id: "21" });
});

test("only an unambiguous outbound receipt confirms, an uncertain attempt cannot be retried", async () => {
  for (const receipt of [{ id: "81" }, { id: "81", recipient_id: "22", result: true },
    { ...row, sender_id: "23" }, { ...row, sender_id: "22", recipient_id: "21" }, { ...row, gid: 23 },
    { ...row, idstr: "82" }, { ...row, recipient: { id: 23 } }, { ...row, source_msg_id: "80" }]) {
    const f = fixture();
    assert.equal(await f.check("send", send), undefined);
    f.beginAttempt();
    assert.throws(() => f.confirmAttempt(receipt, false));
    const result = f.finish(new Response(), true);
    assert.equal(result.status, 502);
    const body = await result.json();
    assert.equal(body.attempted, true);
    assert.equal(body.messageId, "81");
    assert.equal(body.error.code, "UPSTREAM_UNCONFIRMED");
    await f.locked();
    assert.throws(() => f.beginAttempt());
  }
  const f = fixture();
  assert.equal(await f.check("send", send), undefined);
  f.beginAttempt();
  f.confirmAttempt(row, false);
  assert.equal(f.finish(new Response(), true).status, 200);
  assert.equal(await f.check(read), undefined);
});

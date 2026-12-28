import { rejectCross, rejectRebound } from "./rejection.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const revision = process.argv[2];
assert.match(revision, /^[a-f0-9]{40}$/);
const buildId = fs.readFileSync(".next/BUILD_ID", "utf8").trim();
const { version } = JSON.parse(fs.readFileSync("package.json"));
const root = fs.mkdtempSync(resolve("pair-"));
const host = "127.0.0.1";
const slots = [];
const reservations = [];
const copy = (from, to) => fs.cpSync(from, to, {
  recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE,
});
const live = child => child?.pid && child.exitCode === null && child.signalCode === null;

function prepare(name) {
  const dir = join(root, name);
  const cwd = join(dir, "data");
  const server = join(dir, "server");
  const cli = join(dir, "cli/weibo-im");
  for (const part of ["data", "home", "tmp", "cache", "downloads"]) fs.mkdirSync(join(dir, part), { recursive: true });
  copy(".next/standalone", server);
  copy(".next/static", join(server, ".next/static"));
  copy("public", join(server, "public"));
  copy("dist/cli", join(dir, "cli"));
  copy("scripts/desktop-launcher.cjs", join(dir, "launcher.cjs"));
  copy(join(import.meta.dirname, "loopback.cjs"), join(cwd, "loopback.cjs"));
  fs.symlinkSync(process.execPath, join(dir, "node"));

  const env = {
    HOME: join(dir, "home"), PATH: "/usr/bin:/bin", TMPDIR: join(dir, "tmp"),
    NODE_OPTIONS: "--require=./loopback.cjs", NODE_COMPILE_CACHE: join(dir, "cache"),
    WEIBO_DESKTOP_PARENT_PID: String(process.pid), WEIBO_IM_DATA_DIR: cwd,
    WEIBO_SESSION_FILE: join(cwd, "missing.json"), WEIBO_IM_DOWNLOAD_DIR: join(dir, "downloads"),
    WEIBO_IM_AGENTS_TEMPLATE: join(server, "resources/agent-workspace/AGENTS.md"),
    NEXT_TELEMETRY_DISABLED: "1",
  };
  const slot = { name, dir, cwd, cli, env, token: randomUUID(), log: join(dir, "desktop.log") };
  slots.push(slot);
  return slot;
}

async function reserve() {
  const socket = createServer();
  reservations.push(socket);
  socket.listen(0, host);
  await once(socket, "listening");
  const { port } = socket.address();
  if ([3000, 43183, 43184].includes(port)) {
    socket.close();
    return reserve();
  }
  return { socket, port };
}

function ownsPort(s) {
  if (!live(s.child)) return false;
  const result = spawnSync("/usr/sbin/lsof",
    ["-nP", "-a", "-p", String(s.child.pid), "-iTCP:" + s.port, "-sTCP:LISTEN", "-Fn"],
    { encoding: "utf8", timeout: 3000 });
  if (result.error) throw result.error;
  return result.status === 0 && result.stdout.split("\n").includes("n" + host + ":" + s.port);
}

function start(s, { socket, port }) {
  s.port = port;
  s.env.PORT = String(port);
  s.env.WEIBO_QA_INSTANCE = randomUUID();
  fs.writeFileSync(join(s.dir, "manifest.json"), JSON.stringify({ revision, buildId, qaSlot: s.token, qaPort: port }));
  s.url = "http://" + host + ":" + port;
  s.lock = join(s.cwd, "qa.lock");
  const claim = () => fs.writeFileSync(s.lock, s.token, { flag: "wx" });
  claim();
  assert.throws(claim, { code: "EEXIST" });
  const fd = fs.openSync(s.log, "wx");
  try {
    socket.close();
    s.child = spawn(process.execPath, [join(s.dir, "launcher.cjs")], {
      cwd: s.cwd, env: s.env, stdio: ["ignore", fd, fd],
    });
    s.closed = once(s.child, "close");
    s.closed.catch(() => {});
  } finally {
    fs.closeSync(fd);
  }
}

async function read(s, path, status = 200) {
  assert.ok(ownsPort(s), s.name + " lost listener ownership");
  const res = await fetch(s.url + path, { redirect: "error", signal: AbortSignal.timeout(10000) });
  assert.equal(res.status, status, s.name + " " + path);
  return res;
}

async function verify(s) {
  s.stage = "QA_HEALTH";
  for (let n = 0; n < 100 && live(s.child) && !ownsPort(s); n++) await delay(100);
  const health = await (await read(s, "/api/desktop/health")).json();
  assert.equal(health.service, "weibo-im-desktop");
  assert.equal(health.instance, s.env.WEIBO_QA_INSTANCE);
  assert.equal(health.serverPid, s.child.pid);
  assert.equal(health.version, version);
  assert.equal(health.revision, revision);
  assert.equal(health.buildId, buildId);
  const html = await (await read(s, "/")).text();
  const asset = html.match(/src="(\/_next\/static\/[^"]+\.js[^"]*)"/)?.[1];
  assert.ok(asset);
  assert.ok((await (await read(s, asset)).arrayBuffer()).byteLength);
  s.stage = "QA_CONTACTS";
  const contacts = await (await read(s, "/api/weibo/contacts", 401)).json();
  assert.equal(contacts.error.code, "SESSION_MISSING");
  s.stage = "QA_CLI";
  const handoff = await (await read(s, "/api/agent/cli")).json();
  assert.equal(handoff.server, s.url);
  assert.equal(handoff.command, s.cli);
  fs.writeFileSync(join(s.cwd, "runtime.json"), JSON.stringify({
    port: s.port, serverPid: s.child.pid, parentPid: process.pid, qaSlot: s.token, instance: health.instance, buildId, revision,
  }));
  for (const args of [[], ["--server", handoff.server]]) {
    assert.ok(ownsPort(s));
    const result = spawnSync(s.cli, ["whoami", "--json", ...args], {
      cwd: s.cwd, env: s.env, encoding: "utf8", timeout: 15000,
    });
    assert.equal(result.status, 4, s.name + " whoami exit");
    const report = JSON.parse(result.stdout);
    assert.equal(report.server, s.url);
    assert.equal(report.buildId, buildId);
    assert.equal(report.revision, revision);
    assert.equal(report.accountId, null);
    assert.equal(report.sessionValid, false);
    assert.equal(report.upstream.error.code, "SESSION_MISSING");
  }
  assert.ok(!fs.existsSync(s.env.WEIBO_SESSION_FILE));
  assert.ok(fs.readFileSync(s.log, "utf8").includes(s.url));
  assert.equal(fs.readFileSync(s.lock, "utf8"), s.token);
}

function probe(s, mode) {
  return Number(execFileSync(process.execPath, [join(root, "probe.cjs"), mode, s.token], {
    cwd: s.cwd, env: s.env, encoding: "utf8", timeout: 10000,
  }));
}

async function stop(s) {
  if (live(s.child)) {
    s.child.kill();
    const timer = setTimeout(() => { if (live(s.child)) s.child.kill("SIGKILL"); }, 5000);
    try { await s.closed; } finally { clearTimeout(timer); }
  }
  if (s.lock) fs.rmSync(s.lock, { force: true });
}

let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  interrupted = true;
  for (const s of slots) if (live(s.child)) s.child.kill();
});

let evidence, stage = "QA_PREPARE";
try {
  execFileSync(process.execPath, ["scripts/build-cli.mjs"], { stdio: ["ignore", "ignore", "inherit"] });
  execFileSync("node_modules/.bin/esbuild", [join(import.meta.dirname, "store-probe.ts"),
    "--bundle", "--platform=node", "--alias:@=" + resolve("src"), "--outfile=" + join(root, "probe.cjs")]);
  const a = prepare("A"), b = prepare("B");
  stage = "QA_START";
  const first = await reserve(), second = await reserve();
  assert.notEqual(first.port, second.port);
  assert.ok(!interrupted);
  start(a, first);
  start(b, second);
  const checks = await Promise.allSettled(slots.map(verify));
  for (const [i, result] of checks.entries()) {
    if (result.status === "rejected") {
      stage = slots[i].stage;
      throw result.reason;
    }
  }
  assert.ok(slots.every(ownsPort));
  stage = "QA_STORE";
  const schema = probe(a, "write");
  assert.ok(schema > 0);
  assert.equal(probe(b, "write"), schema);
  for (const s of slots) {
    assert.equal(probe(s, "read"), schema);
    assert.ok(fs.readdirSync(s.env.NODE_COMPILE_CACHE, { recursive: true }).length > 1);
  }
  stage = "QA_ISOLATION";
  rejectCross(a, b);
  await stop(a);
  await rejectRebound(a);
  fs.rmSync(a.dir, { recursive: true });
  stage = "QA_SURVIVOR";
  await verify(b);
  assert.equal(probe(b, "read"), schema);
  await stop(b);
  assert.ok(!interrupted && slots.every(s => !live(s.child)));
  evidence = {
    run: process.argv[3] || randomUUID(), revision, buildId, version, node: process.version, platform: process.platform + "-" + process.arch,
    ports: slots.map(s => s.port), schema, whoami: "exit 4 SESSION_MISSING",
    concurrentOwners: 2, crossTargetRefused: true, reboundRefused: true, isolatedStoreProbe: true, survivorRechecked: true,
  };
} catch (error) {
  // The parent accepts only fixed stage names. Never serialize the exception.
  console.log(stage);
  throw error;
} finally {
  for (const socket of reservations) if (socket.listening) socket.close();
  await Promise.all(slots.map(stop));
  fs.rmSync(root, { recursive: true, force: true });
}
assert.ok(!fs.existsSync(root));
console.log(JSON.stringify({ ...evidence, cleanedPair: true }));

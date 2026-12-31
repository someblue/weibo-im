import { createHash } from "node:crypto";
import { rejectCross, rejectRebound } from "./rejection.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import * as fs from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function launch(s) {
  const child = spawn(s.binary, [], { cwd: s.home, env: s.env, stdio: ["pipe", "ignore", "pipe"] });
  child.stderr.setEncoding("utf8");
  child.messages = "";
  child.stderr.on("data", chunk => child.messages += chunk);
  child.closed = once(child, "close");
  child.closed.catch(() => {});
  child.stdin.on("error", () => {});
  s.child = child;
  return child;
}

async function close(child, requestExit = true) {
  if (!child) return;
  if (requestExit) child.stdin.end();
  const timeout = setTimeout(() => child.kill("SIGKILL"), 8000);
  try {
    return (await child.closed)[0];
  } finally {
    clearTimeout(timeout);
  }
}

function json(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function checkOwner(s) {
  const rt = json(join(s.data, "runtime.json"));
  assert.equal(rt.qaSlot, s.identifier);
  assert.match(rt.instance, /^[a-f0-9-]{36}$/);
  assert.equal(rt.port, s.port);
  assert.equal(rt.parentPid, s.child.pid);
  assert.equal(rt.buildId, s.manifest.buildId);
  assert.equal(rt.revision, s.manifest.revision);
  assert.equal(Number(execFileSync("/bin/ps", ["-o", "ppid=", "-p", String(rt.serverPid)])), s.child.pid);
  const sockets = execFileSync("/usr/sbin/lsof",
    ["-nP", "-a", "-p", String(rt.serverPid), "-iTCP:" + s.port, "-sTCP:LISTEN", "-Fn"], { encoding: "utf8" });
  assert.ok(sockets.split("\n").includes("n127.0.0.1:" + s.port));
  return rt;
}

function check(s) {
  checkOwner(s);
  const whoami = spawnSync(join(s.payload, "cli/weibo-im"), ["whoami", "--json"], {
    cwd: s.home, env: s.env, encoding: "utf8", timeout: 10000,
  });
  assert.equal(whoami.status, 2);
  assert.equal(whoami.stdout, "");
  assert.equal(JSON.parse(whoami.stderr.trim().split("\n").at(-1)).error.code, "NO_ACCOUNTS");
  assert.equal(fs.existsSync(join(s.data, "weibo-session.json")), false);
  assert.ok(fs.existsSync(join(s.data, "startup.lock")));
  assert.ok(fs.existsSync(join(s.data, "downloads")));
  assert.ok(fs.existsSync(join(s.data, "cache")));
  const log = fs.readFileSync(join(s.data, "desktop.log"), "utf8");
  const previous = fs.readFileSync(join(s.data, "desktop.previous.log"), "utf8");
  assert.equal(fs.readdirSync(join(s.data, "legacy-logs")).length, 2);
  for (const text of [previous, log]) {
    assert.ok(Buffer.byteLength(text) <= 2097152 && text.endsWith("\n"));
    assert.doesNotMatch(text, /qa-private|Cookie|Authorization/);
    assert.ok(text.includes("quote_save_failed"));
    for (const line of text.trimEnd().split("\n")) assert.equal(JSON.parse(line).format, 1);
  }
  assert.ok((previous + log).includes("environment_fallback"));
  assert.ok(log.includes("service_ready"));
  const digest = fs.readFileSync(join(s.data, "qa-log-check"), "utf8");
  const lines = log.trimEnd().split("\n");
  // Startup can append after the snapshot. Verify the exact 200-line suffix at that instant.
  assert.ok(lines.some((_, i) => i >= 199 && i >= lines.length - 32 &&
    createHash("sha256").update(lines.slice(i - 199, i + 1).join("\n") + "\n").digest("hex") === digest));
}

async function rejectLocked(s) {
  // fs2 on macOS uses flock. Leave the TCP port free so only the
  // product startup lock can explain an AddrInUse rejection.
  const locker = spawn("/usr/bin/perl", ["-e", `
    open(my $file, ">>", $ARGV[0]) or die;
    flock($file, 6) or die;
    $| = 1; print "locked"; <STDIN>;
  `, join(s.data, "startup.lock")], { env: s.env, timeout: 15000 });
  const closed = once(locker, "close");
  try {
    const ready = await Promise.race([once(locker.stdout, "data"), closed]);
    assert.equal(String(ready[0]), "locked");
    const busy = launch(s);
    assert.ok([0, 1].includes(await close(busy, false)));
    assert.match(busy.messages, /QA startup failure busy=true: another desktop instance is starting/);
    assert.equal(locker.exitCode, null);
    assert.ok(!fs.existsSync(join(s.data, "runtime.json")));
    assert.ok(!fs.existsSync(join(s.data, "desktop.log")));
  } finally {
    locker.stdin.end();
    await closed;
  }
}

async function waitReady(s) {
  const child = launch(s);
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    if (child.messages.includes("QA hidden page ready") && child.messages.includes("QA ephemeral storage") && fs.existsSync(join(s.data, "qa-log-check"))) return;
    await delay(200);
  }
  console.error("QA readiness", { page: child.messages.includes("QA hidden page ready"),
    ephemeral: child.messages.includes("QA ephemeral storage"), ipc: fs.existsSync(join(s.data, "qa-log-check")) });
  throw Error("Hidden page not ready");
}

// Keep the stdin pipe private to this parent. Never activate from redirected input.
export async function foregroundCheck(terminal, closed, show) {
  if (!terminal.isTTY) return false;
  const input = createInterface({ input: terminal, terminal: false });
  const stop = Promise.race([once(input, "close"), closed]);
  let timeout;
  try {
    const [line] = await Promise.race([once(input, "line"), stop]);
    if (line !== "show") return false;
    show();
    console.error("Press Enter to stop. Window closes after 120 seconds.");
    await Promise.race([once(input, "line"), stop,
      new Promise(resolve => { timeout = setTimeout(resolve, 120000); })]);
    return true;
  } finally {
    clearTimeout(timeout);
    input.close();
  }
}

export async function verify(slots, revision, hold = false) {
  const evidence = [];
  try {
    for (const s of slots) {
      console.error("Checking blocked launch on reserved QA port", s.port);
      s.home = fs.mkdtempSync(resolve("profile-"));
      s.env = { HOME: s.home, CFFIXED_USER_HOME: s.home, TMPDIR: s.home, PATH: "/usr/bin:/bin" };
      s.data = join(s.home, "Library/Application Support", s.identifier);
      s.payload = join(s.bundle, "Contents/Resources/runtime");
      s.manifest = json(join(s.payload, "manifest.json"));
      assert.equal(s.manifest.revision, revision);
      assert.ok(s.manifest.dirty);
      const busy = launch(s);
      // macOS Tauri may return zero even after AppHandle.exit(1).
      // Require a spontaneous exit and the specific busy diagnostic, with no output profile.
      const busyExit = await close(busy, false);
      assert.ok([0, 1].includes(busyExit));
      assert.doesNotMatch(busy.messages, /QA hidden page ready/);
      assert.match(busy.messages, /QA startup failure busy=true/);
      assert.ok(!fs.existsSync(join(s.data, "runtime.json")));
      assert.ok(!fs.existsSync(join(s.data, "desktop.log")));
      await new Promise(resolve => s.socket.close(resolve));
      await rejectLocked(s);
      console.error("Starting background-only host", s.port);
      // A relocated profile is supported. Its individual log entries must stay regular files.
      const moved = join(s.home, "relocated", s.identifier);
      fs.mkdirSync(join(s.home, "relocated"));
      fs.renameSync(s.data, moved);
      fs.symlinkSync(moved, s.data, "dir");
      for (const name of ["desktop.log", "desktop.previous.log"]) fs.writeFileSync(join(s.data, name), "qa-private");
      await waitReady(s);
      check(s);
      assert.ok(fs.lstatSync(s.data).isSymbolicLink());
      evidence.push({ port: s.port, buildId: s.manifest.buildId, busyRejected: true, startupLockRejected: true, busyExit,
        relocatedProfile: true, logIPC: true, rotated: true, legacyIsolated: true, hiddenPageFinished: true, ephemeralWebKit: true, ownerVerified: true, cliExit: 4, profile: "isolated" });
    }
    for (const s of slots) checkOwner(s);
    if (slots.length > 1) {
      const [a, b] = slots;
      assert.notEqual(a.data, b.data);
      assert.notEqual(a.identifier, b.identifier);
      rejectCross(a, b);
      for (const result of evidence) result.crossTargetRefused = true;
    }
    if (slots[0].foreground) {
      const s = slots[0];
      console.error(revision, s.name, s.data, s.port, "After foreground handoff type show, otherwise Enter to stop.");
      evidence[0].windowShown = await foregroundCheck(process.stdin, s.child.closed, () => {
        checkOwner(s);
        s.child.stdin.write("show\n");
      });
      if (evidence[0].windowShown) assert.match(s.child.messages, /QA window shown/);
    }
    if (hold) {
      console.error("Hidden QA ready", revision, slots.map(s => s.port), "Press Enter to stop.");
      const input = createInterface({ input: process.stdin, terminal: false });
      try {
        await Promise.race([once(input, "line"), once(input, "close"), ...slots.map(s => s.child.closed)]);
      } finally {
        input.close();
      }
      for (const s of slots) check(s);
    }
    for (const [i, s] of slots.entries()) {
      assert.equal(await close(s.child), 0, "expected graceful Tauri exit");
      await rejectRebound(s);
      evidence[i].reboundRefused = true;
      fs.rmSync(s.home, { recursive: true });
      assert.ok(!fs.existsSync(s.home));
      if (slots[i + 1]) {
        check(slots[i + 1]);
        evidence[i + 1].survivorRechecked = true;
      }
    }
  } finally {
    await Promise.all(slots.map(s => close(s.child)));
  }
  console.log(JSON.stringify({ revision, native: evidence, portsReleased: true, profilesRemoved: true }));
}

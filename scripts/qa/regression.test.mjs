import { tmpdir } from "node:os";
import { load, pin, record, report, review } from "./evidence.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, rmSync, mkdtempSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { read, parse, inventory, nativeHandlers, select, root, platforms } from "./catalog.mjs";

const text = read("docs/testing/regression.md");
const sources = inventory();
const catalog = parse(text, sources);
const run = (...args) => spawnSync(process.execPath, ["scripts/qa/run.mjs", ...args], { cwd: root, encoding: "utf8" });

test("native inventory includes gated commands and keeps following handlers", () => {
  const sample = 'generate_handler![before, #[cfg(any(windows, target_os = "macos"))] sound::play, after,]';
  assert.deepEqual(nativeHandlers(sample), ["before", "play", "after"]);
  assert.throws(() => nativeHandlers("generate_handler![#[unexpected] play, after]"), /无法识别/);
  assert.throws(() => nativeHandlers("generate_handler![incomplete"), /未找到/);
  assert.equal(catalog.owners.get("native:record_notification_diagnostic"), "notify.system");
  for (const key of ["host:message_sound", "native:message_sound_page", "native:message_sound"]) {
    assert.equal(catalog.owners.get(key), "notify.sound");
    for (const platform of platforms) {
      if (platform.startsWith("mac")) {
        assert.ok(select(catalog, "dev", key, platform).some(row => row.id === "notify.sound"));
      } else {
        assert.throws(() => select(catalog, "dev", key, platform), /平台不适用/);
      }
    }
  }
});

test("discover unmapped, stale and redundant coverage and invalid edges", () => {
  assert.throws(() => parse(text, new Map(sources).set("api:new", "")), /未覆盖 api:new/);
  assert.throws(() => parse(text.replace("cli:watch", "cli:gone"), sources), /失效入口 cli:gone/);
  assert.throws(() => parse(text.replace("cli:send", "cli:watch"), sources), /重复归属/);
  assert.throws(() => parse(text.replace("compose.edit", "compose.send"), sources), /重复检查点/);
  assert.throws(() => parse(text.replace("- 关联 cli", "- 关联 unknown"), sources), /关联错误/);
  const line = text.split("\n").find(x => x.startsWith("| compose.edit "));
  assert.throws(() => parse(text.replace(line, line + "\n" + line.replace("compose.edit", "compose.extra")), sources), /动作与预期重复/);
});

test("one anchor, bidirectional integration, and full non-overlapping platform matrix", () => {
  const dev = select(catalog, "dev", "cli:send", "mac-arm64");
  assert.deepEqual(dev.map(r => r.id), ["cli.write"]);
  const related = select(catalog, "integration", "cli.write", "mac-arm64");
  assert.ok(related.some(r => r.id === "pair.live"));
  assert.ok(related.some(r => r.id === "agent.ask"));
  const all = select(catalog, "release");
  assert.equal(new Set(all.map(r => r.key)).size, all.length);
  assert.deepEqual([...new Set(all.map(r => r.platform))].sort(), [...platforms].sort());
  assert.ok(!all.some(r => r.id === "install.tray" && r.platform.startsWith("mac")));
  assert.throws(() => select(catalog, "release", "compose"));
  assert.throws(() => select(catalog, "dev", "unknown", "mac-arm64"));
});

test("history, read and quote checks keep their primary owners and links on every platform", () => {
  assert.equal(catalog.owners.get("test:controller"), "inbox.list");
  assert.equal(catalog.owners.get("test:e2e/quote-jump"), "quote.jump");
  assert.equal(catalog.owners.get("test:e2e/history-pagination"), "inbox.history");
  for (const platform of platforms) {
    const dev = anchor => select(catalog, "dev", anchor, platform).map(row => row.id);
    assert.deepEqual(dev("test:controller"), ["inbox.list", "quote.jump"]);
    assert.deepEqual(dev("test:e2e/quote-jump"), ["inbox.history", "quote.jump"]);
    assert.deepEqual(dev("test:e2e/history-pagination"), ["inbox.read", "inbox.history"]);
    assert.deepEqual(dev("ui:MessagePane"), ["inbox.read"]);
    const related = select(catalog, "integration", "inbox.history", platform);
    for (const id of ["inbox.read", "inbox.history", "inbox.search", "quote.jump", "login.switch", "notify.system"]) {
      assert.ok(related.some(row => row.key === platform + "." + id), platform + "." + id);
    }
  }
});

test("a targeted integration cannot substitute neighbours from another OS", () => {
  for (const [target, os] of [["install.tray", "mac-arm64"], ["host:windows_desktop", "mac-x64"],
    ["agent.mac", "win-x64"], ["adapter:deepseek-harness", "win-arm64"], ["pair", "win-arm64"]]) {
    assert.throws(() => select(catalog, "integration", target, os), /平台不适用/);
  }
  for (const target of ["test:desktop-runtime", "host:lib"]) {
    assert.ok(select(catalog, "dev", target, "win-arm64").some(c => c.id === "install.fresh"));
  }
  assert.deepEqual(select(catalog, "dev", "test:e2e/mixed-paste", "mac-arm64").map(c => c.id),
    ["compose.paste", "compose.undo"]);
  assert.throws(() => parse(text.replace("+host:lib", "+host:gone"), sources), /无效交叉入口/);
});

// Synthetic evidence exercises the validator only. No business result leaves this test.
const key = "mac-arm64.compose.send";
const manifest = (meta, platform) => ({
  dirty: false, platform, revision: meta.revision, buildId: "test-build",
});
function details(meta, row) {
  return {
    取证: row.kind, 系统: row.platform.startsWith("mac-") ? "macOS 26.0.1" : "Windows 11",
    架构: row.platform.split("-")[1], 版本: meta.version, 提交: meta.revision, 构建: "test-build",
    动作: "test-only", 实见: "test-only", 对端或系统: "test-only", 证据编号: row.key, 恢复: "test-only",
  };
}
function start(t) {
  const init = run("dev", "compose.send", "mac-arm64");
  assert.equal(init.status, 0, init.stderr);
  const dir = init.stdout.trim();
  t.after(() => rmSync(dir, { recursive: true }));
  return dir;
}
const put = (file, value) => writeFileSync(file, JSON.stringify(value));

test("cross-run imports, extra files, placeholder or mismatched manual proof cannot pass", t => {
  const dir = start(t), other = start(t);
  const meta = load(join(dir, "run.json"));
  const bundle = join(dir, "manifest.json");
  const valid = manifest(meta, "darwin-arm64");
  for (const change of [{ dirty: true }, { revision: "0".repeat(40) }, { platform: "win32-x64" }]) {
    put(bundle, { ...valid, ...change });
    assert.equal(run("bind", dir, bundle).status, 64);
  }
  put(bundle, valid);
  for (const folder of [dir, other]) assert.equal(run("bind", folder, bundle).status, 0);
  const write = change => {
    const input = { ...details(meta, { key, kind: "ab", platform: meta.platform }), ...change };
    writeFileSync(join(dir, key + ".txt"), "轮次=" + meta.id + "\n检查点=" + key + "\n" + Object.entries(input).map(([k, v]) => k + "=" + v).join("\n"));
    return run("record", dir, key, "pass");
  };
  for (const change of [{ 系统: "Windows 11" }, { 架构: "x64" }, { 构建: "other-build" }, { 版本: "0.1.0" },
    { 提交: "d378eeba" }, { 取证: "replay" }, { 实见: "-" }]) assert.equal(write(change).status, 64);
  assert.equal(run("status", dir).status, 4);
  assert.equal(write({}).status, 0);
  assert.equal(run("status", dir).status, 0);
  const file = join(dir, "results", key + ".json");
  copyFileSync(join(dir, key + ".txt"), join(other, key + ".txt"));
  assert.equal(run("record", other, key, "pass").status, 64);
  copyFileSync(file, join(other, "results", key + ".json"));
  assert.equal(run("status", other).status, 64);
  const original = load(file);
  put(file, { ...original, details: { ...original.details, 恢复: "-" } });
  assert.equal(run("status", dir).status, 64);
  put(file, original);
  put(file + ".fail", { state: "fail" });
  assert.equal(run("status", dir).status, 64);
  rmSync(file + ".fail");
  assert.equal(run("record", dir, key, "fail").status, 64);
  assert.equal(run("invalidate", dir, key, "observed later failure").status, 0);
  assert.equal(run("status", dir).status, 1);
  assert.equal(run("review", dir, "a".repeat(64), "b".repeat(64), "--verified").status, 64);
});

test("blocked and skipped remain distinct", t => {
  for (const [state, code] of [["blocked", 2], ["skip", 3]]) {
    const dir = start(t);
    assert.equal(run("record", dir, key, state).status, 64);
    assert.equal(run("record", dir, key, state, "test-only").status, 0);
    assert.equal(run("status", dir).status, code);
  }
});

test("only complete scoped evidence can form a review fragment", t => {
  const dir = mkdtempSync(join(tmpdir(), "im-test-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const folder = join(dir, "results");
  mkdirSync(folder);
  const round = "a".repeat(64), actor = "b".repeat(64);
  const meta = { id: "trial", started: new Date().toISOString(), revision: "c".repeat(40), version: "0.4.2",
    mode: "release", catalog: "d".repeat(64), round };
  const rows = select(catalog, "release");
  const status = () => report(dir, rows, meta);
  for (const platform of ["darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64"]) {
    const path = join(dir, "manifest.json");
    put(path, manifest(meta, platform));
    pin(dir, rows, meta, path);
  }
  const builds = status().builds;
  for (const row of rows.filter(r => r.kind === "service")) {
    const evidence = { revision: meta.revision, version: meta.version, buildId: "test-isolated", run: meta.id,
      platform: row.platform.replace("mac-", "darwin-"), node: "v22.20.0", schema: 17, ports: [52001, 52002],
      whoami: "exit 4 SESSION_MISSING", concurrentOwners: 2, crossTargetRefused: true, reboundRefused: true,
      isolatedStoreProbe: true, survivorRechecked: true, cleanedPair: true };
    record(dir, row, meta, { state: "pass", evidence });
    const file = join(folder, row.key + ".json");
    const good = load(file);
    for (const bad of [ ...Object.keys(evidence).map(k => ({ [k]: undefined })), { ports: [55000, 55000] },
      { ports: [43183, 51000] }, { schema: 0 }, { schema: 18 }, { crossTargetRefused: false }, { cleanedPair: 1 },
      { whoami: "exit 0" }, { run: "other" }, { buildId: "stale-build" }]) {
      put(file, { ...good, evidence: { ...evidence, ...bad } });
      assert.throws(status, /服务/);
    }
    put(file, good);
  }
  assert.throws(() => review(meta, status(), round, actor, "--verified"), /缺口/);
  for (const row of rows.filter(r => r.kind !== "service")) {
    record(dir, row, meta, { state: "pass", details: details(meta, row) }, builds.get(row.platform));
  }
  const result = status();
  for (const bad of [[round, actor], [actor, actor, "--verified"], [round, "unknown", "--verified"]]) {
    assert.throws(() => review(meta, result, ...bad));
  }
  const summary = review(meta, result, round, actor, "--verified");
  assert.equal(summary.round, round);
  assert.match(summary.regression.proof, /^[a-f0-9]{64}$/);
  assert.deepEqual(summary.regression, { candidate: meta.revision, actor, kind: "real", result: "pass",
    proof: summary.regression.proof, unverified: 0 });
});

import { load, pin, record, report, review } from "./evidence.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, rmSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { read, parse, inventory, select, root, platforms, releaseScope } from "./catalog.mjs";

const text = read("docs/testing/regression.md");
const sources = inventory();
const catalog = parse(text, sources);
const run = (...args) => spawnSync(process.execPath, ["scripts/qa/run.mjs", ...args], { cwd: root, encoding: "utf8" });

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
  const all = select(catalog, "release", undefined, undefined, { ...releaseScope(), full: true });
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
    ...(meta.scope && { 输入至可见: "1s", 取证耗时: "2s" }),
    动作: "test-only", 实见: "test-only", 对端或系统: "test-only", 证据编号: row.key, 恢复: "test-only",
  };
}
function start(t, ...args) {
  const init = args.length ? run(...args) : run("dev", "compose.send", "mac-arm64");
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

const round = "a".repeat(64), actor = "b".repeat(64);
function release(t, ...args) {
  const dir = start(t, "release", "--round", round, ...args);
  const meta = load(join(dir, "run.json"));
  const rows = select(catalog, "release", undefined, undefined, meta.scope);
  const status = () => report(dir, rows, meta);
  const submit = () => run("review", dir, round, actor, "--verified");
  const cards = readFileSync(join(dir, "cards.md"), "utf8");
  assert.deepEqual([...cards.matchAll(/^### (\S+) /gm)].map(m => m[1]), rows.map(row => row.key));
  for (const platform of ["darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64"]) {
    const path = join(dir, "manifest.json");
    put(path, manifest(meta, platform));
    pin(dir, rows, meta, path);
  }
  const builds = status().builds;
  const pass = row => record(dir, row, meta, { state: "pass", details: details(meta, row) }, builds.get(row.platform));
  return { dir, meta, rows, status, submit, pass };
}

test("release selects the seven Mac steps once, all package gates and only requested additions", t => {
  const base = select(catalog, "release");
  assert.deepEqual(base.slice(0, 7).map(r => r.id), ["core.baseline", "core.private", "core.group",
    "core.media", "core.history", "core.tools", "core.restore"]);
  assert.equal(base.length, 19);
  for (const p of platforms) {
    assert.deepEqual(base.filter(r => r.platform === p && r.kind === "package").map(r => r.id),
      ["install.fresh", "install.check", "install.upgrade"]);
  }
  assert.throws(() => parse(text.replace("core.group", "core.missing"), sources), /七段/);
  assert.throws(() => select(parse(text.replace("install.upgrade | package", "install.upgrade | native"), sources), "release"), /必验/);
  const { dir, meta, rows, submit, pass } = release(t, "--mac", "mac-x64", "--change", "mac-x64:test:e2e/quote-jump",
    "--risk", "win-arm64:install.tray", "--change", "mac-x64:quote.jump");
  assert.ok(rows.slice(0, 7).every(r => r.platform === "mac-x64"));
  assert.deepEqual(rows.filter(r => r.kind !== "package").slice(7).map(r => r.key),
    ["win-arm64.install.tray", "mac-x64.inbox.history", "mac-x64.quote.jump"]);
  assert.equal(run("status", dir).status, 4);
  assert.equal(submit().status, 64);
  rows.forEach(pass);
  assert.equal(run("status", dir).status, 0);
  const rejected = submit();
  assert.equal(rejected.status, 64);
  assert.equal(rejected.stdout, "");
  const first = join(dir, "results", rows[0].key + ".json");
  const initial = load(first);
  for (const key of ["输入至可见", "取证耗时"]) {
    put(first, { ...initial, details: { ...initial.details, [key]: "" } });
    assert.equal(run("status", dir).status, 64);
  }
  put(first, initial);
  put(join(dir, "run.json"), { ...meta, scope: { ...meta.scope, full: true } });
  assert.equal(submit().status, 64);
  for (const args of [["--mac", "win-arm64"], ["--risk", "mac-arm64:install.tray"], ["--change", "win-x64:unknown"],
    ["--full", "--full"], ["--risk"], ["--round", "old"]]) assert.equal(run("release", ...args).status, 64);
});

test("release timing needs units on record and replay, only visibility can be inapplicable", t => {
  const { dir, meta, rows, status, submit } = release(t);
  function submitRow(row, visible, capture) {
    const f = join(dir, row.key + ".txt");
    const data = { ...details(meta, row), 输入至可见: visible, 取证耗时: capture };
    const body = readFileSync(f, "utf8").replace(/^([^=\n]+)=.*$/gm, (line, field) =>
      Object.hasOwn(data, field) ? field + "=" + data[field] : line);
    writeFileSync(f, body);
    return run("record", dir, row.key, "pass").status;
  }
  const row = rows[0];
  for (const pair of [["1", "2"], ["1s", "2"], ["1", "2秒"], ["不适用：", "2秒"], ["1s", "不适用：未取证"]]) {
    assert.equal(submitRow(row, ...pair), 64);
  }
  assert.equal(submitRow(row, "0.5 秒", "250ms"), 0);
  assert.equal(submitRow(rows[7], "不适用：离线比对摘要", "1min"), 0);
  const file = join(dir, "results", row.key + ".json");
  const event = load(file);
  put(file, { ...event, details: { ...event.details, 输入至可见: "1" } });
  assert.throws(status, /耗时/);
  assert.match(submit().stderr, /耗时/);
});

test("four green manifests alone cannot stand in for the release matrix", t => {
  const { dir, meta, rows, submit, pass } = release(t, "--full");
  const subset = rows.filter(r => r.id === "install.fresh");
  subset.forEach(pass);
  const cut = report(dir, subset, meta);
  assert.equal(cut.code, 0);
  assert.equal(cut.builds.size, 4);
  assert.throws(() => review(meta, cut, round, actor, "--verified"), /缺口/);
  assert.equal(submit().status, 64);
  for (const [index, state] of ["skip", "blocked"].entries()) {
    assert.equal(run("record", dir, rows[index].key, state, "test-only").status, 0);
    assert.equal(submit().status, 64);
  }
  assert.equal(run("record", dir, rows[2].key, "fail").status, 64);
  record(dir, rows[2], meta, { state: "fail", details: details(meta, rows[2]) }, cut.builds.get(rows[2].platform));
  const failed = submit();
  assert.equal(failed.status, 1);
  assert.equal(JSON.parse(failed.stdout).regression.result, "fail");
});

test("only a complete explicit matrix can pass, invalidation returns failure for the same round", t => {
  const { dir, meta, rows, status, submit, pass } = release(t, "--full");
  const folder = join(dir, "results");
  assert.equal(rows.length, 7 + [...catalog.journeys.values()].flatMap(j => j.checks)
    .reduce((n, c) => n + (c.os ? 2 : 4), 0));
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
    pass(row);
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
  assert.deepEqual(JSON.parse(submit().stdout), summary);
  assert.equal(run("invalidate", dir, rows[0].key, "test-only").status, 0);
  assert.equal(run("status", dir).status, 1);
  assert.equal(review(meta, result, round, actor, "--verified").regression.result, "fail");
  const failed = submit();
  assert.equal(failed.status, 1);
  const withdrawal = JSON.parse(failed.stdout);
  assert.equal(withdrawal.round, round);
  assert.equal(withdrawal.regression.actor, actor);
  assert.equal(withdrawal.regression.result, "fail");
  assert.notEqual(withdrawal.regression.proof, summary.regression.proof);
});

import { digest, hash, frozenPackages, load, pin, record, report } from "./evidence.mjs";
import { assess, usedProof } from "../delivery/review.mjs";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync, chmodSync, symlinkSync, copyFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { git, read, parse, inventory, select, root, platforms, releaseScope } from "./catalog.mjs";

// Never loosen production checks to allow an ordinary full-pass control on the scoped release.
function isolated(version) {
  const cwd = mkdtempSync(join(tmpdir(), "qa-scope-"));
  after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", TMPDIR: cwd };
  const local = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  local("init", "-q");
  for (const file of [...git("ls-files", "-z", "--", "src", "src-tauri/src", "tests").split("\0").filter(Boolean),
    "docs/testing/regression.md", "scripts/qa/catalog.mjs", "scripts/qa/evidence.mjs", "scripts/qa/run.mjs"]) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    copyFileSync(join(root, file), join(cwd, file));
  }
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ version }));
  local("add", ".");
  const sha = local("-c", "user.name=fixture", "-c", "user.email=test@example.invalid",
    "commit-tree", local("write-tree"), "-m", "test");
  writeFileSync(join(cwd, ".git/HEAD"), sha + "\n");
  return { cwd, env, sha, version };
}
const current = JSON.parse(read("package.json")).version;
const ordinary = current === "0.4.4" ? isolated("0.4.3") : { cwd: root, sha: git("rev-parse", "HEAD"), version: current };
const { review, verifiedSources } = await import(pathToFileURL(join(ordinary.cwd, "scripts/qa/evidence.mjs")));
const text = read("docs/testing/regression.md");
const sources = inventory();
const catalog = parse(text, sources);
const run = (...args) => spawnSync(process.execPath, ["scripts/qa/run.mjs", ...args], { cwd: ordinary.cwd, encoding: "utf8" });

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
    for (const anchor of ["test:controller", "api:weibo/poll", "test:history-upgrade"]) {
      for (const id of ["inbox.read", "inbox.history", "inbox.gap", "inbox.race", "inbox.search",
        "login.switch", "quote.jump", "notify.special", "notify.system"]) assert.ok(dev(anchor).includes(id), id);
    }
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
function details(meta, row, fail = false) {
  return {
    取证: row.kind, 系统: row.platform.startsWith("mac-") ? "macOS 26.0.1" : "Windows 11",
    架构: row.platform.split("-")[1], 版本: meta.version, 提交: meta.revision, 构建: "test-build",
    角色: row.kind === "ab" ? "官方/1.0" : row.kind === "transfer" ? "同头/mac-arm64/" + meta.revision + "/test-build" : row.kind,
    对象: "A/D/双向", 取证时间: meta.started, 动作: "test-only",
    ...Object.fromEntries(row.assertions.map((a, i) => {
      const kind = fail && !i ? "失败" : a.startsWith("对照 ") ? "对照" : "实测";
      return ["实见" + (i + 1), [kind, digest([meta.id, row.key, kind]), "fixture-" + i].join("|")];
    })),
    对端或系统: "已核：test-only", 在途: "0", 恢复: "已复核：test-only",
    ...(meta.scope && { 输入至可见: "1s", 取证耗时: "2s" }),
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

test("selection only prepares cards, even when service isolation is in scope", t => {
  const temp = mkdtempSync(join(tmpdir(), "im-selection-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const platform = process.platform === "darwin" ? "mac-" + process.arch : "mac-arm64";
  // Intercept the service command even if selection starts running it again.
  writeFileSync(join(temp, "bash"), `#!/bin/sh
test "$1" = scripts/qa/parallel.sh && test "$2" = --offline && test "$IM_QA_RUN" = "$EXPECTED_RUN" || exit 9
echo PRIVATE_SENTINEL >&2
echo "$STAGE"
exit 1
`, { mode: 0o700 });
  const env = { ...process.env, PATH: temp + delimiter + process.env.PATH, TMPDIR: temp, TEMP: temp, TMP: temp };
  const invoke = (...args) => spawnSync(process.execPath, ["scripts/qa/run.mjs", ...args], {
    cwd: ordinary.cwd, encoding: "utf8", env,
  });
  for (const [args, stage] of [
    [["dev", "pair", platform], "QA_INSTALL"],
    [["integration", "cli.write", platform], "QA_CONTACTS"],
    [["release", "--full"], "QA_UNKNOWN"],
  ]) {
    env.STAGE = stage === "QA_UNKNOWN" ? "QA_CONTACTS PRIVATE_SENTINEL" : stage;
    const init = invoke(...args);
    assert.equal(init.status, 0, init.stderr);
    const dir = init.stdout.trim();
    const cards = readFileSync(join(dir, "cards.md"), "utf8");
    assert.ok(cards.includes('node scripts/qa/run.mjs auto "$RUN" --offline'));
    assert.doesNotMatch(cards, /parallel\.sh/);
    const pending = run("status", dir);
    assert.equal(pending.status, 4);
    assert.match(pending.stdout, /pending .*mac-\w+\.pair\.live/);
    assert.equal(run("record", dir, platform + ".pair.live", "pass").status, 64);
    if (process.platform === "darwin") {
      env.EXPECTED_RUN = load(join(dir, "run.json")).id;
      const result = invoke("auto", dir, "--offline");
      assert.equal(result.status, 2);
      const file = join(dir, "results", platform + ".pair.live.json");
      const blocked = readFileSync(file, "utf8");
      assert.doesNotMatch(result.stdout + result.stderr + blocked, /PRIVATE_SENTINEL/);
      assert.equal(JSON.parse(blocked).reason.split(" ")[0], stage);
      assert.equal(run("status", dir).status, 2);
      assert.equal(run("defect", dir, "confirmed separately EX-1").status, 0);
      assert.equal(run("status", dir).status, 1);
      assert.equal(readFileSync(file, "utf8"), blocked);
    }
    const old = invoke(...args, "--offline");
    assert.deepEqual([old.status, old.stdout], [64, ""]);
    assert.match(old.stderr, /auto "\$RUN" --offline/);
  }
  assert.equal(run("assertions").status, 64);
});

test("cards prefill fixed types and roles only, leaving peer and observed evidence blank", t => {
  for (const [id, kind, role] of [["compose.send", "ab", ""], ["backup.export", "transfer", ""],
    ["agent.find", "provider", "provider"], ["install.fresh", "package", "package"], ["login.entry", "native", "native"]]) {
    const dir = start(t, "dev", id, "mac-arm64");
    const file = join(dir, "mac-arm64." + id + ".txt");
    const card = readFileSync(file, "utf8");
    assert.equal(card.match(/^取证=(.*)$/m)[1], kind);
    assert.equal(card.match(/^角色=(.*)$/m)[1], role);
    assert.doesNotMatch(card, /^(系统|架构|版本|提交|构建|对象|取证时间|动作|实见\d+|对端或系统|在途|恢复)=.+$/m);
    if (kind === "ab") {
      assert.equal(run("record", dir, key, "pass").status, 64);
      assert.equal(run("status", dir).status, 4);
    }
    if (kind !== "native") continue;
    const meta = load(join(dir, "run.json"));
    const row = select(catalog, "dev", id, meta.platform)[0];
    const bundle = join(dir, "manifest.json");
    put(bundle, manifest(meta, "darwin-arm64"));
    assert.equal(run("bind", dir, bundle).status, 0);
    const data = details(meta, row);
    const filled = card.replace(/^([^=\n]+)=$/gm, (_, k) => k + "=" + data[k]);
    writeFileSync(file, filled.replace("角色=native", "角色=package"));
    assert.equal(run("record", dir, row.key, "pass").status, 64);
    assert.equal(run("status", dir).status, 4);
    writeFileSync(file, filled);
    assert.equal(run("record", dir, row.key, "pass").status, 0);
  }
});

test("cross-run imports, extra files, placeholder or mismatched manual proof cannot pass", t => {
  const dir = start(t), other = start(t);
  const meta = load(join(dir, "run.json"));
  const bundle = join(dir, "manifest.json");
  const valid = manifest(meta, "darwin-arm64");
  for (const change of [{ dirty: true }, { revision: "0".repeat(40) }, { platform: "win32-x64" },
    { qaSlot: "test" }, { qaPort: 51234 }, { qaSlot: "test", qaPort: 51234 }, { qaSlot: "", qaPort: 51234 },
    ...["", 0, false, null].flatMap(value => [{ qaSlot: value }, { qaPort: value }])]) {
    put(bundle, { ...valid, ...change });
    assert.equal(run("bind", dir, bundle).status, 64);
  }
  put(bundle, valid);
  for (const folder of [dir, other]) assert.equal(run("bind", folder, bundle).status, 0);
  const write = change => {
    const input = { ...details(meta, select(catalog, "dev", "compose.send", meta.platform)[0]), ...change };
    writeFileSync(join(dir, key + ".txt"), "轮次=" + meta.id + "\n检查点=" + key + "\n" + Object.entries(input).map(([k, v]) => k + "=" + v).join("\n"));
    return run("record", dir, key, "pass");
  };
  for (const change of [{ 系统: "Windows 11" }, { 架构: "x64" }, { 构建: "other-build" }, { 版本: "0.1.0" },
    { 提交: "d378eeba" }, { 取证: "replay" }, { 实见1: "-" }, { 实见1: "按下按钮" }, { 实见2: "未验|-|未知" },
    { 在途: "1" }, { 恢复: "未复位" }, { 对端或系统: "未取得回执" }, { 角色: "同头" }, { 取证时间: "2020-01-01T00:00:00Z" }]) assert.equal(write(change).status, 64);
  assert.equal(run("status", dir).status, 4);
  const source = digest([meta.id, key, "实测"]);
  for (const change of [{ 实见1: "实测|" + source + "| 未验 " }, { 对端或系统: "已核: 未确认" }, { 恢复: "已复核：未恢复" }])
    assert.equal(write(change).status, 64);
  assert.equal(write({ 实见1: "实测|" + source + "|无未读", 对端或系统: "已核：未收到重复消息", 恢复: "已复核：已恢复" }).status, 0);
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

const round = digest([process.pid, Date.now()]), actor = "b".repeat(64);
function release(t, ...args) {
  return releaseAt(t, round, ...args);
}
// Fixture data, not a release producer. Never consult a real ticket in tests.
const fixtures = new WeakMap();
function packages(t, sourceHead, releaseTag) {
  if (fixtures.has(t)) return fixtures.get(t);
  const dir = mkdtempSync(join(tmpdir(), "qa-packages-"));
  const ticketFile = join(dir, "ticket.json"), original = join(dir, "manifest.json");
  const previous = { IM_QA_TICKET: process.env.IM_QA_TICKET, IM_QA_MANIFEST: process.env.IM_QA_MANIFEST };
  Object.assign(process.env, { IM_QA_TICKET: ticketFile, IM_QA_MANIFEST: original });
  t.after(() => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true });
  });
  const sha = sourceHead ?? ordinary.sha, tag = releaseTag ?? "v" + ordinary.version;
  const source = { sha, tag, run: 12, attempt: 3, main: sha, approval: "a".repeat(40) };
  const batch = { schema: 2, workflow: ".github/workflows/release.yml", workflow_id: 437099190,
    repository: "someblue/weibo-im", repository_id: 1356000418, source, packages: {}, assets: {}, signer: 45 };
  const inputs = [];
  for (const [i, platform] of ["darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64"].entries()) {
    const mac = i < 2, arch = ["arm64", "x86_64", "arm64", "x64"][i];
    const name = (mac ? "macos" : "windows") + "-release-" + arch;
    const base = "Weibo-IM-" + (mac ? "macOS-" : "Windows-") + arch;
    const runtime = join(dir, platform + ".json");
    put(runtime, manifest({ revision: sha }, platform));
    const files = {};
    for (const ext of mac ? [".dmg", ".app.tar.gz"] : [".exe"]) {
      const key = base + ext;
      writeFileSync(join(dir, key), key);
      files[key] = batch.assets[key] = { bytes: key.length, sha256: hash(key) };
    }
    const producer = { job: 50 + i, attempt: i % 2 + 2, name: (mac ? "Mac " : "package-windows / Windows ") + arch };
    batch.packages[name] = { files, producer, mode: mac ? "release-adhoc" : "unsigned-publisher",
      artifact: { name, id: i + 1, size_in_bytes: 300, digest: "sha256:" + hash(name),
        created_at: "2026-01-01T00:00:00Z", expires_at: "2999-01-01T00:00:00Z" },
      identity: { platform, job: producer.job, attempt: producer.attempt, revision: sha, tag, buildId: "test-build", run: source.run,
        approval: source.approval, runtime: hash(readFileSync(runtime)) } };
    inputs.push([runtime, join(dir, base + (mac ? ".dmg" : ".exe"))]);
  }
  put(original, batch);
  const ticket = { ...source, job: 46, bytes: 100, zip: digest("zip"), bundle: 11, manifest: hash(readFileSync(original)) };
  put(ticketFile, ticket);
  const fixture = { batch, ticket, original, ticketFile, inputs };
  fixtures.set(t, fixture);
  return fixture;
}
function releaseAt(t, round, ...args) {
  const { inputs } = packages(t);
  const dir = start(t, "release", "--round", round, "--actor", actor, ...args);
  const meta = load(join(dir, "run.json"));
  const rows = select(catalog, "release", undefined, undefined, meta.scope);
  const status = () => report(dir, rows, meta);
  const submit = () => run("review", dir, round, actor, "--verified");
  const cards = readFileSync(join(dir, "cards.md"), "utf8");
  assert.deepEqual([...cards.matchAll(/^### (\S+) /gm)].map(m => m[1]), rows.map(row => row.key));
  for (const [path, installer] of inputs) {
    assert.throws(() => pin(dir, rows, meta, path), /安装包原件/);
    pin(dir, rows, meta, path, installer);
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

test("status --card is a read-only hint for a pristine pending card with a current frozen binding", t => {
  const { inputs, ticketFile, ticket } = packages(t);
  const dir = start(t, "release", "--round", round, "--actor", actor);
  const key = "mac-arm64.core.group", file = join(dir, key + ".txt");
  const show = (k = key) => run("status", dir, "--card", k);
  const denied = result => assert.deepEqual([result.status, result.stdout], [64, ""]);
  const blank = readFileSync(file, "utf8");
  assert.match(blank, /^取证=ab$/m);
  denied(show());
  denied(show("all"));
  assert.equal(run("bind", dir, ...inputs[0]).status, 0);
  const batch = show("all");
  assert.equal(batch.status, 4);
  assert.match(batch.stdout, /^mac-arm64.core.group 取证=ab$/m);
  assert.doesNotMatch(batch.stdout, /win-|mac-x64|实见|对象|取证时间/);
  const fixed = show("mac-arm64.core.restore");
  assert.equal(fixed.status, 4);
  assert.match(fixed.stdout, /^角色=native$/m);
  assert.match(fixed.stdout, /^恢复=$/m);
  denied(show("win-arm64.install.fresh"));
  denied(show("../run"));
  if (process.platform !== "win32") {
    const link = join(dir, "redirect");
    symlinkSync(dir, link);
    denied(run("status", link, "--card", key));
  }
  const meta = load(join(dir, "run.json"));
  const draft = show();
  assert.equal(draft.status, 4);
  assert.equal(draft.stdout, blank.replace("架构=\n版本=\n提交=\n构建=\n",
    "架构=arm64\n版本=" + meta.version + "\n提交=" + meta.revision + "\n构建=test-build\n"));
  assert.equal(readFileSync(file, "utf8"), blank);
  put(ticketFile, { ...ticket, bundle: ticket.bundle + 1 });
  denied(show("all"));
  denied(show());
  put(ticketFile, ticket);
  writeFileSync(file, blank.replace("取证=ab", "取证="));
  assert.equal(show().stdout, draft.stdout);
  writeFileSync(file, draft.stdout);
  denied(show());
  assert.doesNotMatch(show("all").stdout, /core.group/);
  denied(run("record", dir, key, "pass"));
  assert.equal(readFileSync(file, "utf8"), draft.stdout);
  const row = select(catalog, "release", undefined, undefined, meta.scope).find(r => r.key === key);
  const data = details(meta, row);
  writeFileSync(file, draft.stdout.replace(/^([^=\n]+)=$/gm, (_, k) => k + "=" + data[k]));
  assert.equal(run("record", dir, key, "pass").status, 0);
  denied(run("record", dir, key, "pass"));
  writeFileSync(file, blank);
  denied(show());
  assert.doesNotMatch(show("all").stdout, /core.group/);
  assert.equal(run("invalidate", dir, key, "fixture").status, 0);
  const failed = show("mac-arm64.core.restore");
  assert.deepEqual([failed.status, failed.stdout], [1, ""]);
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
  record(dir, rows[2], meta, { state: "fail", details: details(meta, rows[2], true) }, cut.builds.get(rows[2].platform));
  const failed = submit();
  assert.equal(failed.status, 1);
  assert.equal(JSON.parse(failed.stdout).regression.result, "fail");
});

function recordServices(dir, meta, rows) {
  for (const row of rows.filter(r => r.kind === "service")) {
    const evidence = { revision: meta.revision, version: meta.version, buildId: "test-isolated", run: meta.id,
      platform: row.platform.replace("mac-", "darwin-"), node: "v22.20.0", schema: 17, ports: [52001, 52002],
      whoami: "exit 4 SESSION_MISSING", concurrentOwners: 2, crossTargetRefused: true, reboundRefused: true,
      isolatedStoreProbe: true, survivorRechecked: true, cleanedPair: true };
    assert.throws(() => record(dir, row, meta, { state: "pass", evidence: { ...evidence, extra: "sentinel" } }), /服务/);
    record(dir, row, meta, { state: "pass", evidence });
  }
}

function complete(t, id) {
  const batch = releaseAt(t, id, "--full");
  const { dir, meta, rows, status, pass } = batch;
  const folder = join(dir, "results");
  assert.equal(rows.length, 167);
  recordServices(dir, meta, rows);
  for (const row of rows.filter(r => r.kind === "service")) {
    const file = join(folder, row.key + ".json");
    const good = load(file), { evidence } = good;
    for (const bad of [ ...Object.keys(evidence).map(k => ({ [k]: undefined })), { ports: [55000, 55000] },
      { ports: [43183, 51000] }, { schema: 0 }, { schema: 18 }, { crossTargetRefused: false }, { cleanedPair: 1 },
      { whoami: "exit 0" }, { run: "other" }, { buildId: "stale-build" }]) {
      put(file, { ...good, evidence: { ...evidence, ...bad } });
      assert.throws(status, /服务/);
    }
    put(file, { ...good, evidence: { ...evidence, extra: "sentinel" } });
    assert.throws(status, /服务/);
    put(file, good);
  }
  assert.throws(() => review(meta, status(), id, actor, "--verified"), /缺口/);
  for (const row of rows.filter(r => r.kind !== "service")) {
    pass(row);
  }
  return batch;
}

test("only a complete explicit matrix can pass, invalidation returns failure for the same round", t => {
  const { dir, meta, rows, status, submit } = complete(t, round);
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
  const path = join(dir, "results", key + ".json"), original = load(path);
  put(path, { ...original, details: { ...original.details, 恢复: "已复核： 未恢复 " } });
  assert.equal(submit().status, 64);
  put(path, original);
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

test("observations never become executable, architecture additions survive folding", () => {
  const full = { ...releaseScope(), full: true, mac: "mac-x64", win: "win-x64" };
  const plan = more => select(catalog, "release", undefined, undefined, { ...full, ...more });
  assert.equal(catalog.observations.length, 6);
  for (const o of catalog.observations) {
    for (const mode of ["dev", "integration"]) assert.throws(() => select(catalog, mode, o.id, "mac-arm64"));
    for (const key of ["change", "risk"]) for (const full of [false, true]) {
      assert.throws(() => plan({ full, [key]: ["win-x64:" + o.id] }), /未知目标/);
    }
    for (const id of o.targets) assert.ok(plan().some(row => row.id === id));
  }
  assert.throws(() => plan({ unknown: true }));
  assert.throws(() => plan({ win: "mac-arm64" }));
  const forId = (id, opts) => plan(opts).filter(row => row.id === id).map(row => row.platform);
  assert.deepEqual(forId("compose.partial"), ["mac-x64"]);
  assert.deepEqual(forId("inbox.read"), ["mac-x64", "win-x64"]);
  assert.deepEqual(forId("compose.partial", { risk: ["win-x64:compose.partial"], change: ["win-x64:compose.partial"] }),
    ["mac-x64", "win-x64"]);
  for (const id of ["login.switch", "notify.system", "media.copy", "backup.merge", "agent.find", "cli.connect"]) {
    assert.deepEqual(forId(id), platforms);
  }
  assert.throws(() => parse(text.replace("- 共用 race", "- 共用 read race"), sources), /重复的平台/);
  assert.throws(() => parse(text.replace("observe.read | inbox.read", "observe.read | inbox.missing"), sources));
  assert.throws(() => parse(text.replace("无串号、无残留占用；", "；"), sources), /断言错误/);
});

test("preserve each independent library checkpoint and its assertion count", () => {
  const merged = text.replace(/^\| compose\.partial .*$/m, "")
    .replace("test:apng-upload", "test:apng-upload test:send-equivalence");
  assert.throws(() => parse(merged, sources), /缺少受控对照/);
  const expected = [
    "baseline3 private4 group4 media2 history4 tools4 restore3",
    "live6", "fresh5 dock4 tray4 log3 check4 upgrade4", "entry3 session3 renew4 switch4",
    "list4 read7 race4 body4 menu4 history5 load4 gap8 logs3 search5 trace4",
    "edit5 paste6 undo3 attach4 original4 send5 partial6", "reply3 jump6 fallback4 like4",
    "image4 viewer5 copy4 video3 save6 reveal1 interrupt4", "system4 mute4 local5 cloud6 special8 banner3",
    "export3 exclusions2 merge6 offline3 upgrade4", "connect5 list4 read5 search3 watch4 image2 write5 stop5",
    "find4 shell3 mac2 npm2 custom3 options4 ask5 cite4 permission5 history4 handoff3",
  ];
  const actual = [catalog.core, ...[...catalog.journeys.values()].map(j => j.checks)];
  assert.deepEqual(actual.map(rows => rows.map(r => r.id.split(".")[1] + r.assertions.length).join(" ")), expected);
});

test("a conflicting sibling, recycled source or unselected defect blocks the real review command", t => {
  const batch = complete(t, round);
  const { dir, rows, submit } = batch;
  const files = rows.map(r => join(dir, "results", r.key + ".json"));
  const source = load(files[0]).details.实见1;
  for (const [id, patch] of [["core.restore", { 对象: "B/D/双向" }], ["core.restore", { 对象: "A/E/双向" }],
    ["core.private", { 对象: "A/D/只读" }], ["core.tools", { 对象: "B/D/双向" }]]) {
    const file = files[rows.findIndex(r => r.id === id)];
    const original = load(file);
    put(file, { ...original, details: { ...original.details, ...patch } });
    assert.equal(submit().status, 64);
    put(file, original);
  }
  const local = files[rows.findIndex(r => r.journey !== "core" && r.platform === "mac-arm64" && r.kind === "ab")];
  const original = load(local);
  put(local, { ...original, details: { ...original.details, 实见1: source } });
  assert.equal(submit().status, 0); // one original event, multiple observations in the same environment
  put(local, { ...original, details: { ...original.details, 系统: "macOS 13.1", 实见1: source } });
  assert.equal(submit().status, 64);
  put(local, original);
  const win = files[rows.findIndex(r => r.platform === "win-arm64")];
  const good = load(win);
  for (const edited of [{ 实见1: source }, { 实见2: undefined }, { 实见2: "对照|" + digest("mock") + "|sample" }]) {
    put(win, { ...good, details: { ...good.details, ...edited } });
    assert.equal(submit().status, 64);
  }
  put(win, good);
  const first = load(files[0]);
  for (const role of ["同头/win-x64/" + batch.meta.revision + "/wrong-build", "同头/win-x64/" + "0".repeat(40) + "/test-build"]) {
    put(files[0], { ...first, details: { ...first.details, 角色: role } });
    assert.equal(submit().status, 64);
  }
  put(files[0], { ...first, time: "2999-01-01T00:00:00Z" });
  assert.equal(submit().status, 64);
  put(files[0], first);
  assert.equal(submit().status, 0);
  const peer = release(t);
  assert.equal(submit().status, 64);
  const row = peer.rows[1];
  record(peer.dir, row, peer.meta, { state: "fail", details: details(peer.meta, row, true) }, peer.status().builds.get(row.platform));
  assert.equal(submit().status, 1);
  assert.equal(run("record", peer.dir, "mac-arm64.observe.read", "pass").status, 64);
  assert.equal(run("defect", dir, "confirmed independent failure EX-3").status, 0);
  assert.equal(run("status", dir).status, 1);
  assert.equal(run("defect", dir, "pass").status, 64);
  assert.equal(submit().status, 1);
});

test("real review output is re-read by delivery, not an arbitrary digest or a stale green", t => {
  const state = {};
  const main = ordinary.sha;
  const reportFor = main => ({ main, commits: [main], releases: [], missing: [], unlinked: [],
    groups: [{ kind: "product", pr: 9, head: main, merge: main, commits: [main] }],
    issues: [{ number: 1, type: "Bug", links: [{ number: 9, main: true, direct: true, head: main, merge: main }] }],
    acceptance: [{ id: "scope", round: "test", issue: 1, candidate: main, state: "该范围已验",
      execution: { pending: false, known: [], ids: [] }, implementers: [] }],
    ci: [{ workflow: "ci", head: main, id: 1, attempt: 1, ok: true },
      { workflow: "backup-exchange", mode: "full", head: main, id: 2, attempt: 1, ok: true }] });
  const rep = reportFor(main);
  assess(state, rep);
  const b = complete(t, rep.round);
  const previous = process.env.IM_QA_REVIEW_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.IM_QA_REVIEW_DIR;
    else process.env.IM_QA_REVIEW_DIR = previous;
  });
  const valid = { ...JSON.parse(b.submit().stdout), implementers: [digest("dev")], changes: rep.changes, compatible: true,
    audit: { candidate: main, kind: "integration", actor: digest("audit"), proof: digest("a"), unverified: 0, result: "pass" } };
  const check = (input, other = state) => {
    const report = reportFor(main);
    assess(other, report, input, verifiedSources);
    return report;
  };
  delete process.env.IM_QA_REVIEW_DIR;
  assert.match(check(valid, structuredClone(state)).release, /待验/);
  process.env.IM_QA_REVIEW_DIR = b.dir;
  const reused = load(join(b.dir, "results", b.rows[0].key + ".json")).details.实见1.split("|")[1];
  for (const journal of [{ qaSources: { [reused]: digest("another round") } },
    { prChecks: [{ proof: reused }] }, { work: { k: { history: [{ proof: reused }] } } },
    { acceptance: { k: { history: [{ proof: reused }] } } }, { reviews: [{ proofs: [reused] }] }]) {
    const prior = { ...structuredClone(state), ...journal };
    const before = structuredClone(prior);
    assert.match(check(valid, prior).release, /待验/);
    assert.deepEqual(prior, before);
  }
  assert.match(check({ ...valid, audit: { ...valid.audit, proof: reused } }, structuredClone(state)).release, /待验/);
  assert.match(check({ ...valid, regression: { ...valid.regression, proof: digest("other") } }, structuredClone(state)).release, /待验/);
  const failedState = structuredClone(state);
  for (const manifest of [undefined, digest("substitution")]) {
    assert.match(check({ ...valid, manifest }, structuredClone(state)).release, /待验/);
  }
  const live = check(valid);
  assert.match(live.release, /Patch/);
  assert.equal(usedProof(state, reused), true);
  assert.equal(run("defect", b.dir, "confirmed failure EX-4").status, 0);
  assess(state, live, null, verifiedSources);
  assert.equal(live.check, undefined);
  assert.ok(!live.review?.bump && state.review.suspended);
  assert.match(check().release, /待验/);
  const failure = JSON.parse(b.submit().stdout);
  assert.equal(failure.regression.result, "fail");
  assert.equal(check(failure, failedState).review, null);
  assert.equal(failedState.qaSources[reused], failure.round);
  assert.notEqual(failedState.round, failure.round);
  const retry = complete(t, failedState.round);
  const path = join(retry.dir, "results", retry.rows[0].key + ".json");
  const observed = load(path);
  observed.details.实见1 = "实测|" + reused + "|fixture";
  put(path, observed);
  process.env.IM_QA_REVIEW_DIR = retry.dir;
  const next = { ...valid, ...JSON.parse(retry.submit().stdout), audit: { ...valid.audit, proof: digest("next") } };
  assert.match(check(next, failedState).release, /原证占用/);
  assert.equal(failedState.round, next.round);
  process.env.IM_QA_REVIEW_DIR = b.dir;
  assert.equal(check(failure).review, null);
  assert.match(check(valid).release, /待验/);
  assert.equal(state.reviews.at(-1).retracts, digest(valid));
});

test("private run roots, redacted JSON errors and unstarted service checks", t => {
  const { dir, submit } = release(t, "--full");
  const link = join(dir, "redirect");
  if (process.platform !== "win32") {
    symlinkSync(dir, link);
    assert.equal(run("defect", link, "wrong run").status, 64);
    chmodSync(join(dir, "results"), 0o777);
    assert.equal(submit().status, 64);
    chmodSync(join(dir, "results"), 0o700);
  }
  const bad = join(dir, "bad.json");
  writeFileSync(bad, "PRIVATE_SENTINEL");
  const rejected = run("bind", dir, bad);
  assert.equal(rejected.status, 64);
  assert.doesNotMatch(rejected.stderr, /PRIVATE_SENTINEL/);
  assert.equal(run("status", dir).status, 4);
  const invalid = run("release", "--risk", "mac-arm64:PRIVATE_SENTINEL");
  assert.equal(invalid.status, 64);
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /PRIVATE_SENTINEL/);
  if (process.platform !== "darwin") return;
  for (const code of [0, 127, 143]) {
    const service = releaseAt(t, digest(code), "--full");
    writeFileSync(join(dir, "bash"), "#!/bin/sh\necho PRIVATE_SENTINEL >&2\necho PRIVATE_SENTINEL\nexit " + code, { mode: 0o700 });
    const auto = spawnSync(process.execPath, ["scripts/qa/run.mjs", "auto", service.dir], {
      cwd: ordinary.cwd, env: { ...process.env, PATH: dir + ":" + process.env.PATH }, encoding: "utf8",
    });
    assert.equal(auto.status, 2);
    assert.doesNotMatch(auto.stdout + auto.stderr, /PRIVATE_SENTINEL/);
    assert.equal(service.status().code, 2);
    assert.equal(service.submit().status, 64);
  }
});

test("sibling plans bind actor, package and target, and report a failure despite conflicting evidence", t => {
  const id = digest([round, "companions"]);
  const full = complete(t, id);
  const side = releaseAt(t, id, "--risk", "win-x64:inbox.read");
  side.rows.forEach(side.pass);
  assert.equal(full.submit().status, 0);
  assert.equal(run("review", full.dir, id, digest("someone else"), "--verified").status, 64);
  const folder = join(side.dir, "results");
  const file = name => join(folder, name + ".json");
  const version = file("win-x64.build");
  const build = load(version);
  const events = side.rows.filter(r => r.platform === "win-x64").map(r => [file(r.key), load(file(r.key))]);
  for (const patch of [{ manifest: digest("other manifest") }, { package: digest("other installer") }]) {
    put(version, { ...build, ...patch });
    for (const [path, event] of events) put(path, { ...event, ...patch });
    assert.throws(side.status, /冻结批次/);
    assert.equal(full.submit().status, 64);
  }
  put(version, build);
  for (const [path, event] of events) put(path, event);
  const baseline = file(side.rows[0].key);
  const good = load(baseline);
  for (const patch of [{ 系统: "macOS 14.1" }, { 角色: "官方/2.0" }]) {
    put(baseline, { ...good, details: { ...good.details, ...patch } });
    assert.equal(full.submit().status, 64);
  }
  const first = load(join(full.dir, "results", full.rows[0].key + ".json"));
  put(baseline, { ...good, details: { ...good.details, 实见1: first.details.实见1 } });
  assert.equal(full.submit().status, 64);
  assert.equal(run("defect", full.dir, "EX-5").status, 0);
  const failed = full.submit();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /重复来源/);
  assert.equal(JSON.parse(failed.stdout).regression.result, "fail");
});

test("six distinct frozen payloads cover four installers and four updates, counting each EXE once", t => {
  const { batch, original, ticket, ticketFile } = packages(t);
  const meta = { revision: ticket.sha, version: ticket.tag.slice(1) };
  const files = Object.values(batch.packages).flatMap(p => Object.keys(p.files));
  assert.equal(files.length, 6);
  assert.equal(frozenPackages(meta).expected.size, 4);
  // Even a matching test ticket and matching per-job summaries must not bless a reused payload.
  for (const [i, target] of files.entries()) {
    for (const source of files.slice(0, i)) {
      const changed = structuredClone(batch);
      const producer = Object.values(changed.packages).find(p => Object.hasOwn(p.files, target));
      producer.files[target] = changed.assets[target] = changed.assets[source];
      put(original, changed);
      put(ticketFile, { ...ticket, manifest: hash(readFileSync(original)) });
      assert.throws(() => frozenPackages(meta), /载荷复用/, source + " -> " + target);
    }
  }
});

test("matching fixture hashes cannot make a QA runtime eligible for release binding or preview", t => {
  const { inputs, batch, original, ticketFile, ticket } = packages(t);
  const [runtime] = inputs[0];
  put(runtime, { ...load(runtime), qaPort: 51234 });
  batch.packages["macos-release-arm64"].identity.runtime = hash(readFileSync(runtime));
  put(original, batch);
  put(ticketFile, { ...ticket, manifest: hash(readFileSync(original)) });
  const dir = start(t, "release", "--round", round, "--actor", actor);
  assert.equal(run("bind", dir, ...inputs[0]).status, 64);
  const preview = run("status", dir, "--card", "all");
  assert.deepEqual([preview.status, preview.stdout], [64, ""]);
});

test("a management round binds actual installer and runtime bytes to an independent freeze", t => {
  const { inputs, batch, ticket, original, ticketFile } = packages(t);
  const dir = start(t, "release", "--round", round, "--actor", actor);
  const meta = load(join(dir, "run.json"));
  const rows = select(catalog, "release", undefined, undefined, meta.scope);
  const bytes = inputs.map(([, path]) => readFileSync(path));
  for (const [i, [runtime, installer]] of inputs.entries()) {
    for (const substitution of [bytes[(i + 1) % 4], Buffer.alloc(bytes[i].length, i)]) {
      writeFileSync(installer, substitution);
      assert.throws(() => pin(dir, rows, meta, runtime, installer), /不符/);
    }
    writeFileSync(installer, bytes[i]);
    if (i) assert.equal(run("bind", dir, runtime, inputs[0][1]).status, 64);
    const clean = readFileSync(runtime);
    writeFileSync(runtime, Buffer.concat([clean, Buffer.from(" ")]));
    assert.throws(() => pin(dir, rows, meta, runtime, installer), /不符/);
    writeFileSync(runtime, clean);
    assert.equal(run("bind", dir, runtime, installer).status, 0);
  }
  const check = () => frozenPackages(meta);
  assert.equal(check().manifest, ticket.manifest);
  assert.throws(() => frozenPackages({ ...meta, revision: "f".repeat(40) }));
  assert.throws(() => frozenPackages({ ...meta, version: meta.version + ".1" }));
  for (const change of [
    b => { b.source.run++; }, b => { b.signer = ticket.job; },
    b => { b.packages["windows-release-arm64"].mode = "release-adhoc"; },
    b => {
      const item = b.packages["windows-release-arm64"];
      item.identity.job = item.producer.job = b.signer;
    },
    b => { delete b.packages["windows-release-arm64"]; },
    b => { b.packages["windows-release-x64"].artifact.expires_at = "2020-01-01T00:00:00Z"; },
    b => { b.packages["windows-release-x64"].identity.platform = "win32-arm64"; },
    b => { b.assets["Weibo-IM-macOS-arm64.dmg"].bytes++; },
    b => { b.packages["macos-release-arm64"].producer.attempt++; },
  ]) {
    const changed = JSON.parse(JSON.stringify(batch));
    change(changed);
    put(original, changed);
    put(ticketFile, { ...ticket, manifest: hash(readFileSync(original)) });
    assert.throws(check, String(change));
  }
  put(original, { ...batch, signer: 888 });
  put(ticketFile, ticket);
  assert.throws(check);
  put(ticketFile, { ...ticket, manifest: hash(readFileSync(original)) });
  assert.notEqual(check().seal, meta.seal);
  assert.equal(run("status", dir).status, 64);
  put(original, batch);
  put(ticketFile, ticket);
  assert.equal(run("status", dir).status, 4);
  delete process.env.IM_QA_TICKET;
  delete process.env.IM_QA_MANIFEST;
  const other = digest("no anchors");
  const missing = start(t, "release", "--round", other, "--actor", actor);
  assert.equal(run("bind", missing, ...inputs[0]).status, 64);
  assert.equal(run("defect", missing, "EX-12").status, 0);
  assert.equal(run("review", missing, other, actor, "--verified").status, 1);
});

test("duplicate observations block success but cannot suppress a valid same-round negative", t => {
  const id = digest([round, "conflict"]);
  const full = complete(t, id);
  const side = releaseAt(t, id);
  side.rows.forEach(side.pass);
  assert.equal(full.submit().status, 0);
  const file = row => join(side.dir, "results", row.key + ".json");
  const path = file(side.rows.find(r => r.key === "win-x64.install.fresh"));
  const event = load(path);
  event.details.实见1 = load(file(side.rows[0])).details.实见1;
  put(path, event);
  assert.equal(run("status", side.dir).status, 64);
  assert.equal(full.submit().status, 64);
  assert.equal(run("defect", full.dir, "confirmed EX-2").status, 0);
  const failed = side.submit();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /原证跨/);
  assert.equal(run("defect", side.dir, "confirmed EX-3").status, 0);
  assert.equal(run("defect", side.dir, "replacement").status, 64);
  assert.deepEqual(load(path), event);
  assert.equal(full.submit().status, 1);
  writeFileSync(path, "PRIVATE_SENTINEL");
  const damaged = full.submit();
  assert.equal(damaged.status, 64);
  assert.match(damaged.stderr, /QA_JSON/);
  assert.doesNotMatch(damaged.stderr, /PRIVATE_SENTINEL/);
  rmSync(path);
  delete process.env.IM_QA_TICKET;
  const missing = full.submit();
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).regression.unverified, 1);
  assert.match(missing.stderr, /冻结批次/);
});

test("only a separately pinned v0.4.4 matrix can report scoped evidence, never a full pass", t => {
  const { cwd, env, sha } = isolated("0.4.4");
  const actor = digest("fixture-actor");
  const { ticketFile, original, inputs } = packages(t, sha, "v0.4.4");
  Object.assign(env, { IM_QA_TICKET: ticketFile, IM_QA_MANIFEST: original });
  function cli(code, ...args) {
    const res = spawnSync(process.execPath, ["scripts/qa/run.mjs", ...args], { cwd, env, encoding: "utf8" });
    assert.equal(res.status, code, args[0] + " " + res.stderr);
    return res.stdout.trim();
  }
  const base = ["release", "--full", "--round", round, "--actor", actor];
  cli(64, ...base); // no scope variables: still no ordinary promotion on this exact tag
  cli(64, ...base, "--mac", "mac-x64", "--plan-044");
  const plan = JSON.parse(cli(0, ...base, "--plan-044"));
  assert.deepEqual(plan.cancelled, ["mac.in-app-auto-upgrade"]);
  assert.deepEqual(plan.deferred, ["mac-to-windows", "windows-to-mac"]);
  for (const key of ["cloud.win-x64.restore", "mac-x64.artifact", "win-arm64.inbox.read#7", "mac-x64.backup.upgrade#4"])
    assert.ok(plan.independent.includes(key));
  const open = [...base, "--scope-044"];
  assert.equal(plan.decision, "");
  assert.equal(plan.risk, "");
  cli(64, ...open);
  const file = join(dirname(ticketFile), "scope.json");
  function supply(body) {
    const text = JSON.stringify(body, null, 2) + "\n";
    writeFileSync(file, text, { mode: 0o600 });
    Object.assign(env, { IM_QA_SCOPE_044: file, IM_QA_SCOPE_044_SHA256: hash(text) });
  }
  function originalFile(name, body) {
    const bytes = JSON.stringify(body, null, 2) + "\n";
    env[name] = join(cwd, name);
    writeFileSync(env[name], bytes, { mode: 0o600 });
    return hash(bytes);
  }
  const decision = originalFile("IM_QA_DECISION_044", ["decision", round]);
  const risk = originalFile("IM_QA_RISK_044", ["risk", round]);
  Object.assign(plan, { decision, risk, until: "2999-01-01T00:00:00.000Z" });
  for (const patch of [{ policy: "v0.4.4-win-local-v1" }, { tag: "v0.4.5" }, { round: risk }, { actor: digest("other") }, { decision: risk },
    { until: "2000-01-01T00:00:00.000Z" }, { actions: plan.actions.slice(1) }, { extra: true }]) {
    supply({ ...plan, ...patch });
    cli(64, ...open);
  }
  supply(plan);
  env.IM_QA_SCOPE_044_SHA256 = digest("wrong");
  cli(64, ...open);
  supply(plan);
  cli(64, ...base);
  cli(64, ...base, "--risk", "win-x64:inbox.read", "--scope-044");
  const dir = cli(0, ...open), meta = load(join(dir, "run.json"));
  cli(64, ...open);

  // A separate runner has the same plan and no service result yet.
  const runner = mkdtempSync(join(cwd, "runner-")), failed = join(runner, basename(dir));
  const output = join(failed, "results"), calls = join(runner, "calls");
  mkdirSync(output, { recursive: true, mode: 0o700 });
  copyFileSync(join(dir, "run.json"), join(failed, "run.json"));
  writeFileSync(calls, "");
  writeFileSync(join(runner, "bash"), '#!/bin/sh\necho call >> "$CALLS"\necho QA_INSTALL\nexit 1\n', { mode: 0o700 });
  const auto = () => spawnSync(process.execPath, ["scripts/qa/run.mjs", "auto", failed, "--offline"], {
    cwd, encoding: "utf8", env: { ...env, PATH: runner + delimiter + env.PATH, CALLS: calls },
  });
  env.IM_QA_SCOPE_044 = join(runner, "missing");
  for (const known of [false, true]) {
    if (known) cli(0, "defect", failed, "independent failure EX-1");
    const refused = auto();
    assert.equal(refused.status, 64);
    assert.match(refused.stderr, /QA_IO/);
    assert.equal(readFileSync(calls, "utf8"), "");
    assert.deepEqual(readdirSync(output), known ? ["defect.json"] : []);
  }
  const failure = readFileSync(join(output, "defect.json"));
  cli(1, "status", failed);
  assert.equal(JSON.parse(cli(1, "review", failed, round, actor, "--verified")).regression.result, "fail");
  env.IM_QA_SCOPE_044 = file;
  if (process.platform === "darwin" && process.arch === "arm64") {
    assert.equal(auto().status, 2);
    assert.equal(readFileSync(calls, "utf8"), "call\n");
    assert.equal(load(join(output, "mac-arm64.pair.live.json")).state, "blocked");
    cli(1, "status", failed);
  }
  assert.deepEqual(readFileSync(join(output, "defect.json")), failure);

  assert.doesNotMatch(readFileSync(join(dir, "cards.md"), "utf8"), /^### (?:win-|mac-x64)/m);
  const rows = select(catalog, "release", undefined, undefined, meta.scope);
  const windows = rows.filter(r => r.platform.startsWith("win-"));
  const intel = rows.filter(r => r.platform === "mac-x64");
  const arm = rows.filter(r => r.platform === "mac-arm64");
  const transfer = arm.filter(r => r.journey === "backup");
  const inspect = code => cli(code, "review", dir, round, actor, "--verified");
  const results = join(dir, "results");
  for (const args of inputs.slice(0, 3)) cli(0, "bind", dir, ...args);
  recordServices(dir, meta, arm);
  for (const row of arm.filter(r => r.kind !== "service")) {
    record(dir, row, meta, { state: "pass", details: details(meta, row) },
      load(join(results, row.platform + ".build.json")));
  }
  inspect(64);
  cli(0, "bind", dir, ...inputs[3]);
  inspect(64);
  assert.match(cli(4, "status", dir), /independentPending [1-9]/);
  const folder = join(cwd, "IM_QA_CHECKS_044.d");
  mkdirSync(folder, { mode: 0o700 });
  function source(body) {
    const bytes = JSON.stringify(body), h = hash(bytes);
    writeFileSync(join(folder, h), bytes, { mode: 0o600 });
    return h;
  }
  assert.equal(source("fixture-actor"), actor);
  const controls = source([meta.scope044, plan.independent.filter(k => k.includes("#"))]);
  const checks = plan.independent.map(k => [k, k.includes("#") ? controls : source([meta.scope044, k])]);
  const cloud = new Map(checks).get("cloud.win-x64.restore");
  const key = "mac-arm64.core.private", eventPath = join(results, key + ".json");
  const d = load(eventPath).details;
  const live = source([meta.id, key, "实测"]);
  function submit(h, code) {
    const fields = { ...d, 实见1: d.实见1.replace(live, h) };
    writeFileSync(join(dir, key + ".txt"), "轮次=" + meta.id + "\n检查点=" + key + "\n" +
      Object.entries(fields).map(([k, v]) => k + "=" + v).join("\n") + "\n");
    cli(code, "record", dir, key, "pass");
    if (code) assert.throws(() => load(eventPath), { code: "ENOENT" });
  }
  rmSync(eventPath);
  submit(actor, 64);
  submit(decision, 64);
  const bound = [join(dir, "run.json"), join(results, "mac-arm64.build.json")].flatMap(path => {
    const bytes = readFileSync(path), h = hash(bytes);
    writeFileSync(join(folder, h), bytes, { mode: 0o600 });
    return [h, source(JSON.parse(bytes))];
  });
  for (const h of bound) submit(h, 64);
  const late = join(results, "win-x64.build.json"), binding = readFileSync(late);
  rmSync(late);
  submit(hash(binding), 0);
  cli(4, "status", dir);
  writeFileSync(late, binding, { mode: 0o600 });
  cli(64, "status", dir);
  rmSync(eventPath);
  submit(cloud, 0); // Index not received yet. The conflict must surface on re-read.
  const index = { plan: meta.scope044, checks };
  const supplyChecks = value => env.IM_QA_CHECKS_044_SHA256 = originalFile("IM_QA_CHECKS_044", value);
  supplyChecks(index);
  cli(64, "status", dir);
  inspect(64);
  rmSync(eventPath);
  submit(cloud, 64);
  submit(live, 0); // One real observation can support multiple assertions.
  const replace = (target, h) => ({ ...index, checks: checks.map(([k, v]) => [k, k === target ? h : v]) });
  for (const invalid of [replace("cloud.win-x64.restore", actor), replace("win-arm64.build", live),
    ...bound.map(h => replace("cloud.win-x64.restore", h)),
    replace("mac-x64.artifact", new Map(checks).get("mac-arm64.artifact")), replace("win-x64.build", cloud),
    { ...index, checks: checks.slice(1) }, { ...index, plan: risk },
    { ...index, checks: checks.map(([k]) => [k, decision]) }]) {
    supplyChecks(invalid);
    inspect(64);
  }
  supplyChecks(index);
  const status = cli(5, "status", dir);
  assert.ok(status.includes("intelSkipped " + intel.length) && status.includes("independentVerified " + checks.length));
  assert.ok(status.includes("deferred " + windows.length) && status.includes("macOnly " + transfer.length));
  const receipt = JSON.parse(inspect(5)), { regression } = receipt;
  assert.deepEqual(regression.scope, { policy: "v0.4.4-mac-arm64-v2", applicableUnverified: 0,
    decision, risk, plan: env.IM_QA_SCOPE_044_SHA256 });
  assert.equal(regression.result, "scoped");
  assert.equal(regression.unverified, windows.length + intel.length + transfer.length);
  function verify(expected) {
    const args = [sha, round, actor, regression.proof, "scoped", regression.unverified, plan.manifest, expected];
    const src = 'import { verifiedSources } from "./scripts/qa/evidence.mjs";' +
      'console.log(Array.isArray(verifiedSources(...JSON.parse(process.argv[1]))))';
    return execFileSync(process.execPath, ["--input-type=module", "-e", src, JSON.stringify(args)],
      { cwd, env: { ...env, IM_QA_REVIEW_DIR: dir }, encoding: "utf8" }).trim();
  }
  assert.equal(verify(receipt), "true");
  assert.equal(verify(null), "false");
  const { scope, ...bareReceipt } = regression;
  for (const edited of [{ ...bareReceipt, result: "pass", unverified: 0 }, { ...regression, scope: { ...scope, risk: digest("other") } },
    { ...regression, scope: { ...scope, applicableUnverified: false } }, { ...regression, extra: true }])
    assert.equal(verify({ ...receipt, regression: edited }), "false");
  const raw = join(folder, cloud), bytes = readFileSync(raw);
  rmSync(raw);
  inspect(64);
  assert.equal(verify(receipt), "false");
  writeFileSync(raw, "changed", { mode: 0o600 });
  cli(64, "status", dir);
  inspect(64);
  writeFileSync(raw, bytes);
  assert.equal(verify(receipt), "true");
  const adjusted = checks.map(([key]) => [key, source(["other", key])]);
  supplyChecks({ ...index, checks: adjusted });
  assert.equal(verify(receipt), "false");
  supplyChecks(index);
  originalFile("IM_QA_RISK_044", ["other"]);
  inspect(64);
  originalFile("IM_QA_RISK_044", ["risk", round]);
  const event = join(results, transfer[0].key + ".json"), good = load(event);
  for (const role of ["旧版/0.4.3", "旧版/mac-arm64/0.4.4", ...["mac-x64", "win-x64"].map(p => "同头/" + p + "/" + sha + "/test-build")]) {
    put(event, { ...good, details: { ...good.details, 角色: role } });
    inspect(64);
  }
  for (const state of ["skip", "blocked"]) {
    const { details: _, ...rest } = good;
    put(event, { ...rest, state, reason: "fixture" });
    inspect(64);
  }
  put(event, { ...good, details: { ...good.details, 实见1: "实测|" + decision + "|reused" } });
  inspect(64);
  rmSync(event);
  inspect(64);
  put(event, good);
  for (const row of [windows[0], intel[0]]) cli(64, "record", dir, row.key, "pass");
  const saved = join(dir, "run.json");
  const { scope044: _, ...bare } = meta;
  put(saved, bare);
  inspect(64);
  put(saved, meta);
  assert.deepEqual(JSON.parse(inspect(5)).regression, regression);
  supply({ ...plan, risk: digest("replacement") });
  inspect(64);
  rmSync(file);
  inspect(64);
  delete env.IM_QA_SCOPE_044;
  delete env.IM_QA_SCOPE_044_SHA256;
  cli(64, ...base);
  cli(0, "invalidate", dir, transfer[0].key, "synthetic failure");
  const withdrawal = JSON.parse(inspect(1)).regression;
  assert.equal(withdrawal.result, "fail");
  assert.equal(withdrawal.unverified, regression.unverified);
});

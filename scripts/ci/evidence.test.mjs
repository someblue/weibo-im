import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collect, project } from "../delivery/github.mjs";
import { refresh, daily } from "../delivery/manager.mjs";
import { initial } from "../delivery/store.mjs";
import { verifiedCI } from "./evidence.mjs";
import { proof } from "./local-exchange.mjs";

const green = { status: "completed", conclusion: "success" };
const repository = { id: project };
const timing = { started_at: "2026-01-01T00:00:01Z", completed_at: "2026-01-01T00:01:00Z" };
const step = name => ({ name, ...green, ...timing });

function fixture(t) {
  const cwd = process.cwd(), root = mkdtempSync(join(tmpdir(), "ci-evidence-"));
  process.chdir(root);
  t.after(() => { process.chdir(cwd); rmSync(root, { recursive: true, force: true }); });
  const git = (...args) => execFileSync("git", ["-c", "user.name=CI", "-c", "user.email=ci@users.noreply.github.com",
    ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  git("init", "-q", "-b", "main");
  let serial = 0;
  const commit = (file, body = String(++serial)) => {
    writeFileSync(file, body);
    git("add", "-A");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  const base = commit("pnpm-lock.yaml", "v1");
  const middle = commit("README.md");
  const tip = commit("AGENTS.md");
  let main = tip;
  const runs = [], checks = [], prs = [];
  const jobs = new Map();
  function run(head, mode, before, pr) {
    const id = ++serial, app = mode === "app";
    const r = { id, ...green, run_attempt: 1, run_started_at: timing.started_at, updated_at: timing.completed_at,
      head_sha: head, head_branch: pr?.head.ref ?? "main",
      event: pr ? "pull_request" : "push", repository, head_repository: repository, pull_requests: pr ? [pr] : [],
      check_suite_id: 500 + id, workflow_id: app ? 437099187 : 454912425,
      path: ".github/workflows/" + (app ? "ci" : "backup-exchange") + ".yml" };
    runs.push(r);
    const job = (name, label, steps) => {
      const j = { id: ++serial, name, labels: [label], steps: steps.map(step), ...green, ...timing,
        runner_id: id, created_at: timing.started_at,
        run_id: id, run_attempt: 1, head_sha: head };
      if (pr) checks.push({ ...green, id: j.id, name, head_sha: head, check_suite: { id: r.check_suite_id }, app: { id: 15368 } });
      return j;
    };
    const ubuntu = "ubuntu-latest", windows = "windows-2022";
    const produce = ["Test migrations", "Export archive", "Upload archive"];
    const consume = ["Restore from Mac", "Restore from Windows"];
    const native = app ? [] : mode === "local" ? [
      job("windows", windows, ["Test migrations (Windows x64)", ...produce.slice(1)]),
      job("windows-self", windows, ["Download Windows archive", consume[1]]),
    ] : mode === "docs" ? ["windows", "windows-self"].map(n => job(n, ubuntu, ["Exempt Windows exchange"])) :
      mode === "light" ? ["windows", "mac", "restore-windows", "windows-self"].map(n =>
      job(n, ubuntu, ["Exempt native exchange"])) : [
      job("windows", windows, produce), job("mac", "macos-latest", [...produce, consume[1], "Verify Mac download", consume[0]]),
      job("restore-windows", windows, [consume[0]]), job("windows-self", windows, [consume[1]]),
    ];
    jobs.set(id, app ? [job("app", ubuntu, ["Check " + (pr?.merge_commit_sha ?? head)])] : [
      job("scope", ubuntu, ["Scope " + before + " " + (pr?.merge_commit_sha ?? head)]), ...native,
    ]);
    return r;
  }
  const anchor = run(base, "full", "0".repeat(40));
  const exempt = run(middle, "light", base);
  const last = run(tip, "light", middle);
  run(tip, "app");
  function api(path) {
    if (path.startsWith("/git/")) return { object: { sha: main } };
    if (path.startsWith("/actions/runs?")) return { total_count: runs.length, workflow_runs: structuredClone(runs) };
    if (path.startsWith("/actions/runs/")) {
      const [, id, attempt] = /runs\/(\d+)\/attempts\/(\d+)\/jobs/.exec(path);
      assert.equal(Number(attempt), runs.find(r => r.id === Number(id)).run_attempt);
      const list = jobs.get(Number(id));
      return { total_count: list.length, jobs: list };
    }
    if (path.startsWith("/pulls?")) return [structuredClone(prs)];
    if (path.startsWith("/issues?")) return [prs.map(p => ({ number: p.number, title: "PR",
      state: "open", comments: 0, pull_request: { merged_at: null } }))];
    if (path.startsWith("/commits/")) return [{ total_count: checks.length, check_runs: checks }];
    return [[]];
  }
  const state = initial();
  const read = () => refresh(collect(api), { commits: [tip], included: new Set() }, state);
  return { anchor, exempt, last, tip, middle, base, git, commit, checks, runs, jobs, prs, run, read, api,
    advance: revision => { main = revision; } };
}

test("collect + assess preserve a prior blocker until verified recovery and bind every attempt", t => {
  const { anchor, exempt, read, jobs } = fixture(t);
  anchor.conclusion = "failure";
  assert.match(read().release, /核实当前主干 CI/);
  anchor.status = "queued";
  anchor.conclusion = null;
  assert.match(read().release, /核实当前主干 CI/);
  Object.assign(anchor, green);
  const report = read();
  assert.doesNotMatch(report.release, /核实当前主干 CI/);
  assert.deepEqual(report.ci[1].inherited.map(r => r.id), [exempt.id, anchor.id]);
  assert.match(daily(report, [], {}), /互通免跑，沿用/);
  anchor.run_attempt++;
  assert.match(read().release, /核实当前主干 CI/);
  for (const j of jobs.get(anchor.id)) j.run_attempt++;
  const recovered = read();
  assert.doesNotMatch(recovered.release, /核实当前主干 CI/);
  assert.notEqual(report.round, recovered.round);
  anchor.run_attempt++;
  for (const j of jobs.get(anchor.id)) j.run_attempt++;
  assert.notEqual(read().round, recovered.round);
  exempt.conclusion = "failure";
  assert.match(read().release, /核实当前主干 CI/);
});

test("reject missing history, workflow substitution and partial or mixed-direction jobs", t => {
  const { anchor, last, jobs, runs, read, api } = fixture(t);
  const missing = () => assert.match(read().release, /核实当前主干 CI/);
  const replace = (obj, key, value) => {
    const old = obj[key];
    obj[key] = value;
    missing();
    obj[key] = old;
  };
  replace(anchor, "workflow_id", 99);
  replace(anchor, "repository", { id: 99 });
  replace(anchor, "path", ".github/workflows/fake.yml");
  replace(anchor, "event", "workflow_dispatch");
  replace(anchor, "run_attempt", undefined);
  const [, producer, mac, restore, self] = jobs.get(anchor.id);
  replace(mac, "labels", ["ubuntu-latest"]);
  replace(restore, "name", "mac");
  replace(producer, "head_sha", last.head_sha);
  for (const name of ["Verify Mac download", "Restore from Mac", "Restore from Windows"]) {
    replace(mac, "steps", mac.steps.filter(s => s.name !== name));
    const step = mac.steps.find(s => s.name === name);
    replace(step, "conclusion", "failure");
    replace(step, "conclusion", "skipped");
  }
  replace(restore, "steps", restore.steps.slice(1));
  replace(restore, "run_id", 1);
  replace(self, "steps", []);
  replace(jobs.get(last.id)[2], "steps", []);
  let seen = 0;
  assert.throws(() => collect(path => {
    if (path.startsWith("/actions/runs?") && ++seen === 2) anchor.run_attempt++;
    return api(path);
  }));
  runs.splice(0, 1);
  missing();
});

test("a green light PR is bound to its original head, merge, app, suite and current full base", t => {
  const { tip, middle, run, commit, git, prs, checks, read, anchor, jobs } = fixture(t);
  git("switch", "-qc", "docs");
  const head = commit("README.md");
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "merge", head);
  const pr = { number: 7, state: "open", merged_at: null, merge_commit_sha: git("rev-parse", "HEAD"),
    head: { sha: head, repo: repository, ref: "docs" }, base: { sha: tip, ref: "main", repo: repository } };
  prs.push(pr);
  const app = run(head, "app", tip, structuredClone(pr));
  const exchange = run(head, "light", tip, structuredClone(pr));
  const ok = () => verifiedCI(read().followup[0].ci, head);
  assert.equal(ok(), true);
  for (const [obj, key, value] of [
    [jobs.get(app.id)[0].steps[0], "name", "Check " + head],
    [checks[0].app, "id", 999], [checks[1].check_suite, "id", 888],
    [pr.base, "sha", middle], [pr, "merge_commit_sha", head],
    [exchange.pull_requests[0].base, "sha", middle], [exchange.pull_requests[0].head, "sha", tip],
    [anchor, "conclusion", "failure"],
  ]) {
    const old = obj[key];
    obj[key] = value;
    assert.equal(ok(), false, key);
    obj[key] = old;
  }
  checks.pop();
  assert.equal(ok(), false);
});

// Synthetic operator receipts exercise collection in a disposable repository.
// These fixtures never execute platform code or stand in for real acceptance.
function receipts(t, tested, app, backup) {
  const home = mkdtempSync(join(tmpdir(), "proof "));
  const prior = process.env.IM_BACKUP_EVIDENCE;
  process.env.IM_BACKUP_EVIDENCE = home;
  t.after(() => {
    if (prior === undefined) delete process.env.IM_BACKUP_EVIDENCE;
    else process.env.IM_BACKUP_EVIDENCE = prior;
    rmSync(home, { recursive: true, force: true });
  });
  const cli = (...args) => execFileSync(process.execPath,
    [fileURLToPath(new URL("local-exchange.mjs", import.meta.url)), ...args], { stdio: "pipe" });
  const pair = [app.id + ".1", backup.id + ".1"];
  cli("begin", home, tested, ...pair, new Date(Date.now() + 3600000).toISOString());
  const batch = join(home, [tested, ...pair].join("-"));
  const sha = value => createHash("sha256").update(value).digest("hex");
  const digest = value => sha(JSON.stringify(value));
  const plan = JSON.parse(readFileSync(join(batch, "plan.json")));
  const start = plan.start, end = start;
  const exchange = { names: [2, "fb0b1d3197e9e37d04a4484192c3b9611839077615068795ee3caaf8692d03c6"], start, end };
  const migration = { names: [38, "3e2bfaae21d8c0804a990a7e400152a8effc8152a05f022b748ae582bc8d7029"], start, end };
  const exports = {};
  for (const os of ["darwin", "win32"]) {
    mkdirSync(join(batch, os));
    const files = ["plain.zip", "encrypted.zip"].map(name => {
      const bytes = os + name;
      writeFileSync(join(batch, os, name), bytes);
      return { name, bytes: bytes.length, sha256: sha(bytes) };
    });
    exports[os] = { os, arch: "arm64", release: "test", machine: os === "win32" ? "unknown" : "arm64",
      windows: os === "win32" ? "ARM64" : undefined, node: "22.20.0", plan: digest(plan),
      migration, export: exchange, self: exchange, files };
    writeFileSync(join(batch, os, "export.json"), JSON.stringify(exports[os]));
  }
  for (const [os, source] of [["darwin", "win32"], ["win32", "darwin"]]) {
    const out = exports[os];
    const incoming = { source, receiver: digest(out), sender: digest(exports[source]), restore: exchange };
    writeFileSync(join(batch, os, "import.json"), JSON.stringify(incoming));
    if (os === "win32") {
      assert.throws(() => cli("verify", batch, "0".repeat(64)));
      cli("verify", batch, digest({ out, incoming }));
    }
  }
  return batch;
}

test("new full evidence can establish a baseline after red, then light pushes inherit it", t => {
  const { anchor, tip, read, run, advance, commit, jobs } = fixture(t);
  anchor.conclusion = "failure";
  assert.equal(verifiedCI(read().ci, tip), false);
  const next = commit("package.json");
  advance(next);
  const app = run(next, "app"), backup = run(next, "local", tip);
  const ok = () => { const r = read(); return verifiedCI(r.ci, r.main); };
  assert.equal(ok(), false, "green Windows alone");
  const batch = receipts(t, next, app, backup);
  const full = read();
  assert.equal(verifiedCI(full.ci, next), true);
  const expired = structuredClone(full.ci);
  expired[1].local.until = Date.now() - 1;
  assert.equal(verifiedCI(expired, next), false);
  assert.equal(anchor.conclusion, "failure");
  assert.equal(full.ci[1].mode, "local");
  assert.deepEqual(full.ci[1].inherited, []);
  const docs = commit("README.md");
  advance(docs);
  run(docs, "app");
  run(docs, "docs", next);
  assert.equal(ok(), true);
  for (const [file, change] of [
    ["plan.json", r => r.until = 1], ["plan.json", r => r.tree = "1".repeat(40)],
    ["plan.json", r => r.backup += "0"], ["win32/import.json", r => r.source = "win32"],
    ["darwin/import.json", r => delete r.restore], ["win32/export.json", r => r.arch = "x64"],
    ["darwin/export.json", r => r.self.names[0] = 1], ["verified.json", r => r.peer = r.local],
  ]) {
    const path = join(batch, file), before = readFileSync(path), value = JSON.parse(before);
    change(value);
    writeFileSync(path, JSON.stringify(value));
    assert.equal(ok(), false, file);
    writeFileSync(path, before);
  }
  for (const r of [app, backup]) {
    r.run_attempt++;
    for (const j of jobs.get(r.id)) j.run_attempt++;
    assert.equal(ok(), false, "new attempt");
    r.run_attempt--;
    for (const j of jobs.get(r.id)) j.run_attempt--;
  }
  assert.equal(ok(), true);
  rmSync(join(batch, "darwin/encrypted.zip"));
  assert.equal(ok(), false, "missing archive");
});

test("a local PR needs the tested merge with both current parents, matching suites and all Windows steps", t => {
  const { tip, git, commit, run, prs, read, checks, jobs, anchor } = fixture(t);
  anchor.conclusion = "failure";
  git("switch", "-qc", "change");
  const head = commit("backup.ts");
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "merge", head);
  const tested = git("rev-parse", "HEAD");
  const pr = { number: 8, state: "open", merged_at: null, merge_commit_sha: tested,
    head: { sha: head, repo: repository, ref: "change" }, base: { sha: tip, ref: "main", repo: repository } };
  prs.push(pr);
  const app = run(head, "app", tip, structuredClone(pr));
  const backup = run(head, "local", tip, structuredClone(pr));
  const ok = () => verifiedCI(read().followup[0].ci, head);
  assert.equal(ok(), false);
  receipts(t, tested, app, backup);
  assert.equal(ok(), true);
  const target = { tested, app: app.id + ".1", backup: backup.id + ".1" };
  assert.throws(() => proof(process.env.IM_BACKUP_EVIDENCE, target, [head, tip]));
  assert.throws(() => proof(process.env.IM_BACKUP_EVIDENCE, target, [tip, tested]));
  assert.equal(verifiedCI(read().ci, tip), false, "a PR cannot turn its base green");
  const [, prod, consumer] = jobs.get(backup.id);
  for (const [obj, key, value] of [
    [pr.base, "sha", head], [pr, "merge_commit_sha", head], [pr.head, "repo", { id: 99 }],
    [checks[0].app, "id", 99], [checks[2].check_suite, "id", 99], [prod, "steps", prod.steps.slice(1)],
    [jobs.get(app.id)[0], "runner_id", 0], [prod, "created_at", "2026-01-01T00:02:00Z"], [consumer, "runner_id", 0],
    [prod.steps[0], "started_at", "2026-01-01T00:00:00Z"], [backup, "updated_at", timing.started_at],
    [consumer, "steps", consumer.steps.slice(1)], [consumer, "steps", consumer.steps.slice(0, 1)],
    [consumer, "labels", ["macos-latest"]], [backup, "conclusion", "failure"],
  ]) {
    const old = obj[key];
    obj[key] = value;
    assert.equal(ok(), false, key);
    obj[key] = old;
  }
});

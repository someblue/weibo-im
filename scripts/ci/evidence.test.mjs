import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collect, project } from "../delivery/github.mjs";
import { refresh, daily } from "../delivery/manager.mjs";
import { initial } from "../delivery/store.mjs";
import { exchangeSteps, verifiedCI } from "./evidence.mjs";
import { proof } from "./local-exchange.mjs";

const green = { status: "completed", conclusion: "success" };
const repository = { id: project, fork: false };
const timing = { started_at: "2026-01-01T00:00:01Z", completed_at: "2026-01-01T00:01:00Z" };
const step = name => ({ name, ...green, ...timing });
const original = "old\n2\n3\n4\n5\n6\nend\n";
const fixed = "new\n2\n3\n4\n5\n6\nchanged\n";

function alreadyLanded() {
  mkdirSync("scripts/ci", { recursive: true });
  writeFileSync("scripts/ci/landed.test.mjs", "fixed");
  writeFileSync("shared.sh", fixed);
  chmodSync("shared.sh", 0o755);
}

function fixture(t, overlap = false) {
  const cwd = process.cwd(), root = mkdtempSync(join(tmpdir(), "ci-evidence-"));
  process.chdir(root);
  t.after(() => { process.chdir(cwd); rmSync(root, { recursive: true, force: true }); });
  const git = (...args) => execFileSync("git", ["-c", "user.name=CI", "-c", "user.email=ci@users.noreply.github.com",
    ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  git("init", "-q", "-b", "main");
  mkdirSync(".github/workflows", { recursive: true });
  for (const name of ["ci.yml", "backup-exchange.yml"]) {
    const file = ".github/workflows/" + name;
    writeFileSync(file, readFileSync(new URL("../../" + file, import.meta.url)));
  }
  const home = mkdtempSync(join(tmpdir(), "proof "));
  const prior = process.env.IM_BACKUP_EVIDENCE;
  process.env.IM_BACKUP_EVIDENCE = home;
  t.after(() => {
    if (prior === undefined) delete process.env.IM_BACKUP_EVIDENCE;
    else process.env.IM_BACKUP_EVIDENCE = prior;
    rmSync(home, { recursive: true, force: true });
  });
  const record = (...args) => receipts(home, ...args);
  let serial = 0;
  const commit = (file, body = String(++serial)) => {
    writeFileSync(file, body);
    git("add", "-A");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  if (overlap) writeFileSync("shared.sh", original);
  const base = commit("pnpm-lock.yaml", "v1");
  const middle = commit("README.md");
  if (overlap) alreadyLanded();
  const tip = commit("AGENTS.md");
  let main = tip;
  const runs = [], checks = [], prs = [];
  const jobs = new Map();
  function run(head, mode, before, pr, light = false) {
    const id = ++serial, app = mode === "app";
    const r = { id, ...green, run_attempt: 1, run_started_at: timing.started_at, updated_at: timing.completed_at,
      head_sha: head, head_commit: { id: head }, head_branch: pr?.head.ref ?? "main",
      name: app ? "Checks" : "Backup exchange",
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
    const tested = pr?.merge_commit_sha ?? head;
    jobs.set(id, app ? [
      job("app", ubuntu, ["Check " + tested, "Complete job"]),
      job("checks-scope", ubuntu, ["Classify " + (before ?? base) + " " + tested]),
      job("static", ubuntu, ["CI and regression tests", "Validate release notes",
        ...(light ? ["Offline release tests"] : ["Typecheck", "Run pnpm lint", "Run pnpm test"])]),
      ...(light ? [job("E2E exempt", ubuntu, ["Exempt browser tests"])] :
        [1, 2, 3, 4].map(n => job("E2E " + n + "/4", ubuntu,
          ["Playwright " + n + "/4", ...(n === 3 ? ["Isolated PERF-01"] : [])]))),
      job("windows-lib", ubuntu, ["Exempt Windows library tests"]),
    ] : [
      job("scope", ubuntu, ["Scope " + before + " " + (pr?.merge_commit_sha ?? head)]), ...native,
    ]);
    return r;
  }
  const anchor = run(base, "local", "0".repeat(40)), firstApp = run(base, "app");
  record(base, firstApp, anchor);
  const exempt = run(middle, "docs", base), middleApp = run(middle, "app");
  const last = run(tip, "docs", middle);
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
    record, firstApp, middleApp, advance: revision => { main = revision; } };
}

test("collect + assess preserve a prior blocker until verified recovery and bind every attempt", t => {
  const { anchor, exempt, read, jobs, base, record, firstApp, middleApp } = fixture(t);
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
  assert.match(read().release, /核实当前主干 CI/);
  record(base, firstApp, anchor);
  const recovered = read();
  assert.doesNotMatch(recovered.release, /核实当前主干 CI/);
  assert.notEqual(report.round, recovered.round);
  anchor.run_attempt++;
  for (const j of jobs.get(anchor.id)) j.run_attempt++;
  record(base, firstApp, anchor);
  assert.notEqual(read().round, recovered.round);
  middleApp.conclusion = "failure";
  assert.match(read().release, /核实当前主干 CI/);
  Object.assign(middleApp, green);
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
  const [, producer, self] = jobs.get(anchor.id);
  replace(producer, "labels", ["ubuntu-latest"]);
  replace(self, "name", "windows");
  replace(producer, "head_sha", last.head_sha);
  replace(self, "run_id", 1);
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
  const head = commit("CHANGELOG.md");
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "merge", head);
  const pr = { number: 7, state: "open", merged_at: null, merge_commit_sha: git("rev-parse", "HEAD"),
    head: { sha: head, repo: repository, ref: "docs" }, base: { sha: tip, ref: "main", repo: repository } };
  prs.push(pr);
  const app = run(head, "app", tip, structuredClone(pr), true);
  const exchange = run(head, "docs", tip, structuredClone(pr));
  const ok = () => verifiedCI(read().followup[0].ci, head);
  assert.equal(ok(), true);
  for (const [obj, key, value] of [
    [jobs.get(app.id)[0].steps[0], "name", "Check " + head],
    [jobs.get(app.id)[2].steps[2], "conclusion", "skipped"],
    [jobs.get(app.id)[3].steps[0], "conclusion", "skipped"],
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
function receipts(home, tested, app, backup) {
  const cli = (...args) => execFileSync(process.execPath,
    [fileURLToPath(new URL("local-exchange.mjs", import.meta.url)), ...args], { stdio: "pipe" });
  const pair = [app, backup].map(r => r.id + "." + r.run_attempt);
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
  const { anchor, tip, read, run, advance, commit, jobs, record } = fixture(t);
  anchor.conclusion = "failure";
  assert.equal(verifiedCI(read().ci, tip), false);
  const next = commit("package.json");
  advance(next);
  const app = run(next, "app"), backup = run(next, "local", tip);
  const ok = () => { const r = read(); return verifiedCI(r.ci, r.main); };
  assert.equal(ok(), false, "green Windows alone");
  const batch = record(next, app, backup);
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
  const { tip, git, commit, run, prs, read, checks, jobs, anchor, record } = fixture(t);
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
  record(tested, app, backup);
  assert.equal(ok(), true);
  const target = { tested, app: app.id + ".1", backup: backup.id + ".1" };
  assert.throws(() => proof(process.env.IM_BACKUP_EVIDENCE, target, [head, tip]));
  assert.throws(() => proof(process.env.IM_BACKUP_EVIDENCE, target, [tip, tested]));
  assert.equal(verifiedCI(read().ci, tip), false, "a PR cannot turn its base green");
  const [, prod, consumer] = jobs.get(backup.id);
  for (const [obj, key, value] of [
    [pr.base, "sha", head], [pr, "merge_commit_sha", head], [pr.head, "repo", { id: 99 }],
    [checks[0].app, "id", 99], [checks.find(c => c.name === "windows").check_suite, "id", 99], [prod, "steps", prod.steps.slice(1)],
    [jobs.get(app.id)[0], "runner_id", 0], [prod, "created_at", "2026-01-01T00:02:00Z"], [consumer, "runner_id", 0],
    [jobs.get(app.id)[0].steps[1], "conclusion", "skipped"], [jobs.get(app.id)[2], "steps", jobs.get(app.id)[2].steps.slice(0, 1)],
    [jobs.get(app.id)[6].steps[0], "conclusion", "skipped"],
    [jobs.get(app.id)[5].steps[1], "conclusion", "skipped"],
    [jobs.get(app.id)[4].steps[0], "conclusion", "skipped"], [jobs.get(app.id)[3], "name", "E2E 2/4"],
    [prod, "steps", [...prod.steps, { ...step("Post"), conclusion: "failure" }]],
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

// The event keeps the fork point. The tested commit was merged onto a newer main.
function forkPointPR(t, change, mode = "local", compose) {
  const f = fixture(t, true);
  const { git, base, commit, prs, run } = f;
  git("switch", "-qc", "candidate", base);
  if (change) change(f);
  else {
    alreadyLanded();
    commit("backup.ts");
  }
  const head = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "merge", head);
  const tree = git("rev-parse", "HEAD^{tree}");
  const tested = compose ? compose(f, head, tree) : git("rev-parse", "HEAD");
  const pr = { number: 12, state: "open", merged_at: null, merge_commit_sha: tested,
    head: { sha: head, repo: { ...repository }, ref: "candidate" }, base: { sha: base, ref: "main", repo: repository } };
  prs.push(pr);
  const app = run(head, "app", base, structuredClone(pr));
  const backup = run(head, mode, base, structuredClone(pr));
  const rows = () => f.read().followup[0].ci;
  return { ...f, app, backup, head, pr, tested, tree, rows, ok: () => verifiedCI(rows(), head) };
}

test("a src-tauri change needs a successful library test on Windows", t => {
  const { app, backup, jobs, record, tested, ok } = forkPointPR(t, ({ commit }) => {
    mkdirSync("src-tauri");
    commit("src-tauri/build.rs");
  });
  record(tested, app, backup);
  const windows = jobs.get(app.id).find(j => j.name === "windows-lib");
  assert.equal(ok(), false);
  windows.steps = [step("Windows cargo test --lib")];
  assert.equal(ok(), false);
  windows.labels = ["windows-latest"];
  assert.equal(ok(), true);
  windows.steps[0].conclusion = "skipped";
  assert.equal(ok(), false);
});

test("fork point: only the exact two-host receipt for the actual merge and both attempts can pass", t => {
  const { app, backup, base, tip, head, tested, tree, rows, ok, record, jobs, checks } = forkPointPR(t);
  const pending = rows();
  assert.equal(verifiedCI(pending, head), false);
  assert.deepEqual(pending.map(r => [r.ok, r.jobs]), [app, backup].map(r =>
    [r === app, jobs.get(r.id).map(j => j.id).sort((a, b) => a - b)]));
  assert.equal(pending[1].mode, "local");
  assert.equal(pending[1].before, base);
  assert(!pending[1].local);
  record(head, app, backup);
  assert.equal(ok(), false);
  const batch = record(tested, app, backup);
  checks.push({ ...green, name: "package", id: 901, head_sha: head, app: { id: 15368 }, check_suite: { id: 902 } });
  const full = rows();
  assert.equal(verifiedCI(full, head), true);
  for (const row of full) {
    assert.deepEqual([row.recordedBase, row.verifiedBase, row.merge, row.mergeTree], [base, tip, tested, tree]);
  }
  for (const key of ["recordedBase", "verifiedBase", "mergeTree", "merge"]) {
    const changed = structuredClone(full);
    delete changed[0][key];
    assert.equal(verifiedCI(changed, head), false, key);
  }
  for (const mutate of [r => r.local.until = 1, r => r.local.tree = head,
    r => r.before = tip, r => r.jobs.pop(), r => r.local.tested = head, r => r.local.app += "0"]) {
    const changed = structuredClone(full);
    mutate(changed[1]);
    assert.equal(verifiedCI(changed, head), false);
  }
  for (const run of [app, backup]) {
    run.run_attempt++;
    for (const j of jobs.get(run.id)) j.run_attempt++;
    assert.equal(ok(), false);
    run.run_attempt--;
    for (const j of jobs.get(run.id)) j.run_attempt--;
  }
  writeFileSync(join(batch, "win32/import.json"), "{}");
  assert.equal(ok(), false, "bad Windows receipt");
  rmSync(join(batch, "win32/import.json"));
  assert.equal(ok(), false);
});

test("fork point: reject ambiguous sources, mismatched markers, failed and substituted checks", t => {
  const { app, backup, tip, head, pr, jobs, checks, ok, record, tested, middle, base, advance } = forkPointPR(t);
  record(tested, app, backup);
  const [scope, producer] = jobs.get(backup.id);
  for (const [object, key, change] of [
    [pr.head.repo, "fork", true], [pr.head.repo, "id", 1], [pr.base, "sha", middle],
    [app.pull_requests[0].base, "sha", tip], [backup.pull_requests[0].base, "sha", tip],
    [app.pull_requests[0].head, "ref", "other"], [app.head_commit, "id", tip],
    [backup, "pull_requests", [pr, { ...pr, number: 31 }]], [scope.steps[0], "name", "Scope " + tip + " " + tested],
    [scope.steps[0], "name", "Scope " + base + " " + head], [producer, "runner_id", 0],
    [jobs.get(app.id)[0], "steps", [...jobs.get(app.id)[0].steps, step("Check " + head)]],
    [app, "conclusion", "failure"], [backup, "status", "queued"], [app, "workflow_id", 1],
    [checks[0].app, "id", 1], [checks.find(c => c.name === "windows").check_suite, "id", app.check_suite_id],
  ]) {
    const old = object[key];
    object[key] = change;
    assert.equal(ok(), false, key);
    object[key] = old;
  }
  for (const extra of [{ conclusion: "failure" }, { status: "queued" }, { name: " APP " },
    { check_suite: { id: app.check_suite_id } }]) {
    checks.push({ ...green, name: "package", id: 901, head_sha: head, app: { id: 15368 }, check_suite: { id: 902 }, ...extra });
    assert.equal(ok(), false);
    checks.pop();
  }
  for (const p of [pr, app.pull_requests[0], backup.pull_requests[0]]) p.base.sha = middle;
  scope.steps[0].name = "Scope " + middle + " " + tested;
  assert.equal(ok(), false, "consistent metadata but not the unique merge base");
  for (const p of [pr, app.pull_requests[0], backup.pull_requests[0]]) p.base.sha = base;
  scope.steps[0].name = "Scope " + base + " " + tested;
  assert.equal(ok(), true);
  advance(middle);
  assert.equal(ok(), false, "stale first parent");
});

test("fork point requires complete ancestry, even for a blob no longer in either tip", t => {
  const { base, app, backup, record, tested, git, ok } = forkPointPR(t);
  record(tested, app, backup);
  const blob = git("rev-parse", base + ":shared.sh");
  writeFileSync(".git/shallow", base + "\n");
  assert.equal(ok(), false);
  rmSync(".git/shallow");
  assert.equal(ok(), true);
  renameSync(join(".git/objects", blob.slice(0, 2), blob.slice(2)), ".git/omitted");
  assert.equal(ok(), false);
});

test("fork point: closing read includes the PR identity and both run associations", t => {
  const { app, backup, pr, api, tip } = forkPointPR(t);
  for (const [obj, key, value] of [[pr.head.repo, "fork", true], [pr, "merge_commit_sha", tip],
    [app.pull_requests[0].base, "sha", tip], [backup.pull_requests[0].head, "sha", tip],
    [backup, "run_attempt", 2], [app.head_commit, "id", tip]]) {
    const old = obj[key];
    assert.throws(() => collect(path => {
      if (path.startsWith("/tags")) obj[key] = value;
      return api(path);
    }), key);
    obj[key] = old;
  }
});

for (const [label, change, mode, compose] of [
  ["light matrix", undefined, "docs"],
  ["light paths with full jobs", f => f.commit("info.md")],
  ["effective scope light", f => { alreadyLanded(); f.commit("info.md"); }],
  ["active CI edit", f => f.commit(".github/other")],
  ["active helper edit", f => { alreadyLanded(); f.commit("scripts/ci/other.mjs"); }],
  ["already landed with a different mode", f => {
    writeFileSync("shared.sh", fixed);
    f.commit("backup.ts");
  }],
  ["already landed with different contents", f => {
    writeFileSync("shared.sh", original.replace("old", "new"));
    chmodSync("shared.sh", 0o755);
    f.commit("backup.ts");
  }],
  ["reversed parents", undefined, "local", (f, h, tree) => f.git("commit-tree", tree, "-p", h, "-p", f.tip, "-m", "wrong")],
  ["substituted blob at the right path", undefined, "local", (f, h) => {
    f.commit("backup.ts", "substituted");
    return f.git("commit-tree", "HEAD^{tree}", "-p", f.tip, "-p", h, "-m", "wrong");
  }],
]) {
  test("fork point rejects " + label + " even with a receipt", t => {
    const { tested, app, backup, record, ok } = forkPointPR(t, change, mode, compose);
    record(tested, app, backup);
    assert.equal(ok(), false);
  });
}

test("after cutover a PR, push or later exemption cannot claim the legacy five jobs", t => {
  const { tip, git, commit, run, prs, read, advance } = fixture(t);
  git("switch", "-qc", "impersonate");
  const head = commit("backup.ts");
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "merge", head);
  const tested = git("rev-parse", "HEAD");
  const pr = { number: 9, state: "open", merged_at: null, merge_commit_sha: tested,
    head: { sha: head, repo: repository, ref: "impersonate" }, base: { sha: tip, ref: "main", repo: repository } };
  prs.push(pr);
  run(head, "app", tip, pr);
  run(head, "full", tip, pr);
  const pull = verifiedCI(read().followup[0].ci, head);
  prs.pop();
  advance(tested);
  run(tested, "app");
  run(tested, "full", tip);
  const push = verifiedCI(read().ci, tested);
  const docs = commit("README.md");
  advance(docs);
  run(docs, "app");
  run(docs, "docs", tested);
  assert.deepEqual([pull, push, verifiedCI(read().ci, docs)], [false, false, false]);
});

test("a same-head packaging check or dispatch changing during collection invalidates the whole read", t => {
  const { tip, git, commit, run, prs, checks, api, read } = fixture(t);
  git("switch", "-qc", "docs");
  const head = commit("README.md");
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "merge", head);
  const pr = { number: 10, state: "open", merged_at: null, merge_commit_sha: git("rev-parse", "HEAD"),
    head: { sha: head, repo: repository, ref: "docs" }, base: { sha: tip, ref: "main", repo: repository } };
  prs.push(pr);
  run(head, "app", tip, pr);
  run(head, "docs", tip, pr);
  const extra = { ...green, id: 900, head_sha: head, name: "package", app: { id: 15368 }, check_suite: { id: 901 } };
  checks.push(extra);
  const other = Object.assign(run(head, "app"), { workflow_id: 911, path: ".github/workflows/windows.yml",
    event: "workflow_dispatch", check_suite_id: 901 });
  assert.equal(verifiedCI(read().followup[0].ci, head), true);
  for (const [object, key, value] of [[extra, "conclusion", "failure"], [extra, "status", "queued"],
    [extra, "id", 902], [extra.app, "id", 903], [extra.check_suite, "id", 904],
    [other, "conclusion", "failure"], [other, "run_attempt", 2], [pr.head, "repo", { id: 905 }]]) {
    const before = object[key];
    assert.throws(() => collect(path => {
      if (path.startsWith("/tags")) object[key] = value;
      return api(path);
    }), key);
    object[key] = before;
  }
});

test("historical matrix still requires all native directions", t => {
  const { run, tip, middle, jobs } = fixture(t);
  const old = run(tip, "full", middle);
  const list = jobs.get(old.id);
  const parse = () => exchangeSteps(new Map(list.map(j => [j.name, j])), tip, old);
  assert.equal(parse().mode, "full");
  for (const job of list.slice(1)) {
    const all = job.steps;
    for (const s of all) {
      job.steps = all.filter(item => item !== s);
      assert.equal(parse(), null);
      job.steps = all;
      for (const result of ["skipped", "failure"]) {
        s.conclusion = result;
        assert.equal(parse(), null);
      }
      s.conclusion = "success";
    }
  }
});

test("renamed commands in either workflow cannot attest the same step labels even with fresh local evidence", t => {
  const { tip, run, commit, record, advance, read } = fixture(t);
  for (const name of ["ci", "backup-exchange"]) {
    const file = ".github/workflows/" + name + ".yml";
    const previous = readFileSync(file);
    const next = commit(file, previous.toString().replace(/run: .+/, "run: echo ok"));
    advance(next);
    record(next, run(next, "app"), run(next, "local", tip));
    assert.equal(verifiedCI(read().ci, next), false, name);
    writeFileSync(file, previous);
  }
});

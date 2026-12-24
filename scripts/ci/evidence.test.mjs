import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collect, project } from "../delivery/github.mjs";
import { refresh, daily } from "../delivery/manager.mjs";
import { initial } from "../delivery/store.mjs";
import { verifiedCI } from "./evidence.mjs";

const green = { status: "completed", conclusion: "success" };
const repository = { id: project };
const step = name => ({ name, ...green });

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
  const runs = [], checks = [], prs = [];
  const jobs = new Map();
  function run(head, mode, before, pr) {
    const id = ++serial, app = mode === "app";
    const r = { id, ...green, run_attempt: 1, head_sha: head, head_branch: pr?.head.ref ?? "main",
      event: pr ? "pull_request" : "push", repository, head_repository: repository, pull_requests: pr ? [pr] : [],
      check_suite_id: 500 + id, workflow_id: app ? 437099187 : 454912425,
      path: ".github/workflows/" + (app ? "ci" : "backup-exchange") + ".yml" };
    runs.push(r);
    const job = (name, label, steps) => {
      const j = { id: ++serial, name, labels: [label], steps: steps.map(step), ...green,
        run_id: id, run_attempt: 1, head_sha: head };
      if (pr) checks.push({ ...green, id: j.id, name, head_sha: head, check_suite: { id: r.check_suite_id }, app: { id: 15368 } });
      return j;
    };
    const ubuntu = "ubuntu-latest", windows = "windows-2022";
    const produce = ["Test migrations", "Export archive", "Upload archive"];
    const consume = ["Restore from Mac", "Restore from Windows"];
    const native = app ? [] : mode === "light" ? ["windows", "mac", "restore-windows", "windows-self"].map(n =>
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
    if (path.startsWith("/git/")) return { object: { sha: tip } };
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
  return { anchor, exempt, last, tip, middle, base, git, commit, checks, runs, jobs, prs, run, read, api };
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

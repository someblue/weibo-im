import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { digest } from "../scripts/delivery/github.mjs";
import { freezeSheet, productCards } from "../scripts/delivery/decisions.mjs";
import { observe } from "../scripts/delivery/handoff.mjs";
import { initial } from "../scripts/delivery/store.mjs";
import { refresh } from "../scripts/delivery/manager.mjs";

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "delivery-local-"));
  const cwd = process.cwd();
  process.chdir(root);
  t.after(() => { process.chdir(cwd); rmSync(root, { recursive: true, force: true }); });
  const git = (...args) => execFileSync("git", ["-c", "user.name=Example", "-c",
    "user.email=example@users.noreply.github.com", "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
  git("init", "-q");
  mkdirSync("docs/product/research", { recursive: true });
  writeFileSync("docs/product/research/README.md",
    "| 1 · [#1 示例](https://github.com/example/project/issues/1) | 选项 | 代价 | 验收 |\n");
  const commit = label => {
    writeFileSync("docs/sample.md", label);
    git("add", "docs");
    git("commit", "-qm", label);
    return git("rev-parse", "HEAD");
  };
  const main = commit("initial");
  const candidate = commit("change #1");
  const fixed = commit("repair #1");
  const notes = [{ id: 2, updated_at: "2026-01-01T00:00:00Z", author_association: "OWNER",
    body: "IM-PLAN/1 extension\n范围：甲\n非目标：乙\n验收：丙\n场景：丁\n替代：戊\n风险：己" }];
  const state = initial();
  const data = { main, repository: "example/project", comments: new Map([[1, notes]]), commentCount: 1,
    records: [{ title: "[Feature] example", id: 100, number: 1, labels: [], state: "open" }],
    prs: [], ci: [], releases: [] };
  const run = (cmd, input) => refresh(data, { commits: [], included: new Set() }, state, cmd, input);
  const read = () => run("once");
  const approve = (version = 1) => {
    const report = read();
    const approved = run("decide", { source: "owner-session", event: digest(["approve", version]),
      key: report.issues[0].key, reply: "批准 #1" }).issues[0];
    notes.push({ ...notes.at(-1), id: 3 + version, body: "IM-DECISION/1 批准 " + approved.receipt });
    const i = read().issues[0];
    run("confirm", { key: i.key, receipt: i.receipt, scope: i.scope, issue: 1, comment: 3 + version, checked: true });
  };
  const order = (role, actor, revision) => {
    const input = { event: digest([role, actor, revision]), issue: 1, task: read().tasks[0].id, base: main,
      actor: digest(actor), role, paths: ["docs/sample.md"], resource: digest("slot"), checked: true, candidate: revision };
    return run("handoff", input).work.at(-1).order;
  };
  const result = (order, dispatch, outcome, revision) => ({
    event: digest([dispatch, outcome]), proof: digest(["proof", dispatch, outcome]), checked: true,
    actor: order.actor, id: order.id, dispatch, result: outcome, candidate: revision, unverified: 0,
  });
  const start = (role, actor, revision) => {
    const item = order(role, actor, revision);
    const event = result(item, actor, "running");
    assert.equal(run("receipt", event).tasks[0].dispatched, true);
    run("receipt", event);
    return (outcome, revision) => result(item, actor, outcome, revision);
  };
  return { main, state, data, read, approve, order, start, run, candidate, fixed };
}

test("local card revision, scoped execution, repair, independent checks and replay", t => {
  const { main, state, data, read, approve, order, start, run, candidate, fixed } = setup(t);
  const cards = productCards(main, "example/project");
  assert.equal(freezeSheet(state, read(), main, cards).rows[0].name, "示例");
  assert.throws(() => productCards(main, "other/project"));
  assert.throws(() => order("implement", "dev"));
  approve();
  const dev = start("implement", "dev");
  assert.throws(() => order("implement", "another"));
  assert.throws(() => run("receipt", dev("delivered", main)));
  run("receipt", dev("delivered", candidate));
  assert.throws(() => order("audit", "dev", candidate));
  const audit = start("audit", "auditor", candidate);
  assert.throws(() => run("receipt", audit("pass", fixed)));
  run("receipt", audit("fail", candidate));
  assert.equal(read().work[0].phase, "repair");
  run("receipt", dev("delivered", candidate));
  assert.equal(read().work[0].phase, "repair");
  const repair = start("repair", "fixer", candidate);
  run("receipt", repair("delivered", fixed));
  const repeat = start("audit", "recheck", fixed);
  run("receipt", repeat("pass", fixed));
  assert.throws(() => order("regression", "recheck", fixed));
  const qa = start("regression", "tester", fixed);
  assert.throws(() => run("receipt", qa("pass", fixed)));
  assert.equal(run("receipt", { ...qa("pass", fixed), real: true }).work[0].phase, "review-pr");
  data.comments.set(20, []);
  data.prs.push({ number: 20, body: "Refs #1", head: { sha: fixed }, base: { ref: "main" },
    state: "open", followup: { number: 20, checks: [], reviews: [] } });
  assert.equal(read().tasks[0].state, "待核对 PR");
  Object.assign(data.prs[0], { state: "closed", merged_at: "2026-01-02T00:00:00Z", merge_commit_sha: fixed });
  const scope = read().acceptance[0];
  const check = { id: scope.id, round: scope.round, candidate: fixed, real: true, unverified: 0, checked: true,
    actor: digest("dev"), implementers: [digest("fixer")], proof: digest("acceptance"), result: "pass" };
  assert.throws(() => run("accept", check));
  check.actor = digest("qa");
  assert.throws(() => run("accept", check));
  check.implementers.push(digest("dev"));
  assert.throws(() => run("accept", { ...check, proof: repeat("pass", fixed).proof }));
  run("accept", check);
  data.comments.get(20).push({ id: 19, body: "收到", updated_at: "2026-01-02T02:00:00Z" });
  assert.equal(read().acceptance[0].state, "该范围已验");
  assert.equal(read().acceptance.length, 1);
  const notes = data.comments.get(1);
  notes.push({ ...notes[0], id: 10, body: notes[0].body + "新范围", updated_at: "2026-01-03T00:00:00Z" });
  approve(2);
  assert.ok(order("implement", "next"));
  assert.deepEqual(read().work[0].merged, [fixed]);
  assert.equal(read().tasks[0].work, read().work[1].id);
  assert.equal(read().acceptance[0].state, "该范围已验");
  const other = { ...data.prs[0], number: 21, body: "Closes #1", head: { sha: main }, merge_commit_sha: main };
  data.prs.push(other);
  data.comments.set(21, []);
  const conflict = read().acceptance[1];
  assert.equal(conflict.execution.pending, true);
  assert.throws(() => run("accept", { ...check, id: conflict.id, candidate: main, round: conflict.round, proof: digest("mismatch") }));
});

test("only verified PR heads stop blocking unrelated work and partial deliveries stay scoped", t => {
  const { data, read, run, approve, order, candidate, fixed } = setup(t);
  approve();
  data.records.push({ number: 2, id: 102, state: "open", title: "[Bug] other", labels: [] });
  data.comments.set(2, []);
  for (const n of [8, 9]) {
    data.comments.set(n, []);
    data.prs.push({ number: n, body: "Refs #2", base: { ref: "main" }, head: { sha: n === 8 ? candidate : fixed },
      state: "open", followup: { number: n, checks: [], reviews: [] } });
  }
  const check = { source: "manager", checked: true, pr: 8, head: candidate, issues: [],
    kind: "infrastructure", proof: digest("checked diff") };
  const verify = input => run("verify-pr", input);
  assert.deepEqual(read().unlinked, [8, 9]);
  for (const bad of [{ source: "github" }, { pr: 9 }, { head: fixed }, { checked: false }, { issues: [2] }]) {
    assert.throws(() => verify({ ...check, ...bad }));
  }
  verify(check);
  assert.equal(verify(check).prChecks.length, 1);
  assert.deepEqual(read().unlinked, [9]);
  assert.throws(() => order("implement", "dev"));
  const patch = { ...check, kind: "partial", pr: 9, head: fixed, issues: [2], proof: digest("patch diff") };
  assert.throws(() => verify({ ...patch, issues: [1] }));
  assert.deepEqual(verify(patch).unlinked, []);
  assert.deepEqual(read().issues[1].links.map(l => l.direct), [false, true]);
  assert.equal(read().issues[1].links[1].partial, true);
  data.prs[0].head.sha = fixed;
  assert.deepEqual(read().unlinked, [8]);
  data.prs[0].head.sha = candidate;
  assert.deepEqual(read().unlinked, [8]);
  assert.throws(() => verify(check));
  verify({ ...check, proof: digest("rechecked") });
  assert.ok(order("implement", "dev"));
  data.prs[1].body += " changed";
  assert.deepEqual(read().unlinked, [9]);
  assert.equal(read().issues[1].links[1].direct, false);
});

test("a revoked order remains stopped even when a late running fact arrives", t => {
  const { approve, order, read, run } = setup(t);
  approve();
  const item = order("implement", "dev");
  run("decide", { source: "owner-session", key: read().issues[0].key, reply: "拒绝 #1", event: digest("stop") });
  const late = { actor: item.actor, id: item.id, dispatch: "old", event: digest(1), proof: digest(2),
    checked: true, result: "running" };
  assert.match(run("receipt", late).tasks[0].state, /拒绝.*停工/);
  assert.equal(read().tasks[0].dispatched, false);
  assert.throws(() => run("receipt", { ...late, event: digest(3), proof: digest(4), result: "delivered" }));
  assert.throws(() => order("implement", "dev"));
  run("receipt", { ...late, event: digest(5), proof: digest(6), result: "stopped" });
  assert.equal(read().tasks[0].state, "拒绝");
});

test("historical failed work is not duplicated and can only resume on the matching recorded execution", t => {
  const { state, data, read, run, candidate, fixed } = setup(t);
  read();
  const record = { source: "manager-history", result: "fail", issues: [1], tickets: [900],
    implementation: "example-dev", audit: "example-audit", repair: "example-repair", candidate };
  const id = observe(state, record).work[0].id;
  assert.equal(observe(state, record).work[0].history.length, 3);
  assert.equal(read().tasks[0].dispatched, true);
  data.comments.set(8, []);
  data.prs.push({ number: 8, body: "Refs #1", base: { ref: "main" }, head: { sha: fixed },
    state: "open", followup: { number: 8, checks: [], reviews: [] } });
  assert.match(read().tasks[0].state, /核实修复交付/);
  assert.equal(read().work[0].candidate, candidate);
  const event = { id, event: digest(1), actor: digest("fixer"), originalActor: digest("dev"),
    dispatch: "unrelated", checked: true, proof: digest("proof"), result: "delivered", candidate: fixed };
  assert.throws(() => run("receipt", event));
  run("receipt", { ...event, dispatch: record.repair });
  assert.equal(read().work[0].phase, "audit");
  assert.equal(observe(state, record).work[0].candidate, fixed);
});

test("a matching incident invalidates a cached candidate immediately and follows only the recorded repair", t => {
  const { state, data, candidate, fixed } = setup(t);
  data.main = candidate;
  data.ci = [
    { workflow: "ci", head: candidate, id: 1, attempt: 1, ok: true },
    { workflow: "backup-exchange", mode: "full", head: candidate, id: 2, attempt: 1, ok: true },
  ];
  data.comments.set(8, []);
  data.prs.push({ number: 8, body: "Closes #1", head: { sha: candidate }, base: { ref: "main" },
    state: "closed", merged_at: "2026-01-02T00:00:00Z", merge_commit_sha: candidate });
  // This fixture isolates actor checks. Real on-disk reconciliation is in the QA suite.
  const run = (cmd, input) => refresh(data, { commits: [candidate], included: new Set(),
    groups: [{ kind: "product", pr: 8, head: candidate, merge: candidate, commits: [candidate] }] },
  state, cmd, input, (_, __, ___, proof) => [digest(["event", proof])]);
  const { id, round } = run("once").acceptance[0];
  const implementers = [digest("dev")];
  const acceptance = { id, round, candidate, result: "pass", unverified: 0, checked: true,
    real: true, actor: digest("qa"), proof: digest("check"), implementers };
  run("accept", acceptance);
  const report = kind => ({ candidate, actor: digest(kind), proof: digest([kind]), kind,
    unverified: 0, result: "pass" });
  const review = () => ({ candidate, round: state.round, changes: state.report.changes, compatible: true,
    implementers, audit: report("integration"), regression: report("real") });
  assert.throws(() => run("review", { ...review(), audit: { ...report("integration"), proof: acceptance.proof } }));
  assert.match(run("review", { ...review(), implementers: [digest("other")] }).release, /待验/);
  const fresh = review();
  fresh.audit.proof = digest("new audit");
  fresh.regression.proof = digest("new regression");
  const accepted = run("review", fresh);
  assert.match(accepted.release, /Minor/);
  assert.ok(!state.report.check && !state.report.review);
  // A pre-upgrade cached action must not grant an unrelated incident an old recommendation.
  const cached = structuredClone(state);
  cached.report = structuredClone(accepted);
  const other = execFileSync("git", ["-c", "user.name=Example", "-c", "user.email=example@users.noreply.github.com",
    "commit-tree", "HEAD^{tree}", "-m", "other #9"], { encoding: "utf8" }).trim();
  cached.report.issues.push({ number: 9, links: [] });
  for (let i = 0; i < 2; i++) {
    const result = observe(cached, { source: "manager-history", result: "fail", issues: [9], tickets: [90],
      implementation: "other-dev", audit: "other-audit", repair: "other-repair", candidate: other });
    assert.ok(!result.check && !result.review?.bump && !cached.report.review?.bump);
    assert.doesNotMatch(result.release, /Minor/);
  }
  const record = { source: "manager-history", result: "fail", issues: [1], tickets: [900],
    implementation: "example-dev", audit: "example-audit", repair: "example-repair", candidate };
  assert.match(observe(state, record).release, /待验/);
  assert.equal(state.report.review, null);
  const next = { ...record, candidate: fixed, implementation: record.repair, audit: "second", repair: "third" };
  assert.throws(() => observe(state, { ...next, implementation: "other" }));
  observe(state, next);
  observe(state, record);
  observe(state, next);
  assert.equal(state.report.work[0].history.length, 6);
  assert.equal(state.report.work[0].candidate, fixed);
  assert.equal(state.report.acceptance[0].execution.pending, true);
  assert.match(run("review", fresh).release, /待验/);
});

test("closed scope results do not cross candidates or revive stale passing evidence", t => {
  const { data, read, run, candidate, fixed } = setup(t);
  data.records[0].state = "closed";
  data.comments.set(2, []);
  data.prs.push({ number: 2, body: "Closes #1", head: { sha: candidate }, base: { ref: "main" },
    state: "closed", merged_at: "2026-01-02T00:00:00Z", merge_commit_sha: fixed });
  const { id, round } = read().acceptance[0];
  const event = { id, round, candidate: fixed, checked: true, result: "pass", unverified: 0, real: true,
    proof: digest("proof"), actor: digest("qa"), implementers: [digest("dev")] };
  assert.throws(() => run("accept", { ...event, candidate }));
  const accepted = run("accept", event).acceptance[0];
  assert.equal(accepted.state, "该范围已验");
  const failure = { ...event, round: accepted.round, result: "fail", proof: digest("new") };
  run("accept", failure);
  assert.equal(run("accept", event).acceptance[0].state, "该范围失败待验");
  run("accept", { ...event, round: read().acceptance[0].round, proof: digest("fresh") });
  assert.equal(run("accept", failure).acceptance[0].state, "该范围已验");
  assert.throws(() => run("accept", { ...failure, proof: digest("outdated") }));
  assert.equal(read().acceptance[0].state, "该范围已验");
});

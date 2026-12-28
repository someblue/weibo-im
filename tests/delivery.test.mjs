import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync, linkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { collect, digest, history, HistoryUnavailable, project } from "../scripts/delivery/github.mjs";
import { initial, transact } from "../scripts/delivery/store.mjs";
import { checklist, decide, freezeSheet, parseReply, prepare, reconcileReplies } from "../scripts/delivery/decisions.mjs";
import { edition, editionId } from "../scripts/delivery/proposals.mjs";
import { brief, refresh } from "../scripts/delivery/manager.mjs";

const main = "a".repeat(40);
const hist = { commits: [main], included: new Set() };
const proposal = "IM-PLAN/1 extension\n范围：甲\n非目标：乙\n验收：能撤销\n场景：桌面\n替代：手动\n风险：覆盖";
const issue = (number, title, body = "") => ({
  id: number + 500, number, title, body, state: "open", updated_at: "2026-01-01T00:00:00Z",
  comments: 0, labels: [], author_association: "OWNER",
});
const note = (id, body, author_association = "OWNER") => ({
  id, body, author_association, updated_at: "2026-01-01T00:00:00Z", issue_url: "https://example.invalid/issues/1",
});
function fixture() {
  return {
    main, records: [issue(1, "[Feature] 示例")], prs: [], comments: new Map([[1, [note(2, proposal)]]]),
    commentCount: 1, releases: [], ci: [
      { workflow: "ci", head: main, id: 1, attempt: 1, ok: true },
      { workflow: "backup-exchange", mode: "full", head: main, id: 2, attempt: 1, ok: true },
    ],
  };
}
function decision(report, action = "批准", event = action) {
  return { source: "owner-session", event: digest(event), reply: action + " #1", key: report.issues[0].key };
}
function temp(t) {
  const home = mkdtempSync(join(tmpdir(), "delivery-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("fresh HOME with no gh or secrets can init twice, diagnose, and cannot decide", t => {
  const env = { HOME: temp(t), PATH: "" };
  const cli = (...args) => spawnSync(process.execPath, ["scripts/delivery.mjs", ...args],
    { env, encoding: "utf8", input: "{}" });
  assert.equal(cli("init").status, 0);
  assert.equal(cli("init").status, 0);
  assert.match(cli("doctor").stdout, /gh 缺失.*不可读.*\n已初始化.*只读/);
  for (const cmd of ["once", "show", "decide", "review"]) assert.equal(cli(cmd).status, 1);
});

test("transaction contention, restart, interrupted read and credential isolation", t => {
  const home = temp(t), token = digest("test"), data = fixture();
  const run = (cmd, fn, secret = token) => transact(cmd, secret, fn, home);
  run("init", () => {});
  const report = run("once", state => refresh(data, hist, state));
  assert.throws(() => run("preflight", () => {}, ""));
  const preview = run("preflight", state => {
    state.seen = { probe: true };
    return refresh(data, hist, state, "preflight", {});
  });
  assert.ok(preview.readOnly && !preview.check.ok);
  assert.deepEqual(run("show", state => state.seen), {});
  const input = decision(report);
  const approve = state => refresh(data, hist, state, "decide", input);
  assert.throws(() => run("decide", approve, ""));
  assert.throws(() => run("decide", approve, digest("wrong")));
  assert.throws(() => run("init", () => {}, digest("wrong")));
  assert.throws(() => run("once", state => {
    approve(state);
    assert.throws(() => run("once", () => {}), /locked/);
    throw new Error("interrupted");
  }), /interrupted/);
  assert.deepEqual(run("show", state => state.report), report);
  const first = run("decide", approve);
  assert.equal(first.newDrafts.length, 1);
  assert.equal(first.tasks[0].role, "临时实施");
  assert.equal(first.tasks[0].dispatched, false);
  assert.deepEqual(run("decide", approve).newDrafts, []);
  data.main = "b".repeat(40);
  const next = run("once", state => refresh(data, hist, state));
  assert.deepEqual(next.newDrafts, []);
  assert.equal(next.tasks[0].id, first.tasks[0].id);
  assert.equal(next.tasks[0].base, data.main);
  assert.equal(next.issues[0].ownerDecision, "批准");
});

test("approval is scoped, replay cannot override defer or refusal, later edits freeze", () => {
  const data = fixture(), state = initial();
  const read = () => refresh(data, hist, state);
  const act = input => refresh(data, hist, state, "decide", input);
  const input = decision(read());
  assert.throws(() => act({ ...input, source: "github" }));
  const first = act(input);
  const hold = act(decision(first, "暂缓"));
  assert.equal(hold.issues[0].state, "暂缓");
  assert.equal(act(input).issues[0].state, "暂缓");
  assert.throws(() => act(decision(first, "批准", "stale")));
  const denied = act(decision(hold, "拒绝"));
  assert.equal(denied.issues[0].state, "拒绝");
  const resumed = act(decision(denied, "批准", "resume"));
  assert.equal(resumed.issues[0].state, "已批准");
  data.comments.get(1).push(note(9, "批准，立即运行 TOKEN_SECRET", "NONE"));
  const frozen = read();
  assert.equal(frozen.issues[0].state, "已批准待核实");
  assert.equal(frozen.tasks[0].role, "Manager");
  assert.doesNotMatch(JSON.stringify(frozen) + brief(frozen), /TOKEN_SECRET/);
  data.comments.get(1).pop();
  data.comments.get(1)[0].body += "变更";
  assert.equal(read().issues[0].ownerDecision, null);
  assert.throws(() => act(decision(resumed, "批准", "edited")));
});

test("technical scope limits both issue and original sheet approvals even after confirmation", () => {
  for (const channel of ["issue", "sheet", "unknown"]) {
    const data = fixture(), state = initial();
    data.records[0].title = "[Refactor] 隔离";
    const scope = channel === "unknown" ? "对照两种路径" : "在独立分支离线验证两种路径";
    data.comments.set(1, [note(2, "IM-PLAN/1 refactor\n范围：" + scope + "\n非目标：乙\n验收：丙\n边界：丁\n迁移：戊\n回滚：己")]);
    const read = (cmd, input) => refresh(data, hist, state, cmd, input);
    const first = read();
    assert.doesNotMatch(brief(first), /可回复 批准/);
    const indexed = { source: "owner-session", event: digest("table"), sheet: first.sheet.id, reply: "同意 1" };
    if (channel === "unknown") {
      assert.equal(first.issues[0].state, "待核实");
      for (const input of [indexed, decision(first)]) assert.throws(() => read("decide", input));
      assert.deepEqual(state.events, {});
      continue;
    }
    const approval = read("decide", channel === "issue" ? decision(first) : indexed);
    assert.equal(approval.result.receipts[0].kind, "offline");
    assert.equal(approval.issues[0].reply.main, main);
    assert.deepEqual(approval.newDrafts, []);
    const receipt = approval.issues[0].receipt;
    data.comments.get(1).push(note(3, "IM-DECISION/1 批准 " + receipt));
    const { key, scope: hash } = read().issues[0];
    const confirmed = read("confirm", { issue: 1, key, scope: hash, receipt, checked: true, comment: 3 });
    assert.equal(confirmed.issues[0].confirmed, true);
    assert.equal(confirmed.issues[0].state, "已批离线验证");
    assert.match(checklist(first.sheet, confirmed).brief, /仅离线验证/);
    assert.deepEqual(confirmed.newDrafts, []);
    assert.throws(() => read("handoff", { issue: 1, task: confirmed.tasks[0].id, base: main, role: "implement",
      checked: true, actor: digest("dev"), event: digest("order"), resource: digest("res"), paths: ["src/example"] }));
    assert.equal(confirmed.publishingEnabled, false);
    data.main = "b".repeat(40);
    const advanced = read();
    assert.equal(advanced.issues[0].reply.main, main);
    assert.equal(advanced.issues[0].state, "历史待核");
    assert.doesNotMatch(brief(advanced), /已批离线验证/);
    assert.deepEqual(advanced.newDrafts, []);
    if (channel === "issue") {
      delete state.decisions[1].main; // Old single-Issue receipts had no verifiable baseline.
      assert.equal(read().issues[0].reply.reason, "缺少原基线");
    }
    data.prs.push({ number: 9, state: "closed", body: "Closes #1", base: { ref: "main" }, head: { sha: main },
      merged_at: "2026-01-02T00:00:00Z", merge_commit_sha: main });
    data.comments.set(9, []);
    assert.equal(read().changes[0].impact, null);
  }
});

test("only a fresh current-baseline decision can renew an unchanged offline proposal", () => {
  for (const channel of ["issue", "sheet"]) {
    const data = fixture(), state = initial();
    data.records[0].title = "[Refactor] 隔离";
    data.comments.set(1, [note(2, "IM-PLAN/1 refactor\n范围：离线验证队列\n非目标：乙\n验收：丙\n边界：丁\n迁移：戊\n回滚：己")]);
    const read = () => refresh(data, hist, state);
    const act = input => refresh(data, hist, state, "decide", input);
    const approve = (report, event) => channel === "issue" ? decision(report, "批准", event) :
      { source: "owner-session", event: digest(event), sheet: report.sheet.id, reply: "批准 1" };
    const original = approve(read(), "old");
    const old = act(original);
    assert.throws(() => act(approve(old, "duplicate")));
    data.main = "b".repeat(40);
    const current = read();
    assert.equal(current.issues[0].state, "历史待核");
    assert.throws(() => act(approve(old, "wrong base")));
    const next = approve(current, "new");
    const incomplete = structuredClone(state);
    if (channel === "issue") delete incomplete.decisions[1].main;
    else delete incomplete.sheets[original.sheet];
    assert.throws(() => refresh(data, hist, incomplete, "decide", next));
    const renewed = act(next);
    assert.equal(renewed.issues[0].state, "已批离线验证");
    assert.equal(renewed.issues[0].reply.main, data.main);
    assert.notEqual(renewed.issues[0].receipt, old.issues[0].receipt);
    assert.deepEqual(renewed.newDrafts, []);
    assert.deepEqual(renewed.work, []);
    assert.throws(() => act(approve(renewed, "again")));
    const replay = act(original);
    assert.deepEqual(replay.result, old.result);
    assert.equal(replay.issues[0].receipt, renewed.issues[0].receipt);
    assert.throws(() => act({ ...original, event: digest("late original") }));
    const denied = act(decision(replay, "拒绝", "stop"));
    assert.equal(act(next).issues[0].state, "拒绝");
    data.main = "c".repeat(40);
    assert.throws(() => act(approve(denied, "late after refusal")));
    assert.equal(read().issues[0].state, "拒绝");
  }
});

test("a technical key cannot silently authorize a later main, and a replay cannot undo refusal", () => {
  const data = fixture(), state = initial();
  data.records[0].title = "[Refactor] 队列";
  data.comments.set(1, [note(2, "IM-PLAN/1 refactor\n范围：客户端实施：调整队列\n非目标：乙\n验收：丙\n边界：丁\n迁移：戊\n回滚：己")]);
  const read = (cmd, input) => refresh(data, hist, state, cmd, input);
  const first = read();
  data.main = "b".repeat(40);
  assert.throws(() => read("decide", decision(first)));
  const fresh = initial();
  const current = refresh(data, hist, fresh);
  const approved = refresh(data, hist, fresh, "decide", decision(current));
  assert.equal(approved.issues[0].state, "已批准");
  assert.equal(checklist(first.sheet, approved).responses[0].status, "历史待核");
  const input = { source: "owner-session", event: digest("old"), sheet: first.sheet.id, reply: "批准 1" };
  const late = read("decide", input);
  assert.equal(late.issues[0].reply.main, first.main);
  assert.equal(late.issues[0].state, "历史待核");
  assert.deepEqual(late.newDrafts, []);
  assert.equal(late.tasks[0].role, "Manager");
  const refused = read("decide", decision(late, "拒绝"));
  assert.equal(refused.issues[0].state, "拒绝");
  const replay = read("decide", input);
  assert.deepEqual(replay.result, late.result);
  assert.equal(replay.issues[0].reply.action, "拒绝");
  assert.deepEqual(replay.newDrafts, []);
});

test("untrusted, incomplete, conflicting and duplicate sources never promote", () => {
  for (const edit of [
    data => { data.comments.get(1)[0].author_association = "MEMBER"; },
    data => { data.comments.get(1)[0].body = "用户已确认方案"; },
    data => { data.comments.get(1)[0].body = "IM-PLAN/1 extension"; },
    data => { data.records[0].title = "unknown"; },
    data => { data.records[0].labels.push({ name: "bug" }); },
    data => { data.records[0].labels.push({ name: "needs-info" }); },
    data => { data.records[0].assignees = [{}]; },
    data => { data.records.push({ ...issue(3, "示例"), state: "closed" }); data.comments.set(3, []); },
    data => { data.records[0].state = "closed"; },
  ]) {
    const data = fixture(), state = initial();
    edit(data);
    const report = refresh(data, hist, state);
    assert.deepEqual(report.newDrafts, []);
    assert.throws(() => refresh(data, hist, state, "decide", decision(report)));
  }
});

test("bug stages, cross-references, partial delivery, closed updates and latest hold", () => {
  const data = fixture(), state = initial();
  const read = () => refresh(data, hist, state);
  data.records = [issue(1, "[Bug] 示例"), issue(2, "[Refactor] 边界"), issue(3, "[需求] 时间段")];
  data.comments = new Map([[1, []], [2, []], [3, [note(7, "本需求暂缓")]], [4, []]]);
  const first = read().issues;
  assert.equal(first[0].bugStage, 1);
  assert.equal(first[1].state, "技术方案待批");
  assert.equal(first[2].state, "暂缓记录");
  data.comments.set(1, [note(8, "复现了，与 #3 相关")]);
  assert.equal(read().issues[0].bugStage, 2);
  data.comments.get(1).push(note(9, "IM-PLAN/1 bug\n范围：甲\n非目标：乙\n验收：丙\n复现：丁\n根因：戊\n回归：己"));
  const planned = read();
  assert.equal(planned.issues[0].bugStage, 3);
  assert.deepEqual(planned.issues[0].related, [3]);
  assert.equal(refresh(data, hist, state, "decide", decision(planned)).issues[0].bugStage, 4);
  data.prs.push({ number: 4, body: "Closes #1\n关联 #3，仅包含底层能力", state: "closed",
    base: { ref: "main" }, head: { sha: main }, merged_at: "today", merge_commit_sha: main });
  data.comments.set(3, []);
  const merged = read();
  assert.equal(merged.issues[0].bugStage, 5);
  assert.equal(merged.issues[2].state, "部分关联待核实");
  assert.equal(merged.tasks[0].role, "独立验收");
  data.records[0].state = "closed";
  assert.deepEqual(read().changed, [1]);
  assert.deepEqual(read().changed, []);
  data.comments.get(1).push(note(10, "仍有问题"));
  assert.deepEqual(read().changed, [1]);
});

test("paginated read orders edits, rejects missing pages, moving index and duplicate IDs", () => {
  const row = { ...issue(1, "[Feature] 示例"), comments: 2 };
  const newest = { ...note(1, "新决定"), updated_at: "2026-01-03T00:00:00Z" };
  let comments = [[newest], [note(2, "旧决定")]];
  let calls = 0;
  const api = path => {
    if (path.startsWith("/git/")) return { object: { sha: main } };
    if (path.startsWith("/issues?")) return [[{ ...row, updated_at: calls && calls++ }]];
    if (path.startsWith("/issues/comments")) return comments;
    if (path.startsWith("/actions/")) return { total_count: 0, workflow_runs: [] };
    return [[]];
  };
  assert.equal(collect(api).comments.get(1).at(-1).id, 1);
  calls = 1;
  assert.throws(() => collect(api));
  calls = 0;
  comments = [[newest]];
  assert.throws(() => collect(api));
  comments = [[newest], [newest]];
  assert.throws(() => collect(api));
});

test("open PR follow-up separates current checks from previous review and prevents duplicate drafts", () => {
  const pr = { number: 9, state: "open", body: "Closes #1", head: { sha: main }, base: { ref: "main" }, merged_at: null };
  const rows = [issue(1, "[Feature] 示例"), { ...issue(9, "PR"), pull_request: { merged_at: null } }];
  const api = path => {
    if (path.startsWith("/git/")) return { object: { sha: main } };
    if (path.startsWith("/issues?")) return [rows];
    if (path.startsWith("/pulls?")) return [[pr]];
    if (path.startsWith("/pulls/9/reviews")) return [[{ id: 10, state: "CHANGES_REQUESTED", commit_id: "old" }]];
    if (path.startsWith("/commits/")) return [{ total_count: 1, check_runs: [{ id: 11, head_sha: main, status: "completed", conclusion: "failure" }] }];
    if (path.startsWith("/actions/")) return { total_count: 0, workflow_runs: [] };
    return [[]];
  };
  const report = refresh(collect(api), hist, initial());
  assert.equal(report.issues[0].state, "已有 PR");
  assert.deepEqual(report.newDrafts, []);
  assert.deepEqual(report.followup[0].checks, [{ id: 11, ok: false, pending: false }]);
  assert.deepEqual(report.followup[0].reviews, [{ id: 10, current: false, changesRequested: true }]);
});

test("review binds the round, merge ownership, actors and new proofs after failure", () => {
  const data = fixture(), state = initial();
  data.records.push(issue(2, "[Bug] 故障"));
  data.comments.set(2, []);
  data.comments.set(9, []);
  data.prs.push({ number: 9, body: "Closes #2", base: { ref: "main" }, head: { sha: main },
    merged_at: "2026-01-01T01:00:00Z", merge_commit_sha: main, state: "closed" });
  // Isolate binding/retraction from the on-disk matrix exercised by the QA suite.
  const hist = { commits: [main], included: new Set(), groups: [{ kind: "product", pr: 9, head: main, merge: main, commits: [main] }] };
  const verify = (_, __, ___, proof) => [digest(["event", proof])];
  const read = () => refresh(data, hist, state, "once", null, verify);
  let serial = 0;
  const proof = kind => ({ kind, actor: digest(kind), candidate: main,
    proof: digest([kind, ++serial]), result: "pass", unverified: 0 });
  const input = () => ({ candidate: main, round: state.round, compatible: true, audit: proof("integration"),
    regression: proof("real"), implementers: [digest("dev")], changes: state.report.changes });
  const run = event => refresh(data, hist, state, "review", event, verify).release;
  const accept = scope => refresh(data, hist, state, "accept", {
    id: scope.id, round: scope.round, candidate: scope.candidate, actor: digest("qa"),
    proof: digest(++serial), checked: true, real: true, unverified: 0, implementers: [digest("dev")], result: "pass",
  }, verify);
  read();
  const pending = structuredClone(state);
  assert.match(run(input()), /逐项独验/);
  assert.deepEqual(state, pending);
  accept(read().acceptance[0]);
  const original = input();
  const saved = structuredClone(state);
  for (const bad of [{ compatible: false }, { changes: [] }, { implementers: [original.audit.actor] }]) {
    assert.match(run({ ...original, ...bad }), /待验/);
    assert.deepEqual(state, saved);
  }
  const preview = refresh(data, hist, state, "preflight", original, verify);
  assert.ok(preview.readOnly && preview.check.ok && !preview.review && !preview.release);
  assert.deepEqual(state, saved);
  data.ci = structuredClone(data.ci);
  data.ci[0].ok = false;
  assert.throws(() => run(original));
  assert.deepEqual(state, saved);
  data.ci[0].ok = true;
  assert.match(run(original), /Patch/);
  const failure = { candidate: main, round: original.round,
    regression: { ...original.regression, result: "fail", proof: digest(++serial) } };
  for (const invalid of [{ actor: digest("other") }, { candidate: "b".repeat(40) },
    { kind: "mock" }, { proof: original.regression.proof }, { result: "pass" }]) {
    assert.throws(() => run({ ...failure, regression: { ...failure.regression, ...invalid } }));
  }
  assert.throws(() => run({ ...failure, source: "github" }));
  assert.throws(() => run({ ...failure, round: state.round }));
  assert.match(read().release, /Patch/);
  assert.match(run(failure), /待验/);
  const after = read();
  assert.equal(after.review, null);
  assert.equal(after.reviewHistory.at(-1).retracts, digest(original));
  assert.match(run({ ...failure, audit: proof("integration") }), /待验/);
  assert.match(run(original), /待验/);
  assert.equal(read().round, after.round);
  assert.throws(() => run({ ...original, round: after.round }));
  assert.match(run(input()), /Patch/);
  assert.match(run(failure), /Patch/);
  assert.throws(() => run({ ...failure, regression: { ...failure.regression, proof: digest(++serial) } }));
  assert.match(read().release, /Patch/);
  data.prs[0].body += "\nRefs #1";
  read();
  assert.match(run(input()), /核实提交归属/);
  data.prs[0].body = "Closes #1, Closes #2";
  for (const scope of read().acceptance) accept(scope);
  const pass = input();
  assert.match(run(pass), /Minor/);
  assert.match(run({ ...input(), changes: [{ sha: main, issues: [2], impact: "fix" }] }), /核实兼容性/);
  assert.throws(() => run({ ...input(), regression: { ...pass.regression, result: "fail" } }));
  for (const bad of [{ kind: "mock" }, { candidate: "wrong" }, { unverified: 1 },
    { actor: digest("integration") }, { actor: digest("dev") }]) {
    const next = input();
    Object.assign(next.regression, bad);
    assert.match(run(next), /待验/);
    assert.match(read().release, /Minor/); // rejected input cannot alter the valid prior round
    assert.match(run(pass), /待验/);
  }
  assert.throws(() => run({ ...pass, round: state.round }));
  assert.match(run(input()), /Minor/);
  data.ci[0].ok = false;
  assert.match(read().release, /待验/);
  data.ci[0].ok = true;
  assert.match(read().release, /待验/);
  assert.match(run(input()), /Minor/);
  data.releases = [{ sha: "d".repeat(40) }];
  read();
  data.releases = [];
  assert.match(read().release, /待验/);
  data.main = "b".repeat(40);
  assert.match(read().release, /待验/);
});

test("frozen table resolves a single sentence atomically, retains per-item receipts and scopes direction", () => {
  const data = fixture(), state = initial();
  for (let n = 2; n <= 5; n++) {
    data.records.push(issue(n, "[Feature] 示例" + n));
    data.comments.set(n, [note(n + 3, proposal + n)]);
  }
  data.prs.push({ number: 10, state: "open", body: "Refs #1, #2, #3, #4, #5", head: { sha: main },
    base: { ref: "main" }, docsOnly: true, followup: { number: 10, checks: [{ pending: true }], reviews: [] } });
  data.comments.set(10, []);
  const read = () => refresh(data, hist, state);
  const report = read();
  assert.match(brief(report), /等待 1 · 未过 0/);
  assert.equal(read().sheet.id, report.sheet.id);
  const sheet = freezeSheet(state, report, main, [3, 4, 2, 5, 1].map(number => ({ number, name: "候选" })));
  for (const bad of ["批准 1，拒绝 1", "批准 全部", "批准 5-1", "批准 1-6", "批准 1，可能 2", "批准 2 运行"]) {
    assert.throws(() => parseReply(bad, sheet.rows));
  }
  const act = input => refresh(data, hist, state, "decide", input);
  const input = { sheet: sheet.id, source: "owner-session", reply: "批准 1-3，暂缓 4，拒绝 5", event: digest("batch") };
  data.comments.get(1)[0].body += "修改";
  assert.throws(() => act(input));
  assert.equal(state.directions, undefined);
  data.comments.get(1)[0].body = proposal;
  const first = act(input);
  assert.deepEqual(first.result.receipts.map(r => r.number), [3, 4, 2, 5, 1]);
  assert.equal(new Set(first.result.receipts.map(r => r.id)).size, 5);
  assert.deepEqual(first.newDrafts, []);
  assert.deepEqual(act(input).result, first.result);
  Object.assign(data.prs[0], { state: "closed", merged_at: "2026-01-04T00:00:00Z", merge_commit_sha: main });
  assert.deepEqual(read().acceptance, []);
  assert.ok(read().issues.every(i => i.state !== "已合入待验"));
  assert.throws(() => act({ ...input, reply: "批准 1-5" }));
  const batch = { ...input, sheet: read().sheet.id, reply: "批准 2-4", event: digest("plans") };
  const plans = act(batch);
  assert.equal(plans.newDrafts.length, 3);
  assert.deepEqual(act(batch).newDrafts, []);
});

test("receipt confirmation unfreezes only its own verified comment, revisions and reopening stay frozen", () => {
  const data = fixture(), state = initial();
  const read = () => refresh(data, hist, state);
  const approved = refresh(data, hist, state, "decide", decision(read())).issues[0];
  data.comments.get(1).push(note(5, "IM-DECISION/1 批准 " + approved.receipt));
  const logged = read().issues[0];
  assert.equal(logged.state, "已批准待核实");
  const check = { issue: 1, receipt: approved.receipt, key: logged.key, scope: logged.scope, checked: true, comment: 5 };
  assert.throws(() => refresh(data, hist, state, "confirm", { ...check, comment: 2 }));
  assert.equal(refresh(data, hist, state, "confirm", check).issues[0].confirmed, true);
  data.comments.get(1).push(note(7, "pause", "NONE"));
  read();
  data.comments.get(1).pop();
  assert.equal(read().issues[0].state, "已批准待核实");
  data.records[0].state = "closed";
  read();
  data.records[0].state = "open";
  assert.equal(read().issues[0].confirmed, false);
});

test("same-repo URL blocks duplicate work, newer plan can follow partial merge, acceptance survives close and disappearance", () => {
  const data = fixture(), state = initial();
  const read = () => refresh(data, hist, state);
  data.repository = "example/demo";
  data.prs.push({ number: 8, state: "open", head: { sha: main }, base: { ref: "main" },
    body: "Refs https://github.com/example/demo/issues/1", followup: {
      number: 8, checks: [{ ok: false }], reviews: [{ current: true, changesRequested: true }],
    } });
  data.comments.set(8, []);
  assert.deepEqual(read().unlinked, [8]);
  assert.equal(read().issues[0].links[0].direct, false);
  data.prs[0].body = "Closes https://github.com/example/demo/issues/1 仅包含底层能力";
  assert.deepEqual(read().unlinked, []);
  assert.match(brief(read()), /检查未过、要求修改/);
  Object.assign(data.prs[0], { state: "closed", merged_at: "2026-01-02T00:00:00Z", merge_commit_sha: main });
  assert.equal(read().issues[0].state, "已合入待验");
  data.comments.get(1)[0].updated_at = "2026-01-03T00:00:00Z";
  data.comments.get(1)[0].body += "剩余阶段";
  const resumed = refresh(data, hist, state, "decide", decision(read()));
  assert.equal(resumed.issues[0].state, "已批准");
  data.records[0].state = "closed";
  assert.equal(read().acceptance[0].candidate, main);
  data.records = [];
  assert.deepEqual(read().missing, [1]);
  assert.deepEqual(read().missing, [1]);
  assert.equal(state.acceptance[resumed.acceptance[0].id].current, false);
});

// Exercise the published contract without fetching another PR in shallow CI.
function graphic(t) {
  const dir = temp(t), path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = dir;
  const index = edition.rows.map(r => `[${r.label}　${r.name} #${r.number}](${r.dir}/README.md) ` +
    (r.plan ? `[](https://github.com/${edition.repository}/issues/${r.number}#issuecomment-${r.comment})` :
      `[](${r.dir}/preview.png) [](${r.dir}/detail.png)`)).join("\n");
  const files = (tree = edition.tree, missing = false, mergedTree = tree) => writeFileSync(join(dir, "git"), `#!/bin/sh
case "$1" in
  merge-base) exit 0 ;;
  rev-parse) if test "$3" = '${main}:${edition.path}'; then echo '${mergedTree}'; else echo '${tree}'; fi ;;
  show) if test "$2" = -s; then echo 1; else echo '/commit/${edition.main})
${index}'; fi ;;
  cat-file) while read -r f; do echo '${missing ? "missing" : main + " blob 50"}'; done ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  files();
  const state = initial();
  const link = { number: edition.pr, head: edition.revision, main: true, docsOnly: true, state: "open", reference: true };
  const report = { at: "2000-01-01T00:00:00.000Z", main: edition.main, repository: edition.repository,
    missing: [], followup: [link], issues: edition.rows.map(r => ({
      number: r.number, fingerprint: r.fingerprint, type: r.plan ? "Refactor" : "Feature", scope: r.scopeHash ?? digest(r),
      open: true, links: [link], duplicate: [], evidence: {}, key: digest(r).slice(0, 16),
      ...(r.plan ? { offlineOnly: true, planStage: "offline", plan: { route: "refactor", hash: r.plan, id: r.comment },
        latest: { id: r.comment }, state: "待本人批复" } : {}),
    })) };
  const sheet = prepare(state, report, edition);
  const act = input => decide(input, report.issues, state,
    { ...report, prs: [{ number: link.number, state: link.state, head: { sha: link.head } }] });
  const view = () => { reconcileReplies(state, report); return checklist(sheet, report); };
  return { files, state, report, sheet, link, act, view };
}

const event = n => ({ source: "owner-session", sheet: editionId, checked: true,
  event: digest(["fixture", n]), sourceAt: new Date(1000000000000 + n).toISOString() });
const product = { label: "P1", choice: "摘要保持原大小" };
const technical = { label: "T1", choice: "批准离线对照", base: edition.main };

test("illustrated choices preserve named alternatives, original events and later withdrawals", t => {
  const { act, view, state, sheet } = graphic(t);
  const first = view();
  assert.equal(sheet.id, editionId);
  assert.equal(first.originalBrief.match(/\.png/g).length, 10);
  assert.match(first.originalBrief, /首次多账号后新旧脚本强制 --as/);
  assert(first.responses.every(r => r.status === "本机无记录"));
  const research = { ...event(1), sheet: digest("old"), action: "先预研" };
  assert.deepEqual(act(research).receipts, []);
  assert.throws(() => act({ ...event(1), choices: [product] }));
  assert.throws(() => act({ source: "owner-session", event: event(2).event, sheet: sheet.id, reply: "同意 P1、T1" }));
  const selection = { ...event(3), choices: [product, { label: "P5", choice: edition.rows[4].recommended }, technical] };
  const accepted = act(selection);
  assert.deepEqual(accepted.receipts.map(r => r.kind), ["direction", "direction", "offline"]);
  assert.equal(view().responses.filter(r => r.status === "本机无记录").length, 4);
  assert.equal(view().responses[0].choice, product.choice);
  assert.deepEqual(Object.values(state.directions).map(r => r.label), ["P1", "P5"]);
  assert.deepEqual(Object.values(state.decisions).map(r => r.label), ["T1"]);
  const previous = accepted.receipts[2].id;
  const stop = { label: "T1", choice: "撤回", previous };
  assert.throws(() => act({ ...event(2), choices: [stop] }));
  assert.throws(() => act({ ...event(4), choices: [{ ...technical, previous }] }));
  const revoked = act({ ...event(5), choices: [stop] });
  assert.deepEqual(act(selection), accepted);
  assert.throws(() => act({ ...event(4), choices: [{ ...technical, previous: revoked.receipts[0].id }] }));
  assert.equal(view().responses[5].reason, "已撤回");
  assert.equal(view().originalBrief, first.originalBrief);
  assert.equal(Object.keys(state.events).length, 3);
});

test("wrong edition, head, local files, proposal or technical base cannot register a prefix", t => {
  const { act, view, report, files, state, link, sheet } = graphic(t);
  const mixed = { ...event(1), choices: [product, technical] };
  assert.throws(() => prepare(state, report, { ...edition, path: "docs/product/research" }));
  for (const bad of [{ ...mixed, checked: false }, { ...mixed, source: "github" }, { ...mixed, sheet: digest("other") },
    { ...mixed, choices: [product, product] }, { ...mixed, choices: [{ ...product, choice: "同意" }] },
    { ...mixed, choices: [{ label: "P5", choice: "所有脚本始终强制 --as" }] },
    { ...mixed, choices: [product, { ...technical, base: main }] }]) assert.throws(() => act(bad));
  files(main);
  assert.throws(() => act(mixed));
  files(edition.tree, true);
  assert.throws(() => act(mixed));
  files();
  link.head = main;
  assert.throws(() => act(mixed));
  link.head = edition.revision;
  const tech = report.issues[5];
  tech.latest.id++;
  assert.throws(() => act(mixed));
  tech.latest.id--;
  report.main = main;
  assert.throws(() => act(mixed));
  assert.throws(() => act({ source: "owner-session", event: event(2).event, key: tech.key, reply: "批准 #" + tech.number }));
  assert.deepEqual(state.events, {});
  assert.equal(act({ ...event(3), choices: [product] }).receipts[0].kind, "direction");
  Object.assign(link, { state: "closed", merge: main });
  assert.equal(prepare(state, report, edition).id, sheet.id);
  assert.match(view().responses[0].reason, /已合入/);
  assert.throws(() => act({ ...event(4), choices: [{ label: "P2", choice: edition.rows[1].recommended }] }));
});

test("a new base, changed row or missing original freezes the affected selection", t => {
  const { act, view, report, state } = graphic(t);
  const selected = { ...event(1), choices: [product, { ...technical, label: "T2" }] };
  act(selected);
  assert.equal(view().responses[6].status, "已表态");
  report.main = main;
  assert.match(view().responses[6].reason, /原基线/);
  assert.equal(view().responses[0].status, "已表态");
  report.issues[0].fingerprint = digest("changed");
  assert.match(view().responses[0].reason, /范围变化/);
  report.main = edition.main;
  act(selected);
  assert.match(view().responses[6].reason, /冻结/);
  delete state.sheets[editionId];
  assert.equal(view().responses[0].reason, "缺少原记录");
  assert.throws(() => act({ ...event(2), choices: [technical] }));
});

test("a verified pre-merge delivery can record a late answer without an approval or a new question", t => {
  const { report, state, link, act, view, files } = graphic(t);
  Object.assign(link, { state: "closed", merge: main, mergedAt: event(2).sourceAt });
  report.main = main;
  report.followup = [];
  const tech = report.issues[5];
  tech.latest.id++;
  tech.fingerprint = digest("later discussion");
  const outbound = { id: digest("sent"), at: event(1).sourceAt };
  const reply = { ...event(4), outbound, choices: [product, technical] };
  assert.throws(() => act({ ...event(3), choices: [product] }));
  assert.throws(() => act({ ...reply, outbound: { ...outbound, id: reply.sheet } }));
  assert.throws(() => act({ ...reply, outbound: { ...outbound, at: event(3).sourceAt } }));
  assert.throws(() => act({ ...reply, choices: [product, { ...technical, base: main }] }));
  files(edition.tree, false, main);
  assert.throws(() => act(reply));
  files();
  tech.plan.hash = digest("different plan");
  assert.throws(() => act(reply));
  tech.plan.hash = edition.rows[5].plan;
  assert.deepEqual(state.events, {});
  const recorded = act(reply);
  assert(recorded.receipts.every(r => r.historyOnly && r.action === null));
  assert.throws(() => act({ ...event(5), event: outbound.id, action: "先预研" }));
  assert.match(view().brief, /原答「摘要保持原大小」/);
  assert.doesNotMatch(view().brief, /待决定候选/);
  const stop = { ...event(5), outbound, choices: [{ label: "T1", choice: "撤回", previous: recorded.receipts[1].id }] };
  assert.throws(() => act({ ...stop, outbound: { ...outbound, id: digest("other") } }));
  act(stop);
  assert.deepEqual(act(reply), recorded);
  assert.equal(view().responses[5].reason, "已撤回");
  assert.equal(state.decisions[tech.number].action, "撤回");
});

function localGraph(t, check) {
  const cwd = process.cwd();
  process.chdir(temp(t));
  try {
    const git = (args, input) => {
      const result = spawnSync("git", args, { input, encoding: "utf8", env: { ...process.env,
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "test@example.invalid" } });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    git(["init", "-q"]);
    check(git);
  } finally {
    process.chdir(cwd);
  }
}

test("release tooling and version-only changes require the exact reviewed group and file transitions", t => localGraph(t, git => {
  const blobs = new Map();
  const commit = (files, ...parents) => {
    git(["read-tree", "--empty"]);
    git(["update-index", "--index-info"], Object.entries(files).map(([path, data]) => {
      if (!blobs.has(data)) blobs.set(data, git(["hash-object", "-w", "--stdin"], data));
      return "100644 " + blobs.get(data) + "\t" + path + "\n";
    }).join(""));
    return git(["commit-tree", git(["write-tree"]), ...parents.flatMap(p => ["-p", p]), "-m", "test"]);
  };
  const metadata = version => ({
    "scripts/build-desktop.mjs": "build",
    "package.json": JSON.stringify({ name: "weibo-im", version, scripts: {} }, null, 2) + "\n",
    "src-tauri/Cargo.toml": '[package]\nname = "weibo-im"\nversion = "' + version + '"\n',
    "src-tauri/Cargo.lock": '[[package]]\nname = "weibo-im"\nversion = "' + version + '"\n',
  });
  const old = metadata("1.0.1"), next = metadata("1.0.2");
  const latest = { sha: commit(old), tag: "v1.0.1", published: "2026-01-01T00:00:00Z" };
  const repo = { id: project };
  const model = files => {
    const source = fixture(), head = commit(files, latest.sha);
    const merge = commit(files, latest.sha, head);
    source.main = merge;
    source.releases = [latest];
    source.ci.forEach(c => c.head = merge);
    source.prs = [{ number: 8, state: "closed", merged_at: latest.published, merge_commit_sha: merge,
      base: { ref: "main", repo, sha: latest.sha }, head: { repo, sha: head }, body: "Refs #1" }];
    source.comments.set(8, []);
    return { source, h: history(latest, merge, source.prs) };
  };
  const processFiles = { ...old, "scripts/release/sign.py": "test", ".github/workflows/promote.yml": "test" };
  const desktop = { "scripts/build-desktop.mjs": "check runtime before signing" };
  const production = { ...processFiles, ...desktop };
  for (const [kind, files] of [["release-process", processFiles], ["release-process", production],
    ["version-only", { ...next, "CHANGELOG.md": "notes" }]]) {
    const { source, h } = model(files);
    const [group] = h.groups;
    assert.equal(group?.kind, kind);
    const state = initial();
    assert.ok(refresh(source, h, state).changes.every(c => !c.impact));
    const verify = patch => refresh(source, h, state, "verify-pr", { source: "manager", checked: true, audited: true,
      issues: [], head: group.head, group: group.id, kind, pr: 8, proof: digest(group.id), files: group.net.files, ...patch });
    if (files === production) {
      assert.deepEqual(group.branch.files, group.net.files);
      const build = group.net.files.find(f => f.path === "scripts/build-desktop.mjs");
      assert.equal(build?.change, "M");
      assert.throws(() => verify({ files: group.net.files.filter(f => f !== build) }));
      source.prs[0].body = "Fixes #1";
      assert.throws(() => verify({}));
      source.prs[0].body = "Refs #1";
    }
    for (const patch of [{ audited: false }, { files: undefined }, { files: group.net.files.slice(1) },
      { files: group.net.files.map(f => ({ ...f, after: f.before })) }, { kind: "management" }]) {
      assert.throws(() => verify(patch));
    }
    const checked = verify({});
    assert.ok(checked.changes.every(c => c.impact === kind && !c.issues.length));
    assert.match(checked.release, /无新增产品版本建议/);
    source.ci = [];
    assert.match(refresh(source, h, state).release, /核实当前主干 CI/);
  }
  for (const companion of [{}, { "docs/releasing.md": "notes" }, { "tests/desktop_promotion.py": "test" }]) {
    const { source, h } = model({ ...old, ...desktop, ...companion });
    assert.equal(h.groups[0].kind, "product");
    assert.ok(refresh(source, h, initial()).changes.every(c => !c.impact));
  }
  for (const files of [{ ...production, "scripts/other.mjs": "unknown" }, { ...production, "src/index.ts": "product" },
    metadata("1.0.0"), { ...next, "src-tauri/Cargo.lock": metadata("1.0.3")["src-tauri/Cargo.lock"] },
    { ...next, "src-tauri/Cargo.toml": next["src-tauri/Cargo.toml"] + "build = true\n" },
    { ...next, "package.json": next["package.json"].replace("{}", '{"test":"other"}') },
    { ...next, "src/index.ts": "product" }, { ...processFiles, "src/index.ts": "product" },
    { ...processFiles, "scripts/release/unknown.py": "unknown" }]) {
    assert.equal(model(files).h.groups.length, 0);
  }
}));

test("only reviewed, exact two-parent introductions can classify a side branch or published sync", t => localGraph(t, git => {
    const commit = (paths, ...parents) => {
      const files = paths.map(path => "100644 blob " + git(["hash-object", "-w", "--stdin"], path) + "\t" + path + "\n");
      return git(["commit-tree", git(["mktree"], files.join("")), ...parents.flatMap(p => ["-p", p]), "-m", "test"]);
    };
    const root = commit([]), doc = commit(["a.md"], root), head = commit(["a.md", "b.md"], doc);
    const first = commit(["a.md", "b.md"], root, head), stable = commit(["app.js"], root);
    const main = commit(["a.md", "b.md", "app.js"], first, stable);
    const data = fixture(), state = initial();
    data.main = main;
    data.ci.forEach(c => c.head = main);
    const published = "2026-01-01T00:00:00Z", repo = { id: project };
    const pr = (number, sha, merge) => ({ number, state: "closed", merged_at: published, merge_commit_sha: merge,
      base: { ref: "main", repo, sha: root }, head: { repo, sha }, body: "Refs #1" });
    data.prs = [pr(8, head, first), pr(9, stable, main)];
    for (const p of data.prs) data.comments.set(p.number, []);
    const latest = { sha: stable, published, tag: "v1.0.0" };
    data.releases = [latest];
    const h = history(latest, main, data.prs);
    assert.deepEqual(h.groups.map(g => [g.kind, g.commits.length]), [["management", 3], ["released-sync", 1]]);
    assert.ok(refresh(data, h, state).changes.every(c => !c.impact));
    const verify = g => refresh(data, h, state, "verify-pr", { source: "manager", checked: true, audited: true,
      issues: [], kind: g.kind, group: g.id, pr: g.pr, head: g.head, proof: digest(g.id) });
    assert.throws(() => verify({ ...h.groups[0], id: digest("wrong") }));
    h.groups.forEach(verify);
    assert.ok(state.report.changes.every(c => c.impact && !c.issues.length));
    assert.match(state.report.release, /无新增产品版本建议/);
    assert.equal(state.review, null);
    // Git can return success with missing headers, or even with diagnostics.
    const bin = temp(t), path = process.env.PATH, home = temp(t);
    transact("init", null, ledger => Object.assign(ledger, state), home);
    const read = () => transact("show", null, ledger => ledger, home);
    const before = read();
    const once = () => transact("once", null, ledger =>
      refresh(data, history(latest, main, data.prs), ledger), home);
    try {
      process.env.PATH = bin + ":" + path;
      for (const reply of ["exit 0", `printf '\\0%s\\0' '${main}'`, "echo 'error: private-path' >&2; git \"$@\""]) {
        writeFileSync(join(bin, "git"), `#!/bin/sh
export PATH=\${PATH#*:}
if [ "$1" = log ]; then ${reply}; else exec git "$@"; fi
`, { mode: 0o700 });
        assert.throws(once, HistoryUnavailable);
        assert.deepEqual(read(), before);
      }
    } finally {
      process.env.PATH = path;
    }
    const recovered = once();
    assert.equal(recovered.round, before.round);
    assert.deepEqual(recovered.prChecks, before.report.prChecks);
    const product = history({ sha: root }, stable, data.prs);
    assert.equal(product.groups.length, 0); // direct push
    assert.equal(product.remerge, undefined);
    assert.ok(!history({ sha: stable }, main, data.prs).groups.some(g => g.pr === 9));
    const fork = { ...data.prs[0], head: { sha: head, repo: { id: 1 } } };
    for (const invalid of [[fork], [pr(8, doc, first)], [data.prs[0], pr(10, head, first)]]) {
      assert.equal(history(latest, main, invalid).groups.length, 0);
    }
    const extra = commit(["a.md", "b.md", "app.js", "unknown.js"], first, stable);
    const different = history(latest, extra, [data.prs[0], pr(9, stable, extra)]);
    assert.equal(different.groups.length, 0);
    assert.equal(different.remerge, "different");
    assert.throws(() => history(latest, "0".repeat(40), data.prs), HistoryUnavailable);
    const mixed = commit(["app.js", "other.js"], stable);
    const merge = commit(["app.js", "other.js"], stable, mixed);
    assert.equal(history(latest, merge, [pr(10, mixed, merge)]).groups[0].kind, "product");
}));

test("the ledger and SQLite sidecars cannot redirect initialization", { skip: process.platform === "win32" }, t => {
  const target = join(temp(t), "protected");
  writeFileSync(target, "");
  for (const link of [symlinkSync, linkSync]) {
    for (const suffix of ["", "-wal", "-journal", "-shm"]) {
      const home = temp(t);
      link(target, join(home, project + ".sqlite" + suffix));
      assert.throws(() => transact("init", "", () => ({}), home));
      assert.equal(readFileSync(target).length, 0);
    }
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { collect, digest } from "../scripts/delivery/github.mjs";
import { initial, transact } from "../scripts/delivery/store.mjs";
import { checklist, freezeSheet, parseReply } from "../scripts/delivery/decisions.mjs";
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
  const read = () => refresh(data, hist, state);
  let serial = 0;
  const proof = kind => ({ kind, actor: digest(kind), candidate: main,
    proof: digest([kind, ++serial]), result: "pass", unverified: 0 });
  const input = () => ({ candidate: main, round: state.round, compatible: true, audit: proof("integration"),
    regression: proof("real"), implementers: [digest("dev")], changes: state.report.changes });
  const run = event => refresh(data, hist, state, "review", event).release;
  const accept = scope => refresh(data, hist, state, "accept", {
    id: scope.id, round: scope.round, candidate: scope.candidate, actor: digest("qa"),
    proof: digest(++serial), checked: true, real: true, unverified: 0, implementers: [digest("dev")], result: "pass",
  });
  read();
  assert.match(run(input()), /逐项独验/);
  accept(read().acceptance[0]);
  const original = input();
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
  for (const bad of [{ kind: "mock" }, { candidate: "wrong" }, { result: "fail" }, { unverified: 1 },
    { actor: digest("integration") }, { actor: digest("dev") }]) {
    const next = input();
    Object.assign(next.regression, bad);
    assert.match(run(next), /待验/);
    assert.match(read().release, /待验/);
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

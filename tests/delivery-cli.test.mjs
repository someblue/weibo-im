import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { digest, project } from "../scripts/delivery/github.mjs";
import { parseReply } from "../scripts/delivery/decisions.mjs";
import { daily } from "../scripts/delivery/manager.mjs";

function fixture(t, combined = false) {
  const home = mkdtempSync(join(tmpdir(), "delivery-cli-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const script = (cmd, body) => writeFileSync(join(home, cmd), "#!" + process.execPath + "\n" + body, { mode: 0o700 });
  const cards = [3, 2].map((n, j) =>
    `| ${j + 1} · [#${n} 方向${n}](https://github.com/example/test/issues/${n}) | 范围 | 取舍 | 验收 |`);
  writeFileSync(join(home, "git"), `#!/bin/sh
case "$1" in
  rev-parse) echo false ;;
  log) if test -n "$INHERITED"; then echo inherited; else echo "$4"; fi ;;
  show) echo '${cards.join("\n")}' ;;
  *) echo https://github.com/example/test.git ;;
esac
`, { mode: 0o700 });
  const scope = combined ? "在独立分支离线验证两种路径" : "客户端实施：替换内部选择逻辑";
  const plan = "IM-PLAN/1 refactor\n范围：" + scope + "\n非目标：乙\n验收：丙\n边界：丁\n迁移：戊\n回滚：己";
  const row = { id: 100, number: 5, state: "open", title: "[Refactor] 示例", labels: [], comments: 1 };
  const comment = { id: 6, author_association: "OWNER", body: plan, issue_url: "/issues/5", updated_at: "2026-01-01T00:00:00Z" };
  const responses = {
    "": { id: project, default_branch: "main", full_name: "example/test" },
    "/git/ref/heads/main": { object: { sha: "f".repeat(40) } },
    "/issues": [[row]], "/issues/comments": [[comment]], "/actions/runs": { total_count: 0, workflow_runs: [] },
    "/pulls": [[]], "/tags": [[]], "/releases": [[]],
  };
  const revision = "a".repeat(40);
  if (combined) {
    responses["/issues"][0].push(...[2, 3].map(number => ({ ...row, number, id: number, title: "[Feature] " + number, comments: 0 })),
      { ...row, number: 8, id: 8, title: "[Refactor] 乙" },
      { ...row, number: 9, id: 9, comments: 0, pull_request: { merged_at: null } });
    responses["/issues/comments"][0].push({ ...comment, id: 10, issue_url: "/issues/8" });
    responses["/pulls"] = [[{ number: 9, state: "open", merged_at: null, head: { sha: revision }, base: { ref: "main" } }]];
    responses["/pulls/9/reviews"] = [[]];
    responses["/commits/" + revision + "/check-runs"] = [{ total_count: 0, check_runs: [] }];
    responses["/commits/" + "b".repeat(40) + "/check-runs"] = [{ total_count: 0, check_runs: [] }];
  }
  script("gh", [
    "const data=" + JSON.stringify(responses),
    'if(process.env.IM_MANAGER_TOKEN || !process.argv.includes("GET")) process.exit(1)',
    'const key=process.argv.at(-1).split("?")[0].slice("repos/example/test".length)',
    'if(process.env.OUTAGE && key==="/tags") process.exit(1)',
    'if(process.env.CHANGED_PR) data["/pulls"][0][0].head.sha="b".repeat(40)',
    'if(process.env.MERGED) {',
    '  const row=data["/issues"][0].at(-1), pr=data["/pulls"][0][0]',
    '  row.state=pr.state="closed"; row.pull_request.merged_at=pr.merged_at="2026-01-02T00:00:00Z"',
    '  pr.merge_commit_sha=data["/git/ref/heads/main"].object.sha',
    '}',
    'if(process.env.NEW_MAIN) data["/git/ref/heads/main"].object.sha="c".repeat(40)',
    'if(process.env.CHANGED_T) data["/issues/comments"][0][1].body+="更新"',
    'if(process.env.CHANGED_P) data["/issues"][0][1].body="更新"',
    'if(process.env.WITHDRAW) data["/issues/comments"][0][0].body="撤回提案"',
    'console.log(JSON.stringify(data[key]))',
  ].join("\n"));
  const env = { HOME: home, PATH: home, IM_MANAGER_TOKEN: digest("fake-env") };
  const cli = (cmd, input, extra = {}) => spawnSync(process.execPath, ["scripts/delivery.mjs", cmd, "--json"],
    { env: { ...env, ...extra }, encoding: "utf8", input: JSON.stringify(input ?? {}) });
  const result = (cmd, input, extra) => {
    const proc = cli(cmd, input, extra);
    assert.equal(proc.status, 0, proc.stderr);
    return JSON.parse(proc.stdout);
  };
  const summary = (extra = {}) => spawnSync(process.execPath, ["scripts/delivery.mjs", "once", "--daily"],
    { env: { ...env, ...extra, IM_MANAGER_TOKEN: "" }, encoding: "utf8" });
  return { cli, result, home, revision, summary };
}

function assertNoDailyDecision(text) {
  // The UTC hour in the heading looks like a T label. Keep checking the rest of the line.
  const timestamp = /^研发短报 · \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z · /;
  assert.doesNotMatch(text.replace(timestamp, ""), /批准|待本人批复|可回复|未送|事项变化|[PT]\d+/);
}

test("daily timestamps never hide proposal labels in the heading or body", () => {
  for (let hour = 0; hour < 24; hour++) {
    const heading = `研发短报 · 2026-12-24T${String(hour).padStart(2, "0")}:05:54.030Z · main cccccccccccc`;
    assertNoDailyDecision(heading);
    for (const leak of [" P2", "\n待核　T1", "\n同意P1–P5", "\nT2", " T10"]) {
      assert.throws(() => assertNoDailyDecision(heading + leak), { operator: "doesNotMatch" });
    }
  }
});

test("daily is a live, non-actionable view even after research merges or a proposal disappears", t => {
  const { cli, result, revision, summary } = fixture(t, true);
  assert.equal(cli("init").status, 0);
  const first = summary();
  assert.equal(first.status, 0);
  assert.match(first.stdout, /全量 4\/4 开放[\s\S]*本机无可核实记录[\s\S]*仅离线验证提案 #5、#8/);
  assert.match(first.stdout, /PR 检查 #9/);
  const input = { pr: 9, revision, technical: result("show").sheet.rows.map(row =>
    ({ number: row.number, plan: row.plan.hash, name: "验证" + row.number })) };
  const { sheet } = result("prepare", input);
  const event = { source: "owner-session", event: digest("partial"), sheet: sheet.id, reply: "同意 P2、T1" };
  const partial = result("decide", event);
  assert.doesNotMatch(daily(partial, [], { [sheet.id]: sheet }), /方向批准|离线验证批准/);
  const view = summary().stdout;
  assert.match(view, /产品方向待核 #3\n已表态.*仅离线验证批准 #5.*方向批准 #2/);
  assert.match(view, /仅离线验证提案 #8 ·/);
  const merged = { MERGED: "1", NEW_MAIN: "1" };
  const after = summary(merged);
  assert.equal(after.status, 0);
  assert.match(after.stdout, /仅限原基线.*研究版本变化或关闭/);
  assertNoDailyDecision(after.stdout);
  assert.equal(cli("prepare", input).status, 1);
  assert.equal(cli("decide", { ...event, event: digest("other"), reply: "同意 P1、T2" }, merged).status, 1);
  assert.deepEqual(result("decide", event, merged).result, partial.result);
  assert.deepEqual(result("sheet", { id: sheet.id }).decisions, [partial.result]);
  const changed = summary({ ...merged, CHANGED_P: "1", WITHDRAW: "1" });
  assert.match(changed.stdout, /提案撤回或缺失.*范围或方案变化/);
  const saved = result("show");
  const outage = summary({ OUTAGE: "1" });
  assert.equal(outage.status, 1);
  assert.equal(outage.stdout, "");
  assert.equal(result("show").at, saved.at);
  assert.deepEqual(saved.work, []);
  assert.equal(result("sheet", {}).sheets.filter(s => s.kind === "combined").length, 1);

  const empty = fixture(t);
  assert.equal(empty.cli("init", {}, { IM_MANAGER_TOKEN: "" }).status, 0);
  assert.match(empty.summary({ WITHDRAW: "1" }).stdout, /补核技术方案 #5/);
  assert.deepEqual(empty.result("show").sheet.rows, []);
});

test("isolated CLI round trip with read-only GitHub double and real process restarts", t => {
  const { cli, result } = fixture(t);
  assert.equal(cli("init").status, 0);
  const initial = result("once");
  assert.equal(initial.issues[0].state, "待本人批复");
  const before = result("show");
  const preview = cli("preflight", {});
  assert.equal(preview.status, 2);
  assert.equal(JSON.parse(preview.stdout).readOnly, true);
  assert.deepEqual(result("show"), before);
  assert.deepEqual(result("sheet", { id: initial.sheet.id }).sheet, initial.sheet);
  assert.equal(result("sheet", {}).sheets.length, 1);
  const approval = { source: "owner-session", event: digest("approve"), reply: "批准 #5", key: initial.issues[0].key };
  assert.equal(cli("decide", approval, { IM_MANAGER_TOKEN: "" }).status, 1);
  const approved = result("decide", approval);
  assert.equal(approved.newDrafts.length, 1);
  assert.equal(approved.result.receipts[0].main, initial.main);
  assert.equal(cli("once", {}, { OUTAGE: "1" }).status, 1);
  const restored = result("show");
  assert.equal(restored.cached, true);
  assert.deepEqual(restored.tasks, approved.tasks);
  assert.deepEqual(restored.newDrafts, []);
  assert.deepEqual(result("decide", approval).newDrafts, []);
  assert.equal(result("decide", { ...approval, reply: "拒绝 #5", key: approved.issues[0].key,
    event: digest("reject") }).issues[0].state, "拒绝");
  const table = result("once").sheet;
  const batch = { sheet: table.id, source: "owner-session", reply: "暂缓 1", event: digest("batch") };
  const receipts = result("decide", batch).result;
  assert.deepEqual(result("decide", batch).result, receipts);
  assert.deepEqual(result("sheet", { id: table.id }).decisions, [receipts]);
  for (const cmd of ["confirm", "verify-pr", "accept", "handoff", "receipt", "review", "preflight"]) {
    assert.equal(cli(cmd, {}, { IM_MANAGER_TOKEN: "" }).status, 1);
  }
});

test("the daily view reconciles original replies without rebasing a late offline decision", t => {
  const { cli, result, revision } = fixture(t, true);
  assert.equal(cli("init").status, 0);
  const first = result("once");
  const input = { pr: 9, revision, technical: first.sheet.rows.map(row =>
    ({ number: row.number, plan: row.plan.hash, name: "验证" + row.number })) };
  const original = result("prepare", input);
  const id = original.sheet.id;
  assert.match(original.brief, /本机无记录.*送达/);
  const advanced = { NEW_MAIN: "1" };
  const event = { source: "owner-session", event: digest("late"), sheet: id, reply: "同意 P2、T1，拒绝 T2" };
  const late = result("decide", event, advanced);
  assert.notEqual(late.main, first.main);
  assert.deepEqual(late.newDrafts, []);
  assert.equal(late.issues[0].state, "历史待核");
  assert.equal(late.tasks[0].state, "历史待核");
  assert.equal(late.issues[0].ownerDecision, null);
  assert.equal(late.issues[0].reply.main, first.main);
  const current = result("prepare", input);
  assert.notEqual(current.sheet.id, id);
  assert.deepEqual(current.decisions, []);
  assert.deepEqual(current.responses.map(r => [r.label, r.status]), [
    ["P1", "本机无记录"], ["P2", "已表态"], ["T1", "历史待核"], ["T2", "已表态"],
  ]);
  assert.match(current.brief, /待决定候选 P1 ·/);
  assert.match(current.brief, /T2 .*拒绝/);
  assert.doesNotMatch(current.brief, /可回复|已批离线验证/);
  assert.equal(current.currentMain, late.main);
  for (const r of current.responses.slice(1)) {
    assert.equal(r.sheet, id);
    assert.equal(r.registeredAt, late.result.date);
  }
  const archived = result("sheet", { id });
  assert.deepEqual(archived.decisions, [late.result]);
  assert.deepEqual(archived.sheet, original.sheet);
  assert.equal(archived.originalBrief, original.originalBrief);
  assert.equal(cli("decide", { ...event, sheet: current.sheet.id }, advanced).status, 1);
  const replay = result("decide", event, advanced);
  assert.deepEqual(replay.result, late.result);
  assert.deepEqual(replay.work, []);
  assert.deepEqual(replay.newDrafts, []);
  const renewal = { source: "owner-session", event: digest("renew"), sheet: current.sheet.id, reply: "同意 P1、T1" };
  assert.equal(cli("decide", renewal, { ...advanced, WITHDRAW: "1" }).status, 1);
  assert.deepEqual(result("sheet", { id: current.sheet.id }).decisions, []);
  assert.equal(result("show").directions[3], undefined);
  const renewed = result("decide", renewal, advanced);
  assert.deepEqual(renewed.result.receipts.map(r => r.kind), ["direction", "offline"]);
  assert.equal(renewed.issues[0].reply.main, renewed.main);
  assert.equal(renewed.issues[0].state, "已批离线验证");
  assert.deepEqual(renewed.newDrafts, []);
  assert.deepEqual(renewed.work, []);
  assert.equal(result("decide", event, advanced).issues[0].receipt, renewed.issues[0].receipt);
  assert.deepEqual(result("sheet", { id }).decisions, [late.result]);
  assert.deepEqual(result("sheet", { id: current.sheet.id }).decisions, [renewed.result]);
  const duplicate = { source: "owner-session", event: digest("same main"),
    sheet: result("prepare", input).sheet.id, reply: "拒绝 P1，同意 T1" };
  assert.equal(cli("decide", duplicate, advanced).status, 1);
  assert.equal(result("show").directions[3].action, "批准");
  const changed = result("once", {}, { ...advanced, CHANGED_P: "1", WITHDRAW: "1" });
  assert.equal(changed.directions[2].status, "历史待核");
  assert.equal(changed.issues[0].reply.status, "历史待核");
  assert.equal(changed.issues[0].ownerDecision, null);
  const withdrawn = result("decide", renewal, { ...advanced, WITHDRAW: "1" });
  assert.equal(withdrawn.issues[0].ownerDecision, null);
  assert.equal(withdrawn.issues[0].reply.status, "历史待核");
  assert.equal(cli("prepare", input).status, 1);
  assert.match(result("sheet", { id }).brief, /历史待核 · 提案撤回或缺失/);
  const pr = result("once", {}, { CHANGED_PR: "1" });
  assert.equal(pr.directions[2].status, "历史待核");
  assert.equal(result("show").directions[2].status, "历史待核");

  const fresh = fixture(t, true);
  assert.equal(fresh.cli("init", {}, { IM_MANAGER_TOKEN: "" }).status, 0);
  fresh.result("once");
  const rebuilt = fresh.result("prepare", input);
  assert.equal(rebuilt.sheet.id, id);
  assert.deepEqual(rebuilt.decisions, []);
  assert(rebuilt.responses.every(r => r.status === "本机无记录"));
  assert.doesNotMatch(rebuilt.brief, /未送|重发|已表态/);
});

test("one combined event checks both entire originals, rolls back together and never grants implementation", t => {
  const { cli, result, home, revision } = fixture(t, true);
  const readOnly = { IM_MANAGER_TOKEN: "" };
  assert.equal(cli("init", {}, readOnly).status, 0);
  const original = JSON.parse(cli("once", {}, readOnly).stdout).sheet;
  const technical = original.rows.toReversed().map(r => ({ number: r.number, plan: r.plan.hash, name: "验证" + r.number }));
  const input = { pr: 9, revision, technical };
  assert.equal(cli("prepare", input, { INHERITED: "1" }).status, 1);
  assert.equal(cli("prepare", { revision }, { INHERITED: "1" }).status, 1);
  const packet = JSON.parse(cli("prepare", input, readOnly).stdout);
  const { sheet, originals } = packet;
  assert.match(packet.brief, /仅限隔离离线验证/);
  assert.deepEqual(originals.T, original);
  assert.deepEqual(originals.P, result("prepare", { revision }).sheet);
  assert.deepEqual(sheet.rows.map(r => [r.label, r.number, r.position]), [
    ["P1", 3, 1], ["P2", 2, 2], ["T1", 8, 2], ["T2", 5, 1],
  ]);
  assert.deepEqual(parseReply("同意P1–P2、T1-T2", sheet.rows).map(r => r.number), [3, 2, 8, 5]);
  for (const reply of ["批准 1", "批准 T3", "批准 P1-T2", "同意 P1-2", "同意 P01", "批准 P1、T1，拒绝 T1",
    "同意 P1 仅限明天", "同意产品前两项，技术两项先做隔离"]) assert.throws(() => parseReply(reply, sheet.rows));
  const event = { source: "owner-session", event: digest("one"), sheet: sheet.id, reply: "同意 P1、T2，保留 P2，拒绝 T1" };
  assert.equal(cli("decide", event, readOnly).status, 1);
  assert.equal(cli("init").status, 0);
  for (const flag of ["CHANGED_PR", "CHANGED_P", "CHANGED_T"]) {
    assert.equal(cli("decide", { ...event, reply: "同意 P1、T2" }, { [flag]: "1" }).status, 1);
  }
  const db = new DatabaseSync(join(home, ".weibo-im-delivery", project + ".sqlite"));
  db.exec("CREATE TRIGGER interrupt BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT,'fault'); END");
  assert.equal(cli("decide", event).status, 1);
  db.exec("DROP TRIGGER interrupt");
  db.close();
  assert.deepEqual(result("sheet", { id: sheet.id }).decisions, []);
  const approved = result("decide", event);
  assert.equal(approved.result.receipts.find(r => r.number === 5).kind, "offline");
  assert.equal(approved.issues.find(i => i.number === 5).state, "已批离线验证");
  assert.equal(approved.issues.find(i => i.number === 8).state, "拒绝");
  assert.equal(approved.directions[2].action, "暂缓");
  const again = result("prepare", input);
  assert(again.responses.every(r => r.status === "已表态" && r.sheet === sheet.id));
  assert.doesNotMatch(again.brief, /待决定|可回复/);
  assert.match(again.brief, /暂缓/);
  assert.equal(result("sheet", { id: sheet.id }).originalBrief, packet.originalBrief);
  assert.deepEqual(approved.newDrafts, []);
  assert.deepEqual(result("decide", event).result, approved.result);
  assert.equal(cli("decide", { ...event, reply: "同意 T1" }).status, 1);
  assert.equal(cli("decide", { ...event, event: digest("late") }).status, 1);
  assert.deepEqual(result("sheet", { id: sheet.id }).decisions, [approved.result]);
  for (const [key, table] of Object.entries(originals)) {
    const [d] = result("sheet", { id: table.id }).decisions;
    assert.equal(d.event, event.event);
    assert.equal(d.receipts.length, 2);
    for (const r of d.receipts) {
      assert.equal(r.label[0], key);
      assert.equal(r.scope, table.rows[r.position - 1].scopeHash);
      assert.equal(r.proposal, table.rows[r.position - 1].proposal);
    }
  }
});

import { strict as assert } from "node:assert";
import { digest, project, sha } from "./github.mjs";
import { triage } from "./triage.mjs";

import { decide, confirm, freezeSheet, hash, reconcileReplies, replyText } from "./decisions.mjs";
import { handoff, receipt, overlay, reconcileWork } from "./handoff.mjs";
import { assess, acceptance, usedProof } from "./review.mjs";

export const schema = 4;

// A checked reference is local to an exact PR, head and public claim.
// Once it drifts, returning to an earlier head cannot revive it.
function checkPRs(prs, issues, state, input) {
  const checks = state.prChecks ??= [];
  const key = p => digest([p.number, p.head.sha, p.base.ref, p.body ?? ""]);
  const linked = (i, n) => i.links.find(l => l.number === n);
  for (const c of checks.filter(c => !c.expired)) {
    const p = prs.find(p => p.number === c.pr);
    if (!p || key(p) !== c.key || (!p.merged_at && p.state !== "open") ||
      (c.kind === "infrastructure" && issues.some(i => linked(i, c.pr)?.direct))) c.expired = true;
  }
  if (input) {
    const { pr, head, kind, proof, issues: numbers, checked, source } = input;
    const p = prs.find(p => p.number === pr);
    assert(source === "manager" && checked === true && hash(proof) && Array.isArray(numbers));
    assert(p && p.state === "open" && p.base.ref === "main" && sha(head) && p.head.sha === head && !p.docsOnly);
    assert(!issues.some(i => linked(i, pr)?.direct));
    if (kind === "infrastructure") assert(!numbers.length);
    else {
      assert(kind === "partial" && numbers.length && new Set(numbers).size === numbers.length);
      assert(numbers.every(n => issues.some(i => i.number === n && i.open && i.type !== "Reference" &&
        linked(i, pr)?.reference)));
    }
    const previous = checks.find(c => c.pr === pr && !c.expired);
    const event = digest([pr, head, kind, numbers, proof]);
    if (previous) assert(previous.event === event);
    else {
      assert(!usedProof(state, proof));
      checks.push({ pr, head, kind, issues: numbers, key: key(p), event, proof, at: new Date().toISOString() });
    }
  }
  return checks.filter(c => !c.expired);
}

export function refresh(source, history, state, command = "once", input = null) {
  const { main, prs, releases, ci, commentCount } = source;
  const { commits } = history;
  const previous = state.report;
  const readIssues = checks => triage(source, history, state.decisions, Object.values(state.work ?? {}), checks);
  let issues = readIssues();
  const present = new Set(issues.map(i => i.number));
  const missing = [...new Set([...(previous?.missing ?? []), ...(previous?.issues ?? []).map(i => i.number)])]
    .filter(number => !present.has(number));
  if (command === "verify-pr") assert(input && !missing.length);
  const prChecks = checkPRs(prs, issues, state, command === "verify-pr" ? input : null);
  if (prChecks.some(c => c.kind === "partial")) issues = readIssues(prChecks);
  for (const prior of Object.values(state.decisions)) {
    const item = issues.find(i => i.number === prior.number);
    if (prior.action === "批准" && (!item || prior.fingerprint !== item.fingerprint)) prior.frozen = true;
  }
  let result = null;
  if (command === "decide" || command === "confirm") {
    assert(!missing.length);
    if (command === "decide") result = decide(input, issues, state, source);
    else confirm(input, issues, state, source.comments);
    issues = readIssues(prChecks);
  }
  const open = issues.filter(i => i.open);
  const changed = previous ? issues.filter(i =>
    previous.issues.find(p => p.number === i.number)?.revision !== i.revision).map(i => i.number) : [];
  const report = {
    schema, project, repository: source.repository ?? null, at: new Date().toISOString(), main, initial: !previous, changed, missing,
    counts: { issues: issues.length, open: open.length, prs: prs.length, comments: commentCount },
    issues, ci, releases, commits, result, prChecks,
    followup: prs.filter(p => p.state === "open").map(p => p.followup),
    unlinked: prs.filter(p => p.state === "open" && !p.docsOnly &&
      !prChecks.some(c => c.pr === p.number && c.kind === "infrastructure") && !open.some(i => i.links.some(l =>
      l.number === p.number && l.direct)))
      .map(p => p.number),
    dispatchEnabled: false, publishingEnabled: false,
  };
  reconcileReplies(state, report);
  report.tasks = open.filter(i => i.type !== "Reference").map(i => {
    const role = i.state === "已批准" ? "临时实施" : i.state === "已合入待验" ? "独立验收" : "Manager";
    const id = digest([project, i.number, i.scope, role, i.receipt]);
    return {
      id, issue: i.number, role, base: main, state: i.state, next: i.next, plan: i.plan?.id ?? null,
      receipt: i.receipt, prs: i.links.map(p => p.number), dispatched: false,
      checks: role === "Manager" ? ["查重与核实证据", "确认边界与批准来源"] :
        ["核对范围与依赖", "独立审计", "真实场景回归", "列明缺口", "核实 Issue 回写"],
    };
  });
  reconcileWork(state, report);
  if (command === "handoff") handoff(state, report, input);
  if (command === "receipt") receipt(state, input);
  overlay(state, report);
  acceptance(state, report, command === "accept" ? input : null);
  assess(state, report, command === "review" ? input : null);
  report.newDrafts = report.tasks.filter(t => !t.work && t.role === "临时实施" && !state.seen[t.id]).map(t => t.id);
  for (const id of report.newDrafts) state.seen[id] = true;
  report.sheet = freezeSheet(state, report);
  return state.report = report;
}

export function brief(report) {
  const { counts, releases, issues, initial, changed, missing, unlinked } = report;
  const refs = numbers => numbers.map(n => "#" + n).join("、") || "无";
  return [
    "研发简报 " + report.at + " · main " + report.main.slice(0, 12),
    counts.open + "/" + counts.issues + " 开放 · " + counts.prs + " PR · " + counts.comments + " 评论 · " +
      (initial ? "首次全量" : "事项变化 " + refs(changed)) + (missing.length ? " · 消失待查 " + refs(missing) : ""),
    "清单 " + report.sheet.id + " · 合入范围待核对 " + report.acceptance.filter(a => a.state !== "该范围已验").length,
    ...report.sheet.rows.filter(row => !issues.find(i => i.number === row.number)?.reply)
      .map(row => row.position + " · #" + row.number + " " + row.plan.route + " 方案 " + row.plan.id),
    ...issues.filter(i => i.open).map(i => {
      const task = report.tasks.find(t => t.issue === i.number);
      const links = i.links.map(p => (p.direct ? " PR" : " 关联") + "#" + p.number + (p.merge ? "已合" : ""));
      const note = report.repository ? " · https://github.com/" + report.repository + "/issues/" + i.number +
        (i.latest ? "#issuecomment-" + i.latest.id : "") : "";
      const warnings = report.followup.filter(p => i.links.some(l => l.direct && l.number === p.number)).flatMap(p =>
        [p.checks.some(c => !c.ok && !c.pending) ? "检查未过" : "", p.checks.some(c => c.pending) ? "检查等待中" : "",
          p.reviews.some(r => r.current && r.changesRequested) ? "要求修改" : ""]).filter(Boolean);
      const key = i.state === "待本人批复" && !i.offlineOnly && !i.reply ? " · 方案 " + i.plan.route + " · 可回复 批准 #" + i.number : "";
      const direction = report.directions[i.number];
      const status = direction && task?.state === "待预研" ? "方向" + replyText(direction) :
        (task?.state ?? i.state) + " · " + (task?.next ?? i.next) + (direction ? " · 方向" + replyText(direction) : "");
      return "#" + i.number + " " + i.type + " " + status + links.join("") +
        warnings.join("、") + note + key + (i.reply ? " · " + replyText(i.reply) : "");
    }),
    ...report.followup.map(p => "PR #" + p.number + " · " +
      (report.prChecks?.find(c => c.pr === p.number)?.kind === "infrastructure" ? "基建引用 · " : "") +
      "通过 " + p.checks.filter(c => c.ok).length +
      " · 等待 " + p.checks.filter(c => c.pending).length + " · 未过 " + p.checks.filter(c => !c.ok && !c.pending).length),
    ...(unlinked.length ? ["PR 交付归属待核实 " + refs(unlinked)] : []),
    "正式版 " + (releases[0]?.tag ?? "未知") + " · " + report.release + " · " +
      report.ci.map(c => c.workflow + (c.ok ? "通过" : "待验")).join(" "),
    "新增实施草案 " + report.newDrafts.length + " · 此命令不派工、不回写、不发布",
  ].join("\n");
}

import { verifiedCI } from "../ci/evidence.mjs";
import { strict as assert } from "node:assert";
import { digest, project, sha } from "./github.mjs";
import { triage } from "./triage.mjs";

import { decide, confirm, freezeSheet, hash, reconcileReplies, replyText } from "./decisions.mjs";
import { archived } from "./proposals.mjs";
import { handoff, receipt, overlay, reconcileWork } from "./handoff.mjs";
import { assess, acceptance, snapshot, usedProof } from "./review.mjs";

export const schema = 5;

function backupStatus(ci) {
  const backup = ci?.find(c => c.workflow === "backup-exchange");
  if (backup?.mode === "local") return verifiedCI(ci, backup.head) ? "Windows 与本机四向通过" : "本机互通待验";
  if (backup?.mode === "light" && !verifiedCI(ci, backup.head)) return "互通免跑，基线待验";
  if (!backup?.ok || !backup.mode) return "互通待验";
  return backup.mode === "light" ? "互通免跑，沿用 " + backup.inherited.at(-1).head.slice(0, 12) : "互通全量通过";
}

// A checked reference is local to an exact PR, head and public claim.
// Once it drifts, returning to an earlier head cannot revive it.
function checkPRs(prs, issues, state, input, groups) {
  const checks = state.prChecks ??= [];
  const key = p => digest([p.number, p.head.sha, p.base.ref, p.body ?? ""]);
  const linked = (i, n) => i.links.find(l => l.number === n);
  for (const c of checks.filter(c => !c.expired)) {
    const p = prs.find(p => p.number === c.pr);
    if (!p || key(p) !== c.key || (c.group && !groups.some(g => g.id === c.group)) || (!p.merged_at && p.state !== "open") ||
      (["infrastructure", "release-process", "version-only"].includes(c.kind) && issues.some(i => linked(i, c.pr)?.direct))) c.expired = true;
  }
  if (input) {
    const { pr, head, kind, proof, issues: numbers, checked, source } = input;
    const p = prs.find(p => p.number === pr);
    assert(source === "manager" && checked === true && hash(proof) && Array.isArray(numbers));
    assert(p && p.base.ref === "main" && sha(head) && p.head.sha === head);
    const { group } = input;
    if (group !== undefined) {
      assert(hash(group) && p.merged_at && !numbers.length && input.audited === true);
      const target = groups.find(g => g.id === group && g.kind === kind && g.pr === pr &&
        g.merge === p.merge_commit_sha && g.head === head);
      assert(target && ["management", "released-sync", "release-process", "version-only"].includes(kind));
      if (kind === "release-process" || kind === "version-only") {
        assert(target.net.files?.length && !issues.some(i => linked(i, pr)?.direct));
        assert.deepEqual(input.files, target.net.files);
      }
    } else {
      assert(p.state === "open" && !p.docsOnly && !issues.some(i => linked(i, pr)?.direct));
      if (kind === "infrastructure") assert(!numbers.length);
      else {
        assert(kind === "partial" && numbers.length && new Set(numbers).size === numbers.length);
        assert(numbers.every(n => issues.some(i => i.number === n && i.open && i.type !== "Reference" &&
          linked(i, pr)?.reference)));
      }
    }
    const previous = checks.find(c => c.pr === pr && c.group === group && !c.expired);
    const event = digest([pr, head, kind, numbers, proof, ...(group ? [group] : [])]);
    if (previous) assert(previous.event === event);
    else {
      assert(!usedProof(state, proof));
      checks.push({ pr, head, kind, ...(group && { group }), issues: numbers, key: key(p), event, proof, at: new Date().toISOString() });
    }
  }
  return checks.filter(c => !c.expired);
}

export function refresh(source, history, state, command = "once", input = null, verify) {
  const checking = command === "review" || command === "preflight";
  const ledger = state;
  if (checking) {
    assert(input && typeof input === "object");
    state = structuredClone(ledger);
  }
  const { main, prs, releases, ci, commentCount } = source;
  const { commits, groups = [] } = history;
  const previous = state.report;
  const readIssues = checks => triage(source, history, state.decisions, Object.values(state.work ?? {}), checks);
  let issues = readIssues();
  const present = new Set(issues.map(i => i.number));
  const missing = [...new Set([...(previous?.missing ?? []), ...(previous?.issues ?? []).map(i => i.number)])]
    .filter(number => !present.has(number));
  if (command === "verify-pr") assert(input && !missing.length);
  const prChecks = checkPRs(prs, issues, state, command === "verify-pr" ? input : null, groups);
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
    issues, ci, releases, commits, groups, result, prChecks,
    ...(history.remerge && { remerge: history.remerge }),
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
  const scan = command === "preflight" && !Object.keys(input).length;
  assess(state, report, checking && !scan ? input : null, verify);
  if (command === "preflight") {
    const reasons = [...report.blockers];
    if (scan && report.round !== ledger.round) reasons.push("先执行 once 同步当前轮次");
    return { main, base: releases[0]?.sha, round: scan ? ledger.round : input.round, groups, changes: report.changes,
      ...(report.remerge && { remerge: report.remerge }),
      check: report.check ?? { ok: !reasons.length, action: "scope", reasons }, readOnly: true };
  }
  if (checking && !report.check.ok) return report;
  report.newDrafts = report.tasks.filter(t => !t.work && t.role === "临时实施" && !state.seen[t.id]).map(t => t.id);
  for (const id of report.newDrafts) state.seen[id] = true;
  report.sheet = freezeSheet(state, report);
  state.report = snapshot(report);
  if (checking) Object.assign(ledger, state);
  return report;
}

// A live status view, never a reply target. Only project reconciled states and
// public identifiers, without copying proposal text or minting a combined sheet.
export function daily(report, prs, sheets) {
  const focus = new Map(), answered = new Map(), progress = new Map(), verify = new Map();
  function add(group, label, number) {
    if (!group.has(label)) group.set(label, new Set());
    group.get(label).add("#" + number);
  }
  const join = group => [...group].map(([label, ids]) => label + " " + [...ids].join("、")).join(" · ");
  for (const task of report.tasks.filter(t => t.work)) {
    add(task.stop ? verify : progress, task.stop ? "停工核查" : task.state, task.issue);
  }
  for (const i of report.issues) {
    const direction = report.directions[i.number];
    for (const r of [direction, i.reply].filter(Boolean)) {
      const sheet = sheets[r.sheet];
      const missing = r.sheet && (!sheet || (sheet.kind === "combined" &&
        (!sheets[sheet.parents?.P] || !sheets[sheet.parents?.T])));
      const kind = r.kind === "direction" ? "方向" : r.kind === "offline" ? "仅离线验证" : "实施方案";
      if (r.historyOnly && !missing && [archived, "已撤回"].includes(r.reason)) {
        add(answered, kind + "原答「" + r.choice + "」（仅记录，无许可）", i.number);
      } else if (r.status === "已表态" && !missing) add(answered, kind + (r.choice ? "「" + r.choice + "」" : r.action), i.number);
      else add(verify, kind + "历史待核（" + (r.reason ?? "缺少原表") + "）", i.number);
    }
    if (!i.open || i.type === "Reference" || report.tasks.some(t => t.issue === i.number && t.work)) continue;
    if (i.hold) add(verify, "公开" + i.hold, i.number);
    else if (i.state === "已有 PR") add(progress, i.state, i.number);
    else if (i.state === "已合入待验" || i.reply || (direction && !i.plan)) continue;
    else if (i.state === "待本人批复") add(verify, i.offlineOnly ? "仅离线验证提案" : "实施提案", i.number);
    else if (i.state === "技术方案待批") add(verify, "补核技术方案", i.number);
    else if (i.state === "待预研") add(focus, "产品方向待核", i.number);
    else add(focus, (i.type === "Bug" ? "缺陷" : "") + i.state, i.number);
  }
  for (const pr of prs) {
    if (pr.state === "open") {
      add(progress, "开放 PR", pr.number);
      const { checks, reviews } = pr.followup;
      if (!checks.length || checks.some(c => !c.ok) || !verifiedCI(pr.followup.ci ?? [], pr.head.sha)) add(verify, "PR 检查", pr.number);
      if (reviews.some(r => r.current && r.changesRequested)) add(verify, "审查要求修改 PR", pr.number);
    }
    if (pr.docsOnly && pr.base.ref === "main" && pr.merged_at && report.commits?.includes(pr.merge_commit_sha)) {
      add(progress, "正式版后合入资料 PR", pr.number);
    }
  }
  const open = new Set(report.issues.filter(i => i.open).map(i => i.number));
  let closed = 0;
  for (const a of report.acceptance) {
    if (a.state === "该范围失败待验") add(verify, "验收失败", a.issue);
    else if (a.state === "该范围已验") add(progress, "已验范围 PR", a.pr);
    else if (open.has(a.issue)) add(progress, "合入范围待验", a.issue);
    else closed++;
  }
  for (const n of report.unlinked) add(verify, "PR 归属", n);
  for (const n of report.missing) add(verify, "盘点缺项", n);
  const { counts, main, at, releases, ci } = report;
  return [
    "研发短报 · " + at + " · main " + main.slice(0, 12) + " · 全量 " + counts.open + "/" + counts.issues + " 开放",
    "当前关注　" + (join(focus) || "另见待核项"),
    "已表态　" + (join(answered) || "本机无可核实记录"),
    "交付进展　" + [join(progress), "正式版 " + (releases[0]?.tag ?? "未知"),
      "主干 CI " + (verifiedCI(ci, main) ? "通过" : "待核"), backupStatus(ci)].filter(Boolean).join(" · "),
    "待核　" + [join(verify), closed && "已关闭事项仍有 " + closed + " 项合入范围待核",
      report.commits === null && "版本历史待核", "原会话与送达回执"].filter(Boolean).join(" · "),
    "未与上次确认的对账点比对。仅供人工核对，不收批复、不派工、不投递。",
  ].join("\n");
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
      (verifiedCI(p.ci ?? [], p.head) ? "" : "CI 待验 · ") + "通过 " + p.checks.filter(c => c.ok).length +
      " · 等待 " + p.checks.filter(c => c.pending).length + " · 未过 " + p.checks.filter(c => !c.ok && !c.pending).length + " · " + backupStatus(p.ci)),
    ...(unlinked.length ? ["PR 交付归属待核实 " + refs(unlinked)] : []),
    "正式版 " + (releases[0]?.tag ?? "未知") + " · " + report.release + " · " +
      report.ci.map(c => c.workflow === "backup-exchange" ? backupStatus(report.ci) : c.workflow + (c.ok ? "通过" : "待验")).join(" "),
    "新增实施草案 " + report.newDrafts.length + " · 此命令不派工、不回写、不发布",
  ].join("\n");
}

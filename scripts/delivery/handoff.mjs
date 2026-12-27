import { strict as assert } from "node:assert";
import { digest, run, sha } from "./github.mjs";
import { hash } from "./decisions.mjs";
import { acceptance, assess, snapshot, usedProof } from "./review.mjs";

const reference = value => typeof value === "string" && /^[A-Za-z0-9_-]{3,100}$/.test(value);
const positive = n => Number.isSafeInteger(n) && n > 0;

function verifyCommit(candidate, issues) {
  assert(sha(candidate));
  const subject = run("git", ["show", "-s", "--format=%B", candidate]);
  assert(issues.every(number => new RegExp("#" + number + "\\b").test(subject)));
}

function verifyFiles(candidate, base, paths) {
  assert(sha(base) && base !== candidate);
  run("git", ["merge-base", "--is-ancestor", base, candidate]);
  const changed = run("git", ["diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", base, candidate])
    .split("\0").filter(Boolean);
  assert(changed.length && changed.every(file => paths.some(p => file === p || file.startsWith(p + "/"))));
}

// Importing a known failure can only block new work. No authority, passing
// result or approval is ever inferred from a historic ticket or commit.
export function observe(state, input) {
  const { issues, tickets, candidate, implementation, audit, repair } = input;
  assert(input.source === "manager-history" && input.result === "fail");
  assert(Array.isArray(issues) && issues.length && issues.every(positive));
  assert(new Set(issues).size === issues.length && tickets.length && Array.isArray(tickets) && tickets.every(positive));
  const refs = [implementation, audit, repair];
  assert(refs.every(reference) && new Set(refs).size === refs.length);
  verifyCommit(candidate, issues);
  const record = { issues, tickets, candidate, implementation, audit, repair };
  const id = digest(record);
  state.work ??= {};
  const all = Object.values(state.work);
  const prior = all.find(w => w.id === id || w.observations?.includes(id));
  if (!prior) {
    assert(issues.every(number => state.report.issues.some(i => i.number === number)));
    const active = all.filter(w => !w.merged && w.phase !== "stopped" && w.issues.some(n => issues.includes(n)));
    const work = active[0] ?? { id, tickets, issues, history: [] };
    if (active.length) {
      assert(active.length === 1 && work.phase === "repairing" && work.repair === implementation);
      assert(digest(issues) === digest(work.issues) && digest(tickets) === digest(work.tickets));
      assert(candidate !== work.candidate);
      run("git", ["merge-base", "--is-ancestor", work.candidate, candidate]);
    }
    assert(!all.some(w => w.history.some(h => [audit, repair].includes(h.dispatch) ||
      (!active.length && implementation === h.dispatch))));
    work.observations ??= [];
    work.observations.push(id);
    work.history.push(
      { dispatch: implementation, candidate, result: "delivered" },
      { dispatch: audit, candidate, result: "fail" },
      { dispatch: repair, result: "running" },
    );
    Object.assign(work, { ...record, phase: "repairing" });
    state.work[work.id] = work;
  }
  const report = { ...state.report, cached: true, newDrafts: [], result: null };
  overlay(state, report);
  acceptance(state, report);
  assess(state, report);
  return state.report = snapshot(report);
}

const roles = { implement: "临时实施", repair: "修复", audit: "独立审计", regression: "真实回归" };

// Complete only the phase whose delivered revision is actually in this PR.
export function reconcileWork(state, report) {
  for (const w of Object.values(state.work ?? {})) {
    if (w.merged || w.phase === "stopped" || w.stop) continue;
    const items = w.issues.map(n => report.issues.find(i => i.number === n));
    if (items.some(i => !i || i.hold || i.offlineOnly || i.planStage === "unknown" ||
      ["拒绝", "暂缓"].includes(i.ownerDecision))) {
      w.stop = true;
      continue;
    }
    const matches = p => p.main && p.direct && [p.head, p.merge].includes(w.candidate);
    if (w.phase === "review-pr") {
      const merges = items.map(i => i.links.find(p => p.merge && matches(p))?.merge);
      if (merges.every(Boolean)) {
        w.merged = merges;
        continue;
      }
    }
    // Opening the expected PR changes the public fingerprint. It neither
    // expands this completed order nor cancels it while waiting for merge.
    const ownPR = i => w.phase === "review-pr" && i.orderScope === w.orderScope &&
      i.links.some(p => p.state === "open" && matches(p));
    if (items.some(i => !i.open || (i.frozen && !ownPR(i)) || (w.receipt && i.receipt !== w.receipt))) w.stop = true;
  }
}

export function handoff(state, report, input) {
  state.work ??= {};
  const { issue, task, base, resource, paths, actor, event, role } = input;
  assert(hash(event) && hash(actor) && hash(resource) && base === report.main);
  assert(!report.missing.length && !report.unlinked.length);
  const item = report.tasks.find(t => t.issue === issue && t.id === task);
  assert(item && input.checked === true && Object.hasOwn(roles, role));
  const existing = Object.values(state.work).find(w => !w.merged && w.phase !== "stopped" && w.issues.includes(issue));
  assert(!existing?.stop);
  if (existing?.order?.event === event) {
    assert(existing.order.digest === digest(input));
    return;
  }
  const i = report.issues.find(i => i.number === issue);
  assert(i.open && !i.hold && !i.links.some(p => p.direct && p.state === "open"));
  if (!existing) {
    assert(role === "implement" && i.confirmed && i.state === "已批准");
    assert(!state.work[item.id]);
  } else {
    assert(existing.phase === role && !existing.order && existing.candidate === input.candidate);
    if (role === "implement" || role === "repair") assert(existing.receipt && i.confirmed);
    assert(existing.issues.every(n => report.issues.some(i => i.number === n && i.open && !i.hold &&
      !i.frozen && (!existing.receipt || existing.receipt === i.receipt))));
    if (role === "audit" || role === "regression") {
      assert(existing.history.every(r => !["delivered", "pass"].includes(r.result) || (r.actor && actor !== r.actor)));
    }
  }
  assert(Array.isArray(paths) && paths.length && paths.length <= 30 &&
    paths.every(p => typeof p === "string" && /^(?:(src|src-tauri|tests|docs|scripts)\/[\w./-]+|CHANGELOG\.md|package\.json)$/.test(p) &&
      p.split("/").every(part => part && !part.startsWith("."))));
  for (const w of Object.values(state.work)) {
    assert(!w.history.some(r => r.event === event || r.orderEvent === event));
    if (!w.order) continue;
    assert(w.order.resource !== resource && w.order.event !== event);
    assert(!paths.some(p => w.order.paths.some(q => p === q || p.startsWith(q + "/") || q.startsWith(p + "/"))));
  }
  const work = existing ?? { id: item.id, receipt: i.receipt, orderScope: i.orderScope, issues: [issue], history: [], phase: role };
  const order = {
    event, digest: digest(input), role, actor, resource, paths, base, candidate: work.candidate ?? null,
    scope: i.scope, task, plan: i.plan?.id ?? null, issued: new Date().toISOString(),
    limits: ["只限清单路径和授权环境", "禁止自行外发、派工、合并或发布", "越界或证据不足停下交回"],
  };
  work.order = { ...order, id: digest(order) };
  state.work[work.id] = work;
}

export function receipt(state, input) {
  const { id, event, actor, dispatch, proof, result, candidate } = input;
  assert(hash(id) && hash(event) && hash(actor) && hash(proof) && reference(dispatch) && input.checked === true);
  const entries = Object.values(state.work ?? {});
  const prior = entries.flatMap(w => w.history).find(r => r.event === event);
  if (prior) {
    assert(prior.digest === digest(input));
    return;
  }
  assert(!usedProof(state, proof));
  const paused = entries.find(w => w.id === id && w.stop && !w.order && w.phase !== "stopped");
  if (paused) {
    assert(result === "stopped" && paused.history.at(-1)?.dispatch === dispatch);
    paused.history.push({ event, actor, dispatch, proof, result, digest: digest(input) });
    paused.phase = "stopped";
    return;
  }
  const observed = entries.find(w => w.id === id && w.phase === "repairing");
  if (observed) {
    assert(!observed.stop && observed.repair === dispatch && result === "delivered");
    const previousActors = input.previousActors ?? [input.originalActor];
    const unknown = observed.history.filter(h => h.result === "delivered" && !h.actor);
    assert(Array.isArray(previousActors) && previousActors.length === unknown.length && previousActors.every(hash));
    verifyCommit(candidate, observed.issues);
    assert(observed.candidate !== candidate);
    run("git", ["merge-base", "--is-ancestor", observed.candidate, candidate]);
    unknown.forEach((h, index) => { h.actor = previousActors[index]; });
    observed.history.push({ event, actor, dispatch, proof, result, candidate, digest: digest(input) });
    observed.phase = "audit";
    observed.candidate = candidate;
    return;
  }
  const work = entries.find(w => w.order?.id === id);
  assert(work && work.order.actor === actor);
  const { role } = work.order;
  const previous = entries.flatMap(w => w.history).filter(r => r.dispatch === dispatch);
  if (work.stop) {
    assert((!work.order.dispatch || work.order.dispatch === dispatch) &&
      (result === "stopped" || result === "running"));
    if (result === "running") {
      assert(!previous.length && !work.order.dispatch);
      work.order.late = true;
      work.order.dispatch = dispatch;
    } else {
      work.phase = "stopped";
    }
  } else if (result === "running") {
    assert(!previous.length && !work.order.dispatch && !candidate);
    work.order.dispatch = dispatch;
  } else {
    assert(work.order.dispatch === dispatch && previous.length === 1);
    if (result === "delivered") {
      assert(["implement", "repair"].includes(role) && candidate !== work.candidate);
      verifyCommit(candidate, work.issues);
      verifyFiles(candidate, work.candidate ?? work.order.base, work.order.paths);
      work.candidate = candidate;
      work.phase = "audit";
    } else if (result === "fail") {
      assert((candidate ?? null) === (work.candidate ?? null));
      work.phase = work.candidate ? "repair" : "implement";
    } else {
      assert(result === "pass" && ["audit", "regression"].includes(role) && candidate === work.candidate);
      assert(input.unverified === 0 && (role !== "regression" || input.real === true));
      work.phase = role === "audit" ? "regression" : "review-pr";
    }
  }
  work.history.push({ ...work.order, orderEvent: work.order.event, event, actor, dispatch, proof, result,
    candidate: candidate ?? null, digest: digest(input) });
  if (result !== "running") delete work.order;
}

export function overlay(state, report) {
  report.work = Object.values(state.work ?? {});
  for (const w of report.work) {
    if (w.merged || w.phase === "stopped") continue;
    for (const number of w.issues) {
      let task = report.tasks.find(t => t.issue === number);
      if (!task) {
        task = { issue: number, id: digest([w.id, number]), base: report.main };
        report.tasks.push(task);
      }
      const repairing = w.phase === "repairing";
      const dispatched = repairing || (!!w.order?.dispatch && !w.order.late);
      const failures = w.history.filter(h => h.result === "fail").length;
      const issue = report.issues.find(i => i.number === number);
      const followup = repairing && issue?.links.some(p => p.state === "open" && !p.docsOnly &&
        (p.reference || p.direct) && p.head !== w.candidate);
      const phase = followup ? "已有后续 PR 线索，核实修复交付和复审回执" :
        repairing ? "独审未通过 " + failures + " 次，修复已在途" : w.phase === "review-pr" ?
        "待核对 PR" : roles[w.phase] + (dispatched ? "在途" : w.order ? "待核对执行回执" : "待交接");
      Object.assign(task, {
        work: w.id, candidate: w.candidate ?? null, role: w.stop || followup ? "Manager" : repairing ? "修复" : roles[w.phase] ?? "Manager",
        state: w.stop ? (issue?.state ?? "待核实") + " · 停工核查" : phase,
        execution: w.order?.late ? "停工后收到在途记录" : phase, dispatched, stop: !!w.stop,
        next: w.stop ? "停止执行，核对旧单与撤销回执" :
          dispatched ? "核对已有执行结果，禁止重派" : "核对授权、范围和交接状态",
        checks: ["修复候选", "独立审计", "同候选真实回归", "PR 与合入后复核"],
      });
    }
  }
  return report;
}

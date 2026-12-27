import { verifiedCI } from "../ci/evidence.mjs";
import { verifiedSources } from "../qa/evidence.mjs";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { digest } from "./github.mjs";
import { hash } from "./decisions.mjs";

// A proof can support one observation only. Idempotent replays are handled
// at the original event before checking all three evidence journals.
export function usedProof(state, proof) {
  return Object.values(state.work ?? {}).some(w => w.history.some(h => h.proof === proof)) ||
    Object.values(state.acceptance ?? {}).some(a => a.history?.some(h => h.proof === proof)) ||
    state.prChecks?.some(c => c.proof === proof) ||
    state.reviews?.some(r => r.proofs.includes(proof));
}

function independent(implementers, known, observers) {
  return Array.isArray(implementers) && implementers.length > 0 &&
    implementers.every(a => hash(a) && !observers.includes(a)) &&
    known.every(a => hash(a) && implementers.includes(a));
}

function evidenceOfWork(work, issue, link) {
  const same = candidate => candidate === link.head || candidate === link.merge;
  const matching = work.filter(w => same(w.candidate) || w.history.some(h =>
    h.result === "delivered" && same(h.candidate)));
  const known = matching.flatMap(w => w.history.filter(h => h.result === "delivered").map(h => h.actor));
  const laterPlan = link.partial && Date.parse(issue.plan?.at) > Date.parse(link.mergedAt);
  const conflict = work.some(w => !w.merged && w.phase !== "stopped" && w.issues.includes(issue.number) &&
    !(laterPlan && w.receipt && w.receipt === issue.receipt));
  const pending = conflict || matching.some(w => !same(w.candidate) || w.stop || w.phase !== "review-pr" || !w.merged ||
    !["audit", "regression"].every(role => w.history.some(h =>
      h.result === "pass" && h.role === role && h.candidate === w.candidate)));
  return { known, pending, ids: matching.map(w => w.id) };
}

export function acceptance(state, report, input = null) {
  state.acceptance ??= {};
  const current = [];
  const work = Object.values(state.work ?? {});
  for (const i of report.issues) {
    if (i.type === "Reference") continue;
    for (const p of i.links.filter(p => p.direct && p.main && p.merge)) {
      const id = digest([i.number, p.number, p.merge, p.head]);
      const item = state.acceptance[id] ??= { id, issue: i.number, pr: p.number,
        candidate: p.merge, head: p.head, history: [] };
      const execution = evidenceOfWork(work, i, p);
      const scope = digest([id, p.partial, p.claim, execution, i.type]);
      if (!item.current || item.scope !== scope) {
        Object.assign(item, { scope, round: digest(randomUUID()), partial: p.partial,
          state: "核实既有证据和验收范围", implementers: [] });
      }
      item.execution = execution;
      current.push(item);
    }
  }
  const ids = new Set(current.map(item => item.id));
  for (const item of Object.values(state.acceptance)) item.current = ids.has(item.id);
  report.acceptance = current;
  report.previousScopes = Object.values(state.acceptance).filter(a => !a.current && a.history?.length);
  if (!input) return;
  const { id, candidate, actor, proof, implementers, result, round } = input;
  const item = current.find(a => a.id === id);
  assert(item && item.candidate === candidate && input.checked === true);
  const event = digest(input);
  if (item.history.some(r => r.event === event)) return;
  assert(item.round === round && hash(actor) && hash(proof) && !usedProof(state, proof));
  assert(["pass", "fail"].includes(result));
  if (result === "pass") {
    const prior = item.history.flatMap(h => h.implementers ?? []);
    assert(!item.execution.pending && input.real === true && input.unverified === 0);
    assert(independent(implementers, [...item.execution.known, ...prior], [actor]));
    item.implementers = implementers;
  }
  item.history.push({ actor, proof, result, event, round, scope: item.scope,
    implementers: item.implementers, at: new Date().toISOString() });
  item.round = digest(randomUUID());
  item.state = result === "pass" ? "该范围已验" : "该范围失败待验";
}

function batch(state, report) {
  const { commits, issues } = report;
  state.features ??= {};
  return (commits ?? []).map(sha => {
    const related = issues.flatMap(i => i.links.filter(p => p.main && p.merge &&
      (p.merge === sha || p.head === sha)).map(p => ({ i, p })));
    const direct = related.filter(({ p }) => p.direct);
    const feature = direct.some(({ i }) => i.type === "Feature");
    if (feature) state.features[sha] = true;
    const unknown = !direct.length || related.some(({ i, p }) =>
      (p.reference && !p.direct) || (p.direct && (i.offlineOnly || !["Bug", "Feature"].includes(i.type)))) ||
      (!feature && state.features[sha]);
    return { sha, issues: [...new Set(direct.map(({ i }) => i.number))].sort((a, b) => a - b),
      impact: unknown ? null : feature ? "feature" : "fix" };
  });
}

// QA invalidates the original run. Only that run's reviewer can retract
// its still-current recommendation. Other fields in the envelope cannot
// contribute evidence to the next review.
function withdraw(state, { candidate, round, regression }, binding) {
  const { kind, actor, proof, unverified } = regression;
  assert(kind === "real" && regression.candidate === candidate && hash(actor) && hash(proof));
  assert(Number.isSafeInteger(unverified) && unverified >= 0);
  const notice = digest([candidate, round, actor, proof, unverified]);
  if (state.reviews.some(r => r.notice === notice)) return;
  const active = state.review;
  assert(active?.bump && active.candidate === candidate && active.binding === binding &&
    active.round === round && active.regressionActor === actor && !usedProof(state, proof));
  state.reviews.push({ notice, candidate, round, binding, regressionActor: actor,
    retracts: active.manifest, proofs: [proof], date: new Date().toISOString() });
  state.review = null;
  state.round = digest(randomUUID());
}

export function assess(state, report, input = null, verify = verifiedSources) {
  const { commits, main, releases, ci } = report;
  const changes = batch(state, report);
  const base = releases[0]?.sha ?? null;
  const numbers = new Set(changes.flatMap(c => c.issues));
  const scopes = report.acceptance.filter(a => commits?.includes(a.candidate));
  const known = scopes.flatMap(s => [...s.execution.known, ...s.implementers]);
  const conflict = report.issues.some(i => numbers.has(i.number) &&
    (i.hold || ["拒绝", "暂缓"].includes(i.ownerDecision) || i.links.some(p => p.direct && p.state === "open")));
  const pending = (report.work ?? []).filter(w => !w.merged && w.phase !== "stopped" &&
    (commits?.includes(w.candidate) || scopes.some(s => s.execution.ids.includes(w.id))));
  const blockers = [];
  if (report.missing.length || report.unlinked.length || conflict) blockers.push("核对缺失事项、关联或停工决定");
  if (pending.length) blockers.push("核对在途工作与本次合并候选");
  if (!scopes.length || scopes.some(s => s.state !== "该范围已验" || s.execution.pending) ||
    changes.some(c => c.issues.some(n => !scopes.some(s => s.issue === n &&
      (s.candidate === c.sha || s.head === c.sha))))) blockers.push("逐项独验本次合入范围");
  if (changes.some(c => !c.impact)) blockers.push("核实提交归属和影响");
  if (!verifiedCI(ci, main)) blockers.push("核实当前主干 CI");
  const binding = digest([main, base, changes, ci, blockers, scopes.map(s => [s.id, s.round]), known]);
  state.reviews ??= [];
  if (state.binding !== binding || (state.review?.bump && !hash(state.review.regressionActor))) {
    state.binding = binding;
    state.review = null;
    state.round = digest(randomUUID());
  }
  if (input) {
    assert(input.candidate === main && commits?.length && (!Object.hasOwn(input, "source") || input.source === "manager"));
    const manifest = digest(input);
    const replay = state.reviews.some(r => r.manifest === manifest);
    if (!replay && input.regression?.result === "fail" &&
      (input.round !== state.round || (state.review?.bump && !input.audit))) {
      withdraw(state, input, binding);
    } else if (!replay) {
      assert(input.round === state.round);
      const { audit, regression, implementers } = input;
      const proofs = [audit?.proof, regression?.proof].filter(hash);
      assert(!proofs.some(proof => usedProof(state, proof)));
      const valid = (r, kind) => r?.candidate === main && r.kind === kind && r.result === "pass" &&
        hash(r.proof) && hash(r.actor) && r.unverified === 0;
      const auditOk = valid(audit, "integration");
      const sources = valid(regression, "real") && verify(main, input.round, regression.actor, regression.proof);
      const regressionOk = Array.isArray(sources) && !sources.some(key => state.qaSources?.[key]);
      const verified = auditOk && regressionOk && audit.actor !== regression.actor &&
        audit.proof !== regression.proof && independent(implementers, known, [audit.actor, regression.actor]);
      const covered = input.compatible === true && Array.isArray(input.changes) &&
        changes.length === input.changes.length && changes.every(c => c.impact &&
          input.changes.some(item => item?.sha === c.sha && item.impact === c.impact &&
            digest(item.issues) === digest(c.issues)));
      const bump = !blockers.length && verified && covered ?
        changes.some(c => c.impact === "feature") ? "Minor" : "Patch" : null;
      if (regressionOk) {
        state.qaSources ??= {};
        for (const key of sources) state.qaSources[key] = input.round;
      }
      const review = { candidate: main, base, binding, manifest, proofs, auditOk, regressionOk, changes,
        regressionActor: regressionOk ? regression.actor : null,
        independent: verified, covered, bump, round: state.round, date: new Date().toISOString() };
      state.reviews.push(review);
      state.review = review;
      state.round = digest(randomUUID());
    }
  }
  // A missing or invalidated local record cannot keep a recommendation green.
  // Retain the original binding so the same reviewer can still retract it.
  let review = state.review;
  if (review?.bump) {
    const current = verify(main, review.round, review.regressionActor, review.proofs[1]);
    if (current === false) review.suspended = true;
    if (!current || review.suspended) {
      review = { ...review, bump: null, regressionOk: false, independent: false };
      blockers.push("重新核实原轮完整回归记录");
    }
  }
  const action = blockers.join("、") || (review?.independent ? "核实兼容性和变更类型" : "补当前轮次独立审计与真实回归");
  report.release = commits === null ? "历史待核实" : !commits.length ? "主干已有正式标签" :
    review?.bump && !blockers.length ? review.bump + " 候选，待维护者批准" :
      "待验 · " + action;
  Object.assign(report, { review, round: state.round, changes, reviewHistory: state.reviews });
}

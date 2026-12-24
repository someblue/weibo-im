import { strict as assert } from "node:assert";
import { digest, project, run, sha } from "./github.mjs";
import { archived, edition, editionId, editionReason, proposalText, rowReason, verifyEdition } from "./proposals.mjs";

export const hash = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

const researchPath = "docs/product/research/README.md";

// An inherited copy of the research table does not identify a proposal.
function researchRevision(revision) {
  try {
    return sha(revision) && run("git", ["rev-parse", "--is-shallow-repository"]).trim() === "false" &&
      run("git", ["log", "-1", "--format=%H", revision, "--", researchPath]).trim() === revision;
  } catch {
    return false;
  }
}

export function productCards(revision, repository) {
  assert(researchRevision(revision) && repository);
  const file = run("git", ["show", revision + ":" + researchPath]);
  const rows = file.split(/\r?\n/).filter(line => /^\| \d+ · /.test(line));
  assert(rows.length);
  return rows.map((line, index) => {
    const match = /^\| (\d+) · \[#(\d+) ([^\]]+)\]\(https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)\) \| ([^|]+) \| ([^|]+) \| ([^|]+) \|$/.exec(line);
    assert(match && Number(match[1]) === index + 1 && match[2] === match[5] && match[4] === repository);
    const [, , number, name, , , scope, tradeoff, checks] = match;
    assert([name, scope, tradeoff, checks].every(s => s.length <= 500 && !/[\p{Cc}\p{Cf}]/u.test(s)));
    return { number: Number(number), name, scope, tradeoff, checks };
  });
}

export function freezeSheet(state, report, revision = null, cards = null) {
  const kind = revision ? "direction" : "implementation";
  const items = cards ?? report.issues.filter(i => i.open && i.plan).map(i => ({ number: i.number }));
  assert(new Set(items.map(i => i.number)).size === items.length);
  const rows = items.map((item, index) => {
    const i = report.issues.find(issue => issue.number === item.number);
    assert(i?.open && (!revision || i.type === "Feature"));
    return { ...item, position: index + 1, key: i.sheetKey ?? i.key, scopeHash: i.scope, plan: i.plan,
      proposal: digest([revision, item, i.plan]), previous: state.directions?.[i.number]?.id ?? null };
  });
  return save(state, { kind, revision, at: report.at, main: report.main, rows,
    repository: report.repository ?? null, upgradeRequired: !!report.upgradeRequired });
}

function save(state, body) {
  const id = digest([project, { ...body, at: null }]);
  state.sheets ??= {};
  return state.sheets[id] ??= { id, ...body };
}

export function prepare(state, report, input) {
  if (input.kind === "proposal") {
    assert.deepEqual(input, edition);
    verifyEdition(report);
    return save(state, { ...edition, at: report.at });
  }
  const { revision, pr, technical } = input;
  const product = freezeSheet(state, report, revision, productCards(revision, report.repository));
  if (Object.keys(input).length === 1) return product;
  assert.deepEqual(Object.keys(input).sort(), ["pr", "revision", "technical"]);
  assert(!report.upgradeRequired && !report.missing.length && Array.isArray(technical) && technical.length);
  assert(Number.isSafeInteger(pr) && report.followup.some(p => p.number === pr && p.head === revision));
  const implementation = report.sheet;
  const rows = product.rows.map(row => ({ ...row, label: "P" + row.position, parent: product.id, kind: "direction" }));
  for (const [index, { number, plan, name }] of technical.entries()) {
    const row = implementation.rows.find(r => r.number === number);
    const issue = report.issues.find(i => i.number === number);
    assert(row?.plan?.route === "refactor" && row.plan.hash === plan && issue.latest?.id === row.plan.id && issue.offlineOnly);
    assert(typeof name === "string" && /^[\p{L}\p{N} 、，。（）]{1,100}$/u.test(name) && name.trim());
    assert(!rows.some(r => r.number === number));
    rows.push({ ...row, name, label: "T" + (index + 1), parent: implementation.id, kind: "offline" });
  }
  return save(state, { kind: "combined", pr, revision, main: report.main, at: report.at,
    repository: report.repository, parents: { P: product.id, T: implementation.id }, rows });
}

// Rebuild both complete tables, including unselected rows. An unrelated main
// advance does not change a proposal, but a changed or closed research PR does.
function checkCombined(sheet, issues, state, source) {
  const scratch = { directions: state.directions };
  const report = { issues, main: sheet.main, at: sheet.at, repository: source.repository, missing: [],
    followup: source.prs.filter(p => p.state === "open").map(p => ({ number: p.number, head: p.head.sha })) };
  report.sheet = freezeSheet(scratch, report);
  const technical = sheet.rows.filter(r => r.kind === "offline").map(r =>
    ({ number: r.number, plan: r.plan.hash, name: r.name }));
  const current = prepare(scratch, report, { revision: sheet.revision, pr: sheet.pr, technical });
  assert.deepEqual(current, sheet);
  for (const id of Object.values(current.parents)) {
    const original = state.sheets[id];
    assert.deepEqual({ ...original, at: sheet.at }, scratch.sheets[id]);
  }
}

export function sheetText(sheet) {
  if (sheet.kind === "proposal") return proposalText(sheet);
  if (sheet.kind === "combined") return [
    "待决定 · " + sheet.at + " · 清单 " + sheet.id,
    "产品仅选方向 · PR #" + sheet.pr + " · " + sheet.revision,
    ...sheet.rows.filter(r => r.kind === "direction").map(r => r.label + " #" + r.number + " " + r.name + " · " + r.scope),
    "技术仅限隔离离线验证 · 基线 " + sheet.main,
    ...sheet.rows.filter(r => r.kind === "offline").map(r => r.label + " #" + r.number + " " + r.name),
    "不授权产品开发、真实账号操作、派工、合并或发布。可回复“同意 P1，保留 T1”，保留即暂缓，未列项不变。",
  ].join("\n");
  const direction = sheet.kind === "direction";
  return [
    (direction ? "方向选择" : "实施方案") + " · " + sheet.at + " · 清单 " + sheet.id,
    "版本 " + (sheet.revision ?? sheet.main),
    ...(sheet.upgradeRequired ? ["旧快照仅供核查，先在线对账后重新生成"] : []),
    ...sheet.rows.map(row => {
      const source = sheet.repository ? "https://github.com/" + sheet.repository + "/issues/" + row.number : "";
      const content = direction ? [row.name, row.scope, row.tradeoff, row.checks].join(" · ") :
        row.plan.route + " · 复核原方案 " + row.plan.id + (row.plan.route === "refactor" ? " · 按原范围核实阶段，离线验证不得实施或发布" : "");
      return row.position + " · " + content + " " + source + (direction ? "" : "#issuecomment-" + row.plan.id);
    }),
    ...(direction ? ["只批方向，官方双端和接收端待核对，实施、实际互动和发布另行授权"] : []),
    ...(!sheet.upgradeRequired && sheet.rows.length ? ["按本表序号回复批准、暂缓或拒绝，例如“暂缓 1”"] : []),
  ].join("\n");
}

// A receipt records the original answer. Recompute its applicability without
// changing the frozen rows, event or keys used to validate late replies.
function currentCard(sheet, report) {
  return sheet?.revision && ((!sheet.pr && report.main === sheet.revision) ||
    report.followup?.some(p => (!sheet.pr || p.number === sheet.pr) && p.head === sheet.revision));
}

function replyOrigins(state, currentMain) {
  const origins = new Map();
  for (const event of Object.values(state.events)) {
    for (const r of event.receipts ?? []) origins.set(r.id, event.sheet);
  }
  return r => {
    const sheet = origins.get(r.id) ?? null;
    const original = state.sheets?.[sheet];
    const main = (sheet ? original?.main : r.main) ?? null;
    const missing = !origins.has(r.id) || (sheet !== null && !original);
    return { sheet, original, main, missing, changedBase: !missing && sha(main) && main !== currentMain };
  };
}

export function reconcileReplies(state, report) {
  const origin = replyOrigins(state, report.main);
  let editionStatus;
  report.research = Object.values(state.events).filter(e => e.action === "先预研");
  function describe(r, i) {
    const { sheet, original, main, missing, changedBase } = origin(r);
    const revision = original?.revision ?? null;
    const product = r.kind === "direction";
    let reason = null;
    if (missing) reason = "缺少原记录";
    else if (r.action === "撤回") reason = "已撤回";
    else if (r.edition) {
      if (editionStatus === undefined) editionStatus = editionReason(state.sheets?.[editionId], report);
      const row = edition.rows.find(row => row.label === r.label && row.number === r.number);
      reason = editionStatus || (sheet !== editionId || r.edition !== sheet || !row ? "缺少原表" :
        rowReason(row, i, report.main));
      if (r.historyOnly) reason ??= "仅核对原回复，无许可";
      if (r.frozen) reason ??= "原范围已冻结";
      if (reason && r.action === "批准") r.frozen = true;
    } else if (revision && original.repository && !researchRevision(revision)) reason = "研究原件待核";
    else if (!i?.open || i.hold || report.upgradeRequired) reason = "原单或快照待核";
    else if (r.scope !== i.scope) reason = !i.plan && r.kind === "offline" ? "提案撤回或缺失" : "范围或方案变化";
    else if (i.fingerprint !== r.fingerprint || r.frozen) reason = "讨论或关联变化";
    else if (product && !currentCard(original, report)) reason = "研究版本变化或关闭";
    else if (!product && r.action === "批准" && (r.kind === "offline" || i.type === "Refactor")) {
      if (!sha(main)) reason = "缺少原基线";
      else if (changedBase) reason = "仅限原基线，核对差异";
    }
    return { status: reason ? "历史待核" : "已表态", reason, kind: r.kind, action: r.action, receipt: r.id,
      registeredAt: r.date, sheet, main, revision, originalLabel: r.label ?? null,
      ...(r.edition ? { edition: r.edition, choice: r.choice, sourceAt: r.sourceAt, historyOnly: !!r.historyOnly } : {}) };
  }
  report.directions = {};
  for (const r of Object.values(state.directions ?? {})) {
    const i = report.issues.find(i => i.number === r.number);
    report.directions[r.number] = { ...r, ...describe(r, i) };
  }
  for (const i of report.issues) {
    const r = state.decisions[i.number];
    if (!r) continue;
    i.reply = describe(r, i);
    if (i.reply.reason && i.ownerDecision === "批准" && (r.kind === "offline" || i.type === "Refactor")) {
      i.frozen = true;
      i.confirmed = false;
      i.ownerDecision = null;
      if (["已批离线验证", "已批准", "已批准待核实"].includes(i.state)) {
        i.state = "历史待核";
        i.next = i.reply.reason;
        // A pre-upgrade cached task can still carry the old approval text.
        const task = report.tasks?.find(t => t.issue === i.number && !t.work);
        if (task) Object.assign(task, { role: "Manager", state: i.state, next: i.next });
      }
    }
  }
}

function originText(reply, length) {
  return (reply.sheet ? "原表 " + reply.sheet.slice(0, length) : "单号") +
    " · 登记 " + reply.registeredAt + " · 原基线 " + (reply.main ?? "未知").slice(0, 12) +
    (reply.revision ? " · 研究 " + reply.revision.slice(0, 12) : "");
}

export function replyText(reply) {
  return reply.status + " · " + (reply.reason ?? reply.choice ?? reply.action) + " · " + originText(reply, 12);
}

// Preserve the exact presentation separately from the current checklist.
export function checklist(sheet, report) {
  const graphic = sheet.kind === "proposal";
  const issueWithEdition = graphic && editionReason(sheet, report);
  const inherited = !graphic && sheet.repository && sheet.revision && !researchRevision(sheet.revision);
  const rows = sheet.rows.map(row => {
    const { number, label = String(row.position) } = row;
    const i = report.issues.find(issue => issue.number === number);
    const product = graphic ? !row.plan : (row.kind ?? sheet.kind) === "direction";
    const reply = product ? report.directions[number] : i?.reply;
    let reason = reply?.reason;
    if (graphic) reason ??= issueWithEdition || rowReason(row, i, report.main) ||
      (reply && reply.edition !== sheet.id ? "另有其他原件的回复" : null);
    else if (inherited) reason ??= "研究原件待核";
    else if (reply?.edition) reason ??= "另有图文原稿回复";
    else if (report.upgradeRequired || !i?.open || i.hold || i.scope !== row.scopeHash) reason ??= "原单或范围变化";
    else if (product && (!currentCard(sheet, report) || (reply && reply.revision !== sheet.revision))) reason = "研究版本变化或关闭";
    else if (!product && (i.offlineOnly || i.type === "Refactor") && sheet.main !== report.main &&
      (!reply || reply.action === "批准")) reason ??= "本表基线已变化";
    else if (!product && i.planStage === "unknown") reason = "技术阶段待核";
    else if (!reply && (i.sheetKey ?? i.key) !== row.key) reason = "原表上下文变化";
    const status = reason ? "历史待核" : reply?.status ?? "本机无记录";
    return { ...reply, label, number, status, reason: reason ?? null,
      kind: reply?.kind ?? (product ? "direction" : graphic ? "offline" : i?.planStage ?? null) };
  });
  const pending = rows.filter(r => r.status === "本机无记录");
  const sources = [...new Set(rows.filter(r => r.receipt).map(r => originText(r)))];
  const lines = [
    "回复核对 · 快照 " + report.at + " · 清单 " + sheet.id,
    "当前主干 " + report.main,
    ...(graphic ? ["图文原件 " + "https://github.com/" + sheet.repository + "/blob/" + sheet.revision + "/" + sheet.path + "/README.md"] : []),
    ...(pending.length ? [(sources.length ? "待决定候选 " : "待核对 ") + pending.map(r => r.label).join("、") +
      " · 本机无记录，先核对原会话与送达状态"] : []),
    ...(sheet.revision ? ["产品仅选方向 · " + sheet.revision] : []),
    ...rows.map((r, index) => {
      const row = sheet.rows[index];
      const title = r.label + " #" + r.number + (sheet.kind === "implementation" && r.kind === "offline" ? " 仅离线验证" : "");
      if (r.receipt) return title + " · " + r.status + " · " +
        (r.reason && r.choice && r.edition === sheet.id ? "原答「" + r.choice + "」· " : "") + (r.reason ?? r.choice ?? r.action) +
        " [" + (sources.indexOf(originText(r)) + 1) + "]";
      if (r.reason) return title + " · 历史待核 · " + r.reason + (graphic ? " · 本机无记录" : "");
      const details = sheet.kind === "direction" ? [row.name, row.scope, row.tradeoff, row.checks].join(" · ") :
        row.name ? row.name + (row.scope ? " · " + row.scope : "") : row.plan.route + " 方案 " + row.plan.id;
      return title + " " + details + (graphic && !row.plan ? " · 建议「" + row.recommended + "」或备选「" + row.alternative + "」" : "");
    }),
    ...sources.map((text, n) => "[" + (n + 1) + "] " + text),
    ...(graphic || sheet.kind === "combined" ? ["技术仅限隔离离线验证 · 本表基线 " + sheet.main] : []),
    "仅供核对，不授权实施、真实账号操作、派工或发布。迟到回复只查原表。",
  ];
  return { responses: rows, currentMain: report.main, brief: lines.join("\n"), originalBrief: sheetText(sheet) };
}

export function parseReply(text, rows) {
  assert(typeof text === "string" && text.length <= 512);
  const labels = rows.map(row => row.label ?? String(row.position));
  const selected = [];
  for (const clause of text.split("，")) {
    const m = /^(批准|同意|暂缓|保留|拒绝) ?([PT0-9、–-]+)$/.exec(clause);
    assert(m);
    const action = ({ 同意: "批准", 保留: "暂缓" })[m[1]] ?? m[1];
    for (const part of m[2].split("、")) {
      const range = part.split(/[–-]/);
      const [first, last = first] = range;
      const start = labels.indexOf(first), end = labels.indexOf(last);
      assert(range.length <= 2 && start >= 0 && start <= end);
      if (rows[start].label) assert(first[0] === last[0]);
      for (let pos = start; pos <= end; pos++) {
        assert(!selected.some(entry => entry.number === rows[pos].number));
        selected.push({ ...rows[pos], action });
      }
    }
  }
  return selected;
}

function eligible(i) {
  return i.open && !i.hold && !i.duplicate.length && !i.evidence.duplicate &&
    !i.evidence.missing && !i.evidence.claimed && !i.links.some(p => p.direct && p.state === "open");
}

// Manager transcribes only explicit, named selections from the original.
// Registration order is not evidence of when the owner made a choice.
function namedChoices(input, issues, state, source) {
  const { sheet, choices, sourceAt } = input;
  assert(hash(sheet) && input.checked === true && new Date(sourceAt).toISOString() === sourceAt && Date.parse(sourceAt) <= Date.now());
  if (input.action === "先预研") return [];
  const original = state.sheets?.[sheet];
  assert(sheet === editionId && original && Array.isArray(choices) && choices.length);
  const report = { issues, main: source.main, repository: source.repository, missing: [],
    followup: source.prs.filter(p => p.state === "open").map(p => ({ number: p.number, head: p.head.sha })) };
  const reason = editionReason(original, report);
  const historyOnly = reason === archived;
  if (historyOnly) {
    const { id, at } = input.outbound;
    assert.deepEqual(input.outbound, { id, at });
    assert(hash(id) && id !== sheet && id !== input.event && !state.events[id]);
    assert(new Date(at).toISOString() === at && at <= sourceAt && Date.parse(at) <= Date.parse(verifyEdition(report).mergedAt));
    for (const e of Object.values(state.events)) {
      if (e.sheet === sheet && e.outbound) assert.deepEqual(e.outbound, input.outbound);
    }
  } else assert(!input.outbound);
  if (!reason || historyOnly) {
    const created = Number(run("git", ["show", "-s", "--format=%ct", edition.revision])) * 1000;
    assert(Date.parse(input.outbound?.at ?? sourceAt) >= created);
  }
  const selected = new Set();
  return choices.map(entry => {
    const { label, choice } = entry;
    const row = edition.rows.find(r => r.label === label);
    assert(row && !selected.has(label));
    selected.add(label);
    const i = issues.find(i => i.number === row.number);
    const prior = (row.plan ? state.decisions : state.directions)?.[row.number];
    const action = ["暂缓", "拒绝", "撤回"].includes(choice) ? choice : "批准";
    assert.deepEqual(entry, { label, choice, ...(prior ? { previous: prior.id } : {}),
      ...(row.plan && action === "批准" ? { base: edition.main } : {}) });
    if (prior) {
      assert(prior.edition === sheet && (prior.choice !== choice || prior.frozen) && sourceAt > prior.sourceAt);
      assert(Object.values(state.events).some(e => e.sheet === sheet && e.receipts.some(r => r.id === prior.id)));
    }
    if (action === "撤回") assert(prior);
    else {
      assert((!reason || historyOnly) && !rowReason(row, i, source.main, historyOnly) && eligible(i));
      if (action === "批准") {
        if (row.plan) assert(choice === "批准离线对照");
        else assert(!i.ownerDecision && [row.recommended, row.alternative].includes(choice));
      }
    }
    // Keep the exact historical choice but never persist an approval action.
    return { label, choice, action: historyOnly && action !== "撤回" ? null : action, number: row.number,
      kind: row.plan ? "offline" : "direction",
      key: i.sheetKey ?? i.key, previous: prior?.id ?? null, proposal: digest([sheet, row]) };
  });
}

export function decide(input, issues, state, source) {
  assert(input.source === "owner-session" && hash(input.event));
  assert(!Object.values(state.events).some(e => e.outbound?.id === input.event));
  const named = input.choices !== undefined || input.action === "先预研";
  if (named) {
    assert.deepEqual(Object.keys(input).sort(),
      [input.action === "先预研" ? "action" : "choices", "checked", "event", "sheet", "source", "sourceAt",
        ...(input.choices && input.outbound ? ["outbound"] : [])].sort());
  } else {
    assert(typeof input.reply === "string");
    assert.deepEqual(Object.keys(input).sort(), input.sheet !== undefined ?
      ["event", "reply", "sheet", "source"] : ["event", "key", "reply", "source"]);
  }
  const id = named ? digest([project, input.event, input.sheet, input.checked, input.sourceAt, input.action, input.choices, input.outbound]) :
    digest([project, input.event, input.reply, input.key, input.sheet]);
  const replay = state.events[input.event];
  if (replay) {
    assert.equal(replay.id, id);
    return replay;
  }
  let selected, kind;
  if (named) selected = namedChoices(input, issues, state, source);
  else if (input.sheet !== undefined) {
    assert(hash(input.sheet) && !input.key);
    const sheet = state.sheets[input.sheet];
    assert(sheet && !sheet.upgradeRequired);
    kind = sheet.kind;
    assert(["direction", "implementation", "combined"].includes(kind));
    if (kind === "direction" && sheet.repository) assert(researchRevision(sheet.revision));
    if (kind === "combined") checkCombined(sheet, issues, state, source);
    selected = parseReply(input.reply, sheet.rows);
  } else {
    const m = /^(批准|暂缓|拒绝) #([1-9]\d*)$/.exec(input.reply);
    assert(m);
    kind = "implementation";
    selected = [{ number: Number(m[2]), key: input.key, action: m[1] }];
  }
  const date = new Date().toISOString();
  const origin = replyOrigins(state, source.main);
  const receipts = selected.map(({ number, key, action, proposal, previous, kind: rowKind = kind, label, parent, position, choice }) => {
    const i = issues.find(issue => issue.number === number);
    assert(i && (i.open || action === "撤回") && (input.sheet ? i.sheetKey ?? i.key : i.key) === key && i.type !== "Reference");
    const target = named ? rowKind : rowKind === "direction" ? "direction" :
      i.offlineOnly ? "offline" : "implementation";
    if (!named) {
      const prior = (target === "direction" ? state.directions : state.decisions)?.[number];
      assert(!prior?.edition);
      if (target === "direction") assert(previous === (prior?.id ?? null));
      if (action === "批准") assert(!edition.rows.some(r => r.number === number && r.plan &&
        (r.comment === i.plan?.id || r.plan === i.plan?.hash)));
    }
    if (!named && action === "批准") {
      if (target === "implementation" || target === "offline") {
        assert(eligible(i) && i.planStage === target);
        assert(i.plan && i.latest?.id === i.plan.id);
        const prior = state.decisions[number];
        // A late first reply can be recorded as history. A replacement must
        // bind the current SHA, either through the single key or its sheet.
        if (target === "offline" && prior && input.sheet) assert(state.sheets[input.sheet].main === source.main);
        if (i.ownerDecision === action) {
          assert(target === "offline" && i.state === "已批离线验证" && origin(prior).changedBase);
        } else {
          assert(["待本人批复", "暂缓", "拒绝"].includes(i.state));
        }
      } else {
        assert(i.type === "Feature" && !i.hold && !i.ownerDecision);
      }
    }
    return { number, kind: target, action, scope: i.scope, fingerprint: i.fingerprint, date,
      ...(!input.sheet && i.sheetKey ? { main: source.main } : {}),
      ...(named ? { label, choice, previous, edition: input.sheet, sourceAt: input.sourceAt } :
        label ? { label, parent, position } : {}),
      ...(input.outbound ? { historyOnly: true } : {}),
      id: digest([id, number]), proposal: proposal ?? i.plan?.hash ?? null };
  });
  // All selections must still match. An invalid selection cannot commit a prefix.
  state.directions ??= {};
  for (const receipt of receipts) {
    const target = receipt.kind === "direction" ? state.directions : state.decisions;
    target[receipt.number] = { ...receipt };
  }
  return state.events[input.event] = { id, event: input.event, sheet: input.sheet ?? null, date, receipts,
    ...(input.outbound ? { outbound: input.outbound } : {}),
    ...(named ? { sourceAt: input.sourceAt, ...(input.action ? { action: input.action } : {}) } : {}) };
}

export function confirm(input, issues, state, comments) {
  const i = issues.find(issue => issue.number === input.issue);
  if (i?.confirmed && state.decisions[i.number].confirmation === digest(input)) return;
  assert(i && eligible(i) && i.key === input.key && i.ownerDecision === "批准" && i.receipt === input.receipt);
  const note = comments.get(i.number).find(c => c.id === input.comment);
  assert(note?.author_association === "OWNER" && note.body.split(/\r?\n/)[0] === "IM-DECISION/1 批准 " + i.receipt);
  assert(input.scope === i.scope && input.checked === true && i.plan && !i.confirmed);
  assert(i.state === "已批准待核实" && i.latest.id === note.id);
  Object.assign(state.decisions[i.number], { confirmation: digest(input), frozen: false, comment: note.id, fingerprint: i.fingerprint });
}

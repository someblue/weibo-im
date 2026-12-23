import { strict as assert } from "node:assert";
import { digest, project, run, sha } from "./github.mjs";

export const hash = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

// Product copy comes from a fixed commit. Never interpolate Issue/PR prose.
export function productCards(revision, repository) {
  assert(sha(revision) && repository);
  const file = run("git", ["show", revision + ":docs/product/research/README.md"]);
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
    return { ...item, position: index + 1, key: i.key, scopeHash: i.scope, plan: i.plan,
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

export function decide(input, issues, state, source) {
  assert(input.source === "owner-session" && hash(input.event) && typeof input.reply === "string");
  if (input.sheet !== undefined) assert.deepEqual(Object.keys(input).sort(), ["event", "reply", "sheet", "source"]);
  const id = digest([project, input.event, input.reply, input.key, input.sheet]);
  const replay = state.events[input.event];
  if (replay) {
    assert.equal(replay.id, id);
    return replay;
  }
  let selected, kind;
  if (input.sheet !== undefined) {
    assert(hash(input.sheet) && !input.key);
    const sheet = state.sheets[input.sheet];
    assert(sheet && !sheet.upgradeRequired);
    kind = sheet.kind;
    if (kind === "combined") checkCombined(sheet, issues, state, source);
    selected = parseReply(input.reply, sheet.rows);
  } else {
    const m = /^(批准|暂缓|拒绝) #([1-9]\d*)$/.exec(input.reply);
    assert(m);
    kind = "implementation";
    selected = [{ number: Number(m[2]), key: input.key, action: m[1] }];
  }
  const date = new Date().toISOString();
  const receipts = selected.map(({ number, key, action, proposal, previous, kind: rowKind = kind, label, parent, position }) => {
    const i = issues.find(issue => issue.number === number);
    assert(i?.open && i.key === key && i.type !== "Reference");
    const target = rowKind === "direction" ? "direction" :
      i.offlineOnly ? "offline" : "implementation";
    if (target === "direction") assert(previous === (state.directions?.[number]?.id ?? null));
    if (action === "批准") {
      if (target === "implementation" || target === "offline") {
        assert(eligible(i) && i.planStage === target);
        assert(i.plan && i.latest?.id === i.plan.id && i.ownerDecision !== action);
        assert(["待本人批复", "暂缓", "拒绝"].includes(i.state));
      } else {
        assert(i.type === "Feature" && !i.hold && !i.ownerDecision);
      }
    }
    return { number, kind: target, action, scope: i.scope, fingerprint: i.fingerprint, date,
      ...(label ? { label, parent, position } : {}),
      id: digest([id, number]), proposal: proposal ?? i.plan?.hash ?? null };
  });
  // All selections must still match. An invalid selection cannot commit a prefix.
  state.directions ??= {};
  for (const receipt of receipts) {
    const target = receipt.kind === "direction" ? state.directions : state.decisions;
    target[receipt.number] = { ...receipt };
  }
  return state.events[input.event] = { id, event: input.event, sheet: input.sheet ?? null, date, receipts };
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

import { digest, project } from "./github.mjs";

const routes = {
  bug: "Bug", parity: "Feature", extension: "Feature", refactor: "Refactor",
};

function classify(row, labels) {
  const title = row.title;
  if (/常驻参考/.test(row.body) && labels.includes("documentation")) return "Reference";
  const kinds = [
    [/^\[bug\]|丢消息|消息不全/i.test(title) || labels.includes("bug"), "Bug"],
    [/^\[(feature|enhancement|需求)\]/i.test(title) || labels.includes("enhancement"), "Feature"],
    [/^\[(refactor|重构)\]/i.test(title) || labels.includes("refactor"), "Refactor"],
  ].filter(([match]) => match);
  return kinds.length === 1 ? kinds[0][1] : "Unknown";
}

function proposal(note, type) {
  if (note?.author_association !== "OWNER") return null;
  const lines = note.body.trim().split(/\r?\n/);
  const route = /^IM-PLAN\/1 (bug|parity|extension|refactor)$/.exec(lines[0])?.[1];
  if (!route || routes[route] !== type) return null;
  const fields = {
    bug: ["复现", "根因", "回归"], parity: ["移动端", "网页端", "取舍"],
    extension: ["场景", "替代", "风险"], refactor: ["边界", "迁移", "回滚"],
  };
  const keys = ["范围", "非目标", "验收", ...fields[route]];
  if (lines.length !== keys.length + 1 || !keys.every((key, i) =>
    lines[i + 1].startsWith(key + "：") && lines[i + 1].slice(key.length + 1).trim())) return null;
  // The scope line is already covered by the proposal hash. Keep the
  // derived ceiling outside the frozen plan so existing sheet IDs survive.
  const scope = lines[1].slice("范围：".length).trim();
  let planStage = "implementation";
  if (/^(?:在独立分支)?离线验证\S/.test(scope)) planStage = "offline";
  else if (route === "refactor" && (!/^客户端实施：\S/.test(scope) || scope.includes("离线验证"))) planStage = "unknown";
  return { plan: { route, id: note.id, hash: digest(lines), at: note.updated_at }, planStage };
}

function mentions(text) {
  return [...text.matchAll(/(?:^|[^\w/])#([1-9]\d*)\b/g)].map(m => Number(m[1]));
}

function relatedPRs(source, number, included, work, checks) {
  return source.prs.flatMap(pr => {
    const body = (pr.body ?? "").replace(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/([1-9]\d*)\b/gi,
      (url, repo, n) => repo.toLowerCase() === source.repository?.toLowerCase() ? "#" + n : url);
    if (!mentions(body).includes(number)) return [];
    const lines = body.split(/\r?\n/);
    const closing = lines.some(line =>
      new RegExp("(?:^|,\\s*)(?:Closes?|Fixes|Resolves)\\s+#" + number + "\\b", "i").test(line));
    const reference = lines.some(line => /^Refs?\s+/i.test(line) && mentions(line).includes(number));
    // Refs is not a claim. Corroborate the exact revision with the local
    // handoff or an Issue-side merge record before requesting verification.
    const recorded = work.some(w => w.issues.includes(number) && w.candidate &&
      (w.candidate === pr.head.sha || (pr.merged_at && w.candidate === pr.merge_commit_sha)));
    const backlink = pr.merged_at && source.comments.get(number).some(c => c.author_association === "OWNER" &&
      c.body.includes(pr.merge_commit_sha) && (mentions(c.body).includes(pr.number) ||
      c.body.includes("/pull/" + pr.number)));
    const verified = checks.some(c => c.kind === "partial" && c.pr === pr.number && c.issues.includes(number));
    const direct = !pr.docsOnly && (closing || recorded || (reference && (!!backlink || verified)));
    const discussion = source.comments.get(pr.number);
    return [{
      number: pr.number, state: pr.state, direct, reference, docsOnly: !!pr.docsOnly, main: pr.base.ref === "main",
      mergedAt: pr.merged_at, merge: pr.merged_at ? pr.merge_commit_sha : null, head: pr.head.sha,
      included: !!pr.merged_at && included.has(pr.merge_commit_sha),
      partial: (direct && !closing) || lines.some(line => mentions(line).includes(number) &&
        /仅包含|仅提供|部分实现|底层能力|未覆盖/.test(line)),
      pending: /待补验|未实测|未验证|未验收|待验收/.test(body),
      discussion: discussion.at(-1)?.id ?? null,
      claim: digest(body),
      revision: digest([body, discussion.map(c => [c.id, c.updated_at, c.body])]),
    }];
  }).sort((a, b) => a.number - b.number);
}

function titleKey(title) {
  const clean = title => title.normalize("NFKC").toLowerCase()
    .replace(/^\[[^\]]*\]/, "").replace(/[^\p{L}\p{N}]/gu, "").slice(0, 180);
  const text = clean(title);
  const chars = [...text];
  return { text, pairs: new Set(chars.slice(1).map((c, i) => chars[i] + c)) };
}

function similar(a, b) {
  if (!a.text || !b.text) return false;
  if (a.text === b.text) return true;
  let shared = 0;
  for (const pair of a.pairs) if (b.pairs.has(pair)) shared++;
  return shared >= 4 && 2 * shared >= 0.7 * (a.pairs.size + b.pairs.size);
}

function nextStep(issue) {
  const { type, plan, links, hold, ownerDecision, duplicate, open, evidence } = issue;
  const phase = (state, next, bugStage = null) => ({ state, next, bugStage: type === "Bug" ? bugStage : null });
  if (type === "Reference") return phase("常驻参考", "核对规范变更");
  if (!open) return phase("已关闭", "仅留索引，关闭不证明通过");
  if (hold) return phase(hold, "保留决定，恢复需新方案和本人确认");
  if (ownerDecision === "拒绝" || ownerDecision === "暂缓") return phase(ownerDecision, "停工，等待本人变更决定");
  if (links.some(p => p.direct && p.state === "open")) return phase("已有 PR", "核对关联、CI 和审查，不重派", 4);
  if (links.some(p => p.direct && p.main && p.merge &&
    !(p.partial && Date.parse(plan?.at) > Date.parse(p.mergedAt)))) {
    return phase("已合入待验", "核实覆盖范围和平台缺口，独立复验", 5);
  }
  if (type === "Unknown") return phase("待核实", "核实类型和范围");
  if (duplicate.length || evidence.duplicate) return phase("疑似重复", "核对原单和差异，不自动合并", 1);
  if (evidence.claimed) return phase("已有认领", "核对负责人和进度，不重派");
  if (evidence.missing) return phase("待核实", "补齐缺失信息，复核范围", 1);
  if (issue.planStage === "unknown") return phase("待核实", "明确重构范围是离线验证还是客户端实施");
  if (ownerDecision === "批准" && issue.frozen) return phase("已批准待核实", "复核变化和回写回执，冻结草案", 3);
  if (plan && (issue.latest?.id === plan.id || issue.confirmed)) {
    if (ownerDecision === "批准" && issue.offlineOnly) return phase("已批离线验证", "仅限隔离数据，核实出站与授权，禁止联网或产品实施");
    if (ownerDecision === "批准") return phase("已批准", "待核对授权回写、依赖、隔离与当前基线，未派工", 4);
    return phase("待本人批复", issue.offlineOnly ? "仅限隔离离线验证，禁止客户端实施和发布" : "核对方案、非目标及验收条件", 3);
  }
  if (ownerDecision === "批准") return phase("已批准待核实", "有后续讨论，先复核范围，冻结草案", 3);
  if (evidence.approval) return phase("批复记录待核实", "核对原始批复与范围，不据此重派", 3);
  if (type === "Bug") {
    if (evidence.reproduced) return phase("待定位", "已有复现线索，分层定位并补反例", 2);
    return phase("待核实", "核实版本、复现与缺失链路", 1);
  }
  if (type === "Refactor") return phase("技术方案待批", "补边界、迁移、回滚和行为等价证据");
  if (links.some(p => p.partial)) return phase("部分关联待核实", "区分已交付底层与剩余交互，核实来源再预研");
  return phase("待预研", evidence.extension ? "拓展候选，核实场景、替代和风险" : "核对移动端和网页，区分原版与拓展");
}

export function triage(source, history, decisions = {}, work = [], checks = []) {
  const issues = source.records.filter(r => !r.pull_request);
  const titles = new Map(issues.map(r => [r.number, titleKey(r.title)]));
  return issues.map(row => {
    const { number, title, body = "" } = row;
    const labels = row.labels.map(l => l.name);
    const type = classify(row, labels);
    const comments = source.comments.get(number);
    const latest = comments.filter(c => c.body.trim()).at(-1);
    const owner = comments.filter(c => c.author_association === "OWNER" && c.body.trim());
    const { plan = null, planStage = null } = proposal(owner.findLast(c =>
      c.body.trimStart().startsWith("IM-PLAN/")), type) ?? {};
    const discussion = [body, ...comments.map(c => c.body)].join("\n");
    const ownerText = [row.author_association === "OWNER" ? body : "", ...owner.map(c => c.body)].join("\n");
    const holdText = [row.author_association === "OWNER" ? body : "", ...owner.map(c => c.body)]
      .findLast(text => /需求暂缓|决定暂不|不进入开发|决定拒绝|明确不采纳|^IM-DECISION\/1 (拒绝|暂缓)|^IM-PLAN\//.test(text));
    const hold = labels.includes("wontfix") || /决定拒绝|明确不采纳|^IM-DECISION\/1 拒绝/.test(holdText) ? "拒绝记录" :
      holdText && /需求暂缓|决定暂不|不进入开发|^IM-DECISION\/1 暂缓/.test(holdText) ? "暂缓记录" : null;
    const links = relatedPRs(source, number, history.included, work, checks);
    const refs = new Set(mentions(discussion));
    const related = issues.filter(r => r.number !== number && refs.has(r.number)).map(r => r.number);
    const duplicate = issues.filter(r => r.number !== number && similar(titles.get(number), titles.get(r.number))).map(r => r.number);
    const evidence = {
      claimed: !!row.assignees?.length,
      missing: labels.includes("needs-info"),
      duplicate: labels.includes("duplicate"),
      approval: /用户.{0,30}(明确确认|确认首版|已确认方案)|维护者.{0,20}(明确选择|确认合入)|^IM-DECISION\/1 批准/m.test(ownerText),
      reproduced: /复现了|已复现|差异再次确认|最短复现片段/.test(ownerText),
      extension: /多账号|字体大小|字号设置|桌面独有/.test(title),
      pending: /待补验|未实测|未验证|未验收|待验收|留待后续/.test(ownerText) || links.some(p => p.pending),
      acceptance: /验收通过|独立验收.{0,16}通过|独立复验通过/.test(ownerText),
      support: labels.includes("source:wechat") || labels.includes("source:weibosupport"),
    };
    // A product decision follows a specific proposal, not a moving main SHA.
    const scope = digest([project, row.id, title, body, type, plan]);
    const previous = decisions[number];
    const ownerDecision = previous?.scope === scope &&
      (previous.action !== "批准" || previous.kind === planStage) ? previous.action : null;
    const context = links.filter(p => p.direct).map(p => [p.number, p.head, p.merge, p.partial, p.state]);
    const notes = comments.map(c => [c.id, c.updated_at, c.author_association, c.body]);
    const orderScope = digest([scope, row.state, labels, evidence.claimed, notes, duplicate]);
    const fingerprint = digest([scope, row.state, row.updated_at, labels, evidence.claimed, notes, context, duplicate]);
    const frozen = ownerDecision === "批准" && (previous.frozen || previous.fingerprint !== fingerprint);
    const confirmed = !frozen && ownerDecision === "批准" && !!previous.comment;
    // Tables already bind their main. A single technical reply has no table,
    // so bind its displayed key to the SHA without changing any table keys.
    const key = digest([fingerprint, previous?.id, !!frozen, confirmed]).slice(0, 16);
    const technical = type === "Refactor" || planStage === "offline";
    const issue = {
      frozen: !!frozen, confirmed, planStage, offlineOnly: planStage === "offline",
      number, type, open: row.state === "open", updated: row.updated_at,
      latest: latest ? { id: latest.id, updated: latest.updated_at } : null,
      ownerNote: owner.at(-1)?.id ?? null, hold, plan, links, related, duplicate, evidence,
      scope, orderScope, fingerprint, revision: digest([fingerprint, links]), ownerDecision, receipt: ownerDecision ? previous.id : null,
      ...(technical ? { sheetKey: key, key: digest([key, source.main]).slice(0, 16) } : { key }),
    };
    return { ...issue, ...nextStep(issue) };
  });
}

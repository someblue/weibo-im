import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { digest, project, run, sha } from "./github.mjs";

// The trusted checkout supplies the reviewed choices. Input cannot select a
// different file, change the wording or substitute another open PR.
export const edition = JSON.parse(readFileSync(new URL("../../docs/delivery-proposals.json", import.meta.url)));
export const editionId = digest([project, { ...edition, at: null }]);
export const archived = "图文稿已合入，仅供核对";
const planUrl = row => "https://github.com/" + edition.repository + "/issues/" + row.number + "#issuecomment-" + row.comment;

function verifyFiles() {
  const { revision, main, path, tree, rows } = edition;
  run("git", ["merge-base", "--is-ancestor", main, revision]);
  const root = revision + ":" + path;
  assert.equal(run("git", ["rev-parse", "--verify", root]).trim(), tree);
  const index = run("git", ["show", root + "/README.md"]);
  assert(index.includes("/commit/" + main + ")"));
  const files = [];
  for (const r of rows) {
    assert(index.includes("[" + r.label + "　" + r.name + " #" + r.number + "](" + r.dir + "/README.md)"));
    if (r.plan) {
      const detail = run("git", ["show", root + "/" + r.dir + "/README.md"]);
      assert(detail.includes(planUrl(r) + ")") && detail.includes(main));
    }
    for (const file of r.plan ? ["README.md"] : ["README.md", "preview.png", "detail.png"]) {
      const relative = r.dir + "/" + file;
      assert(index.includes("](" + relative + ")"));
      files.push(root + "/" + relative);
    }
  }
  // Even a tree with the correct ID can lack local blobs in a partial clone.
  const blobs = run("git", ["cat-file", "--batch-check"], files.join("\n") + "\n").trim().split("\n");
  assert.equal(blobs.length, files.length);
  assert(blobs.every(line => /^[a-f0-9]{40} blob [1-9]\d*$/.test(line)));
}

export function verifyEdition(report) {
  assert(report.repository === edition.repository && !report.upgradeRequired);
  verifyFiles();
  const pr = report.issues.flatMap(i => i.links).find(p => p.number === edition.pr);
  assert(pr?.docsOnly && pr.main && pr.head === edition.revision);
  assert(pr.state === "open" || (pr.state === "closed" && sha(pr.merge)));
  return pr;
}

export function editionReason(sheet, report) {
  if (!sheet || sheet.id !== editionId || digest(sheet) !== digest({ id: editionId, ...edition, at: sheet.at })) {
    return "图文原表缺失或变化";
  }
  try {
    const pr = verifyEdition(report);
    if (report.missing.length) return "盘点缺项";
    if (pr.state === "closed") {
      run("git", ["merge-base", "--is-ancestor", edition.revision, pr.merge]);
      run("git", ["merge-base", "--is-ancestor", pr.merge, report.main]);
      for (const rev of [pr.merge, report.main]) {
        assert.equal(run("git", ["rev-parse", "--verify", rev + ":" + edition.path]).trim(), edition.tree);
      }
      return archived;
    }
    if (!report.followup.some(p => p.number === edition.pr && p.head === edition.revision)) return "图文稿待复核";
    return null;
  } catch {
    return "图文原件或研究 PR 待核";
  }
}

export function rowReason(row, issue, main, historyOnly = false) {
  const link = issue?.links.find(p => p.number === edition.pr);
  if (!issue?.open || issue.hold || link?.head !== edition.revision || !link.main || !link.docsOnly ||
      !link.reference || link.direct || link.state !== (historyOnly ? "closed" : "open") ||
      (!(historyOnly && row.plan) && issue.fingerprint !== row.fingerprint)) return "原单、讨论或范围变化";
  if (!row.plan) return issue.type === "Feature" ? null : "产品类型变化";
  if (issue.type !== "Refactor" || !issue.offlineOnly || issue.plan?.route !== "refactor" || issue.plan.hash !== row.plan ||
      issue.plan.id !== row.comment || issue.scope !== row.scopeHash) return "技术方案撤回或变化";
  // Later discussion can accompany a historical answer, never a live permit.
  if (historyOnly) return null;
  if (issue.latest?.id !== row.comment) return "技术讨论已变化";
  return main === edition.main ? null : "仅限原基线，核对差异";
}

export function proposalText(sheet) {
  const root = "https://github.com/" + sheet.repository + "/blob/" + sheet.revision + "/" + sheet.path + "/";
  return [
    "图文原稿 · 清单 " + sheet.id + " · " + root + "README.md",
    "P 仅选方向，T 逐项仅限隔离离线对照 · 指定基线 " + sheet.main,
    ...sheet.rows.map(r => {
      const link = root + r.dir + "/";
      return r.label + " #" + r.number + " " + r.name + " · " + r.scope +
        (r.plan ? " · 原方案 " + planUrl(r) : " · 建议「" + r.recommended + "」或备选「" + r.alternative + "」") +
        "\n" + link + "README.md" + (r.plan ? "" : " · " + link + "preview.png · " + link + "detail.png");
    }),
    "仅供核对原件。未选项不变，不授权实施、联网、真实账号操作、派工或发布。",
  ].join("\n");
}

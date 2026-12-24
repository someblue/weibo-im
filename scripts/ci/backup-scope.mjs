import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

function git(...args) {
  return execFileSync("git", args, { timeout: 30000, stdio: ["ignore", "pipe", "pipe"] });
}

function documentationOrManagement(file) {
  return /^[^/]+\.md$/.test(file) ||
    /^docs\/.+\.(md|png|jpg|gif|html|csv|tsv|txt)$/.test(file) ||
    /^docs\/delivery-\d{4}-\d{2}-\d{2}\.json$/.test(file) ||
    file === ".github/ISSUE_TEMPLATE/bug_report.yml" ||
    file === "scripts/delivery.mjs" ||
    /^scripts\/delivery\/[\w-]+\.mjs$/.test(file) ||
    /^tests\/delivery(?:-[\w-]+)?\.test\.(mjs|ts)$/.test(file);
}

// #74 and #80 added management commands without changing the install or build.
function withoutManagementCommands(revision) {
  const source = git("show", revision + ":package.json").toString();
  const pkg = JSON.parse(source);
  // Avoid ambiguous normalization (including duplicate keys).
  if (JSON.stringify(pkg, null, 2) + "\n" !== source) throw new Error("noncanonical package");
  for (const key of ["delivery", "delivery:brief", "delivery:daily", "test:delivery"]) {
    if (key in pkg.scripts && typeof pkg.scripts[key] !== "string") throw new Error("invalid script");
    delete pkg.scripts[key];
  }
  return JSON.stringify(pkg);
}

function lightDiff(from, to) {
  const raw = git("diff", "--raw", "-z", "--no-renames", "--no-ext-diff", "--no-textconv",
    "--ignore-submodules=none", from, to, "--");
  const fields = new TextDecoder("utf-8", { fatal: true }).decode(raw).split("\0");
  if (fields.pop() !== "" || !fields.length || fields.length % 2) return false;
  for (let i = 0; i < fields.length; i += 2) {
    // Only ordinary files. A rename must qualify at both the old and new paths.
    if (!/^:(000000|100644) (000000|100644) [0-9a-f]+ [0-9a-f]+ [ADM]$/.test(fields[i])) return false;
    const file = fields[i + 1];
    if (file === "package.json") {
      if (withoutManagementCommands(from) !== withoutManagementCommands(to)) return false;
    } else if (/[\x00-\x1f\x7f\\]/u.test(file) || !documentationOrManagement(file)) return false;
  }
  return true;
}

const sha = s => typeof s === "string" && /^[a-f0-9]{40}$/.test(s) && !/^0+$/.test(s);

export function lightChange(name, event, revision) {
  try {
    if (!sha(revision) || git("rev-parse", "HEAD").toString().trim() !== revision) return false;
    if (name === "push") {
      return event.ref === "refs/heads/main" && event.forced === false && event.after === revision &&
        sha(event.before) && lightDiff(event.before, revision);
    }
    if (name !== "pull_request") return false;
    const { base, head } = event.pull_request;
    if (!sha(base.sha) || !sha(head.sha) || !base.repo.id || base.repo.id !== head.repo.id ||
        head.repo.fork !== false) return false;
    // Verify the checkout matches both event parents, then check the PR and actual merge trees.
    const parents = git("show", "-s", "--format=%P", revision).toString().trim();
    if (parents !== base.sha + " " + head.sha) return false;
    const ancestor = git("merge-base", "--all", base.sha, head.sha).toString().trim();
    return sha(ancestor) && lightDiff(ancestor, head.sha) && lightDiff(base.sha, revision);
  } catch {
    return false;
  }
}

if (import.meta.main) {
  const { GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_SHA } = process.env;
  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"));
  console.log(lightChange(GITHUB_EVENT_NAME, event, GITHUB_SHA) ? "light" : "full");
}

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

function git(...args) {
  return execFileSync("git", args, { timeout: 30000, env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
    stdio: ["ignore", "pipe", "pipe"] });
}

function exempt(file) {
  return /^[^/]+\.md$/.test(file) ||
    /^docs\/.+\.(md|png|jpg|gif|html|csv|tsv|txt)$/.test(file) ||
    /^docs\/delivery-\d{4}-\d{2}-\d{2}\.json$/.test(file) ||
    file === "docs/delivery-proposals.json" ||
    file === "docs/testing/mixed-paste/samples.json" ||
    file === ".github/ISSUE_TEMPLATE/bug_report.yml" ||
    file === "tests/e2e/group-notifications.spec.ts" ||
    file === "tests/e2e/screenshots.spec.ts" ||
    file === "scripts/qa/regression.test.mjs" ||
    file === "scripts/delivery.mjs" ||
    /^scripts\/delivery\/[\w-]+\.mjs$/.test(file) ||
    /^tests\/delivery(?:-[\w-]+)?\.test\.(mjs|ts)$/.test(file);
}

// Compare bytes outside the single canonical application version line.
// Never normalize dependencies, scripts, or other Cargo.lock entries.
const versions = new Map([
  ["package.json", /^\{\n  "name": "weibo-im",\n  "version": "\d+\.\d+\.\d+",\n/],
  ["src-tauri/Cargo.toml", /^\[package\]\nname = "weibo-im"\nversion = "\d+\.\d+\.\d+"\n/],
  ["src-tauri/Cargo.lock", /^\[\[package\]\]\nname = "weibo-im"\nversion = "\d+\.\d+\.\d+"\n/m],
]);

export function versionOnly(file, from, to, read) {
  const pattern = versions.get(file);
  if (!pattern) return false;
  const normalize = revision => {
    const bytes = read("show", revision + ":" + file);
    const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return pattern.test(source) ? source.replace(pattern, "<version>\n") : null;
  };
  const original = normalize(from);
  return original !== null && original === normalize(to);
}

// #74 and #80 added management commands without changing the install or build.
function withoutManagementCommands(revision, read) {
  const source = read("show", revision + ":package.json").toString();
  const pkg = JSON.parse(source);
  // Avoid ambiguous normalization (including duplicate keys).
  if (JSON.stringify(pkg, null, 2) + "\n" !== source) throw new Error("noncanonical package");
  for (const key of ["delivery", "delivery:brief", "delivery:daily", "test:delivery"]) {
    if (key in pkg.scripts && typeof pkg.scripts[key] !== "string") throw new Error("invalid script");
    delete pkg.scripts[key];
  }
  return JSON.stringify(pkg);
}

// Evidence uses isolated Git and must see any read error before accepting full scope.
export function lightDiff(from, to, read = git) {
  return everyChange(from, to, file => {
    if (exempt(file) || versionOnly(file, from, to, read)) return true;
    return file === "package.json" && withoutManagementCommands(from, read) === withoutManagementCommands(to, read);
  }, read);
}

export function everyChange(from, to, allowed, read = git) {
  const raw = read("diff", "--raw", "-z", "--no-renames", "--no-ext-diff", "--no-textconv",
    "--ignore-submodules=none", from, to, "--");
  const fields = new TextDecoder("utf-8", { fatal: true }).decode(raw).split("\0");
  if (fields.pop() !== "" || !fields.length || fields.length % 2) return false;
  for (let i = 0; i < fields.length; i += 2) {
    // Only ordinary files. A rename must qualify at both the old and new paths.
    if (!/^:(000000|100644) (000000|100644) [0-9a-f]+ [0-9a-f]+ [ADM]$/.test(fields[i])) return false;
    const file = fields[i + 1];
    if (/[\x00-\x1f\x7f\\]/u.test(file) || !allowed(file, read)) return false;
  }
  return true;
}

const sha = s => typeof s === "string" && /^[a-f0-9]{40}$/.test(s) && !/^0+$/.test(s);

// Verify every first-parent transition. A risky change followed by a revert
// cannot be hidden by comparing only the two endpoint trees.
export function lightPush(before, after, diff = lightDiff) {
  try {
    if (!sha(before) || !sha(after) || before === after) return false;
    const commits = git("rev-list", "--first-parent", "--parents", before + ".." + after)
      .toString().trim().split("\n");
    let current = after;
    for (const row of commits) {
      const [child, parent] = row.split(" ");
      if (child !== current || !sha(parent) || !diff(parent, child)) return false;
      current = parent;
    }
    return current === before;
  } catch {
    return false;
  }
}

export function lightPR(base, head, diff = lightDiff) {
  try {
    if (!sha(base) || !sha(head)) return false;
    const ancestor = git("merge-base", "--all", base, head).toString().trim();
    return sha(ancestor) && diff(ancestor, head);
  } catch {
    return false;
  }
}

export function lightChange(name, event, revision, diff = lightDiff) {
  try {
    if (!sha(revision) || git("rev-parse", "HEAD").toString().trim() !== revision) return false;
    if (name === "push") {
      return event.ref === "refs/heads/main" && event.forced === false && event.after === revision &&
        lightPush(event.before, revision, diff);
    }
    if (name !== "pull_request") return false;
    const { base, head } = event.pull_request;
    if (!sha(base.sha) || !sha(head.sha) || !base.repo.id || base.repo.id !== head.repo.id ||
        head.repo.fork !== false) return false;
    // Verify the checkout matches both event parents, then check the PR and actual merge trees.
    const parents = git("show", "-s", "--format=%P", revision).toString().trim();
    if (parents !== base.sha + " " + head.sha) return false;
    return lightPR(base.sha, head.sha, diff) && diff(base.sha, revision);
  } catch {
    return false;
  }
}

if (import.meta.main) {
  const { GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_SHA } = process.env;
  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"));
  console.log(lightChange(GITHUB_EVENT_NAME, event, GITHUB_SHA) ? "light" : "full");
}

import { lightDiff } from "../ci/backup-scope.mjs";
import { evidence } from "../ci/evidence.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";

export const project = 1356000418;
export const digest = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
export const sha = value => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);

function options(input) {
  return {
    input, encoding: "utf8", timeout: 60000, maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
  };
}

export function run(program, args, input) {
  return execFileSync(program, args, options(input));
}

export function remoteName() {
  const remote = run("git", ["remote", "get-url", "origin"]).trim();
  const name = /^(?:git@github\.com:|https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote)?.[1];
  assert(name);
  return name;
}

export function github() {
  const name = remoteName();
  function api(path = "", paged = false) {
    const flags = paged ? ["--paginate", "--slurp"] : [];
    return JSON.parse(run("gh", ["api", "--hostname", "github.com", "--method", "GET",
      ...flags, "repos/" + name + path]));
  }
  const repo = api();
  assert(repo.id === project && repo.default_branch === "main" && repo.full_name.toLowerCase() === name.toLowerCase());
  api.repository = repo.full_name;
  return api;
}

function unique(rows, key) {
  assert(rows.every(row => Number.isSafeInteger(row[key]) && row[key] > 0));
  assert.equal(new Set(rows.map(row => row[key])).size, rows.length);
  return rows;
}

function docsOnly(pr) {
  if (!sha(pr.base.sha)) return false;
  try {
    const paths = run("git", ["diff", "--no-ext-diff", "--no-renames", "--name-only", "-z",
      pr.base.sha + "..." + pr.head.sha]).split("\0").filter(Boolean);
    return paths.length > 0 && paths.every(p => p.startsWith("docs/") || /^[^/]+\.md$/.test(p));
  } catch {
    return false;
  }
}

// Always reconcile open AND closed records. Counts and a second index read catch
// common races (including page shifts) without relying on an updated_at cursor.
export function collect(api = github()) {
  const head = () => api("/git/ref/heads/main").object.sha;
  const main = head();
  assert(sha(main));
  function list(path) {
    const pages = api(path + (path.includes("?") ? "&" : "?") + "per_page=100", true);
    assert(pages.length && pages.every(Array.isArray));
    return pages.flat();
  }
  const index = () => unique(list("/issues?state=all&sort=created&direction=asc"), "number");
  const records = index();
  const discussions = unique(list("/issues/comments"), "id");
  const prs = unique(list("/pulls?state=all"), "number");
  const { ci, pull, verify } = evidence(api, project, main);
  const checked = new Map();
  function checkRuns(sha) {
    const pages = api("/commits/" + sha + "/check-runs?per_page=100", true);
    const checks = unique(pages.flatMap(p => p.check_runs), "id");
    assert(checks.length === pages[0].total_count && checks.every(c => c.head_sha === sha));
    return checks;
  }
  const identity = checks => checks.map(c => [c.id, c.name, c.app?.id, c.check_suite?.id, c.status, c.conclusion])
    .sort((a, b) => a[0] - b[0]);
  const comments = new Map(records.map(row => [row.number, []]));
  for (const row of discussions) {
    assert(typeof row.body === "string" && Number.isFinite(Date.parse(row.updated_at)));
    comments.get(Number(row.issue_url.split("/").at(-1))).push(row);
  }
  for (const row of records) {
    assert(["closed", "open"].includes(row.state) && typeof row.title === "string");
    assert.equal(row.comments, comments.get(row.number).length);
    comments.get(row.number).sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.id - b.id);
  }
  assert.equal(records.filter(row => row.pull_request).length, prs.length);
  for (const pr of prs) {
    const row = records.find(r => r.number === pr.number);
    assert(row.pull_request && row.state === pr.state && row.pull_request.merged_at === pr.merged_at);
    assert(sha(pr.head.sha) && (!pr.merged_at || sha(pr.merge_commit_sha)));
    pr.docsOnly = docsOnly(pr);
    if (pr.state === "open") {
      const reviews = unique(list("/pulls/" + pr.number + "/reviews"), "id");
      const checks = checkRuns(pr.head.sha);
      const snapshot = identity(checks);
      if (checked.has(pr.head.sha)) assert.deepEqual(snapshot, checked.get(pr.head.sha));
      checked.set(pr.head.sha, snapshot);
      pr.followup = {
        number: pr.number, head: pr.head.sha, draft: !!pr.draft,
        ci: pull(pr, checks),
        checks: checks.map(c => ({ id: c.id, ok: c.status === "completed" && c.conclusion === "success",
          pending: c.status !== "completed" })),
        reviews: reviews.map(r => ({ id: r.id, current: r.commit_id === pr.head.sha,
          changesRequested: r.state === "CHANGES_REQUESTED" })),
      };
    }
  }
  const tags = new Map(list("/tags").map(t => [t.name, t.commit.sha]));
  const releases = list("/releases")
    .filter(r => !r.draft && !r.prerelease && r.published_at && /^v\d+\.\d+\.\d+$/.test(r.tag_name))
    .map(r => ({ tag: r.tag_name, sha: tags.get(r.tag_name) ?? null, published: r.published_at,
      assets: r.assets.length, manifest: r.assets.some(a => a.name === "latest.json"),
      checksums: r.assets.some(a => a.name === "SHA256SUMS") }))
    .sort((a, b) => b.published.localeCompare(a.published));
  assert(releases.every(r => r.sha === null || sha(r.sha)));
  const fingerprint = rows => digest(rows.map(r => [r.id, r.updated_at, r.title, r.body, r.comments, r.state,
    r.labels, r.assignees?.map(a => a.id)]));
  assert.equal(fingerprint(records), fingerprint(index()));
  if (prs.some(p => p.followup?.ci.length)) {
    const heads = rows => rows.filter(p => p.state === "open")
      .map(p => [p.number, p.head.sha, p.base.sha, p.merge_commit_sha, p.head.repo?.id, p.head.ref,
        p.head.repo?.fork, p.base.repo?.id, p.base.ref]).sort((a, b) => a[0] - b[0]);
    assert.deepEqual(heads(list("/pulls?state=open")), heads(prs));
  }
  verify();
  // A manual workflow or another app on the same head may have changed too.
  for (const [sha, before] of checked) assert.deepEqual(identity(checkRuns(sha)), before);
  assert.equal(head(), main);
  return { repository: api.repository, main, records, comments, prs, releases, ci, commentCount: discussions.length };
}

// Candidate categories only. Both diffs must describe the same file transitions.
// A reviewer confirms the actual content, including every executable and workflow.
const releaseFiles = new Set([
  ".github/workflows/release.yml", ".github/workflows/windows.yml", ".github/workflows/promote.yml",
  "scripts/build-desktop.mjs", "scripts/package-macos.sh",
  "scripts/release/candidate.py", "scripts/release/control.py",
  "scripts/release/github.py", "scripts/release/identity.mjs", "scripts/release/install-signer.sh",
  "scripts/release/publish.py", "scripts/release/run.py", "scripts/release/sign.py",
  "tests/desktop_promotion.py", "docs/apple-signing.md", "docs/ci.md", "docs/releasing.md",
]);
const versions = ["package.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"];

function versionOnly(files) {
  if (!versions.every(path => files.some(f => f.path === path && f.mode === "100644" && f.previous === f.mode)) ||
    !files.every(f => versions.includes(f.path) || f.path === "CHANGELOG.md")) return false;
  const texts = versions.map(path => {
    const file = files.find(f => f.path === path);
    return [file.before, file.after].map(id => run("git", ["cat-file", "blob", id]));
  });
  const [before, after] = texts[0].map(text => JSON.parse(text));
  const stable = s => typeof s === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(s);
  if (before.name !== "weibo-im" || !stable(before.version) || !stable(after.version) ||
      texts.flat().some(text => text.includes("\ufffd"))) return false;
  const old = before.version.split("."), next = after.version.split(".");
  const i = old.findIndex((part, j) => part !== next[j]);
  if (i < 0 || BigInt(next[i]) <= BigInt(old[i])) return false;
  const canonical = data => JSON.stringify(data, null, 2) + "\n";
  if (canonical(before) !== texts[0][0] || canonical({ ...before, version: after.version }) !== texts[0][1]) return false;
  return ["[package]", "[[package]]"].every((header, j) => {
    const [left, right] = texts[j + 1];
    const section = header + '\nname = "weibo-im"\nversion = "';
    return left.split(section).length === 2 &&
      left.replace(section + before.version + '"\n', section + after.version + '"\n') === right;
  });
}

function releaseScope(fields) {
  const files = [];
  for (let i = 0; i < fields.length; i += 2) {
    const [previous, mode, before, after, change] = fields[i].slice(1).split(" ");
    files.push({ path: fields[i + 1], previous, mode, before, after, change });
  }
  const tooling = files.some(f => f.path.startsWith("scripts/release/") ||
    (f.path.startsWith(".github/workflows/") && releaseFiles.has(f.path)));
  if (!tooling && !versions.every(p => files.some(f => f.path === p))) return;
  const ordinary = files.every(f => (f.mode === "100644" || (f.mode === "100755" && f.path.startsWith("scripts/"))) &&
    (f.change === "A" || (f.change === "M" && f.previous === f.mode)));
  if (ordinary && (tooling ? files.every(f => releaseFiles.has(f.path)) : versionOnly(files))) {
    return { kind: tooling ? "release-process" : "version-only", files };
  }
  return { kind: "unresolved" };
}

// A path only identifies a possible management change. Even a reproducible
// merge of such a PR requires a separate reviewed attribution in verify-pr.
function delta(from, to) {
  const raw = run("git", ["diff", "--raw", "--no-abbrev", "-z", "--no-renames", "--no-ext-diff",
    "--no-textconv", "--ignore-submodules=none", from, to, "--"]);
  const fields = raw.split("\0");
  assert(fields.pop() === "" && fields.length % 2 === 0);
  const scope = releaseScope(fields);
  if (scope) return { count: fields.length / 2, digest: digest(raw), management: false, ...scope };
  let management = true;
  for (let i = 0; i < fields.length; i += 2) {
    const file = fields[i + 1];
    if (!/^:(000000|100644|100755) (000000|100644|100755) [a-f0-9]+ [a-f0-9]+ [ADM]$/.test(fields[i]) ||
      /[\x00-\x1f\x7f\ufffd\\]/u.test(file)) management = false;
    else if (file === "package.json") management &&= lightDiff(from, to, (...args) =>
      Buffer.from(run("git", args[0] === "diff" ? [...args, "package.json"] : args)));
    else if (!/^(?:[^/]+\.md$|docs\/|tests\/)/.test(file) &&
      !/^scripts\/(?:qa|ci|macos-rc|delivery)\//.test(file) &&
      !/^scripts\/(?:delivery\.mjs|package-macos\.sh|prepare-macos-rc(?:\.test)?\.mjs)$/.test(file) &&
      !/^\.github\/(?:actions\/download-mac\/|workflows\/(?:backup-exchange|ci)\.yml$)/.test(file)) management = false;
  }
  return { count: fields.length / 2, digest: digest(raw), management };
}

// Git can skip failed remerges and still exit zero. Check both diagnostics
// and exact coverage. NUL framing keeps even SHA-shaped paths out of the IDs.
function remerged(range, merges) {
  if (!merges.length) return true;
  const opts = options();
  opts.env.LC_ALL = "C";
  const result = spawnSync("git", ["log", "--merges", "--max-parents=2", "--remerge-diff", "--name-only", "-z",
    "--no-ext-diff", "--no-textconv", "--no-notes", "--no-show-signature", "--no-color",
    "--format=%x00%H", range], opts);
  assert(!result.error && result.status === 0);
  // An unreadable optional attributes file alone does not mean a merge failed.
  const optional = /^warning: unable to access '[^']*\/(?:gitattributes|attributes)': (?:Operation not permitted|Permission denied)$/;
  assert(result.stderr.split("\n").every(line => !line || optional.test(line)));
  const raw = result.stdout;
  assert(raw.startsWith("\0") && raw.endsWith("\0"));
  const rows = raw.slice(1, -1).split("\0\0").map(row => row.split("\0", 2));
  assert.deepEqual(rows.map(([id]) => id).sort(), merges.sort());
  return rows.every(row => row.length === 1);
}

// Walk first parents oldest first. A side commit belongs to the first merge
// that actually introduced it, not every descendant that can reach it.
function ownership(latest, main, prs, git, commits) {
  const range = latest.sha + ".." + main;
  const nodes = new Map(git("rev-list", "--parents", range).split("\n").filter(Boolean).map(line => {
    const [id, ...parents] = line.split(" ");
    return [id, parents];
  }));
  assert(nodes.size === commits.length && commits.every(id => sha(id) && nodes.has(id)));
  const chain = [], seen = new Set(), groups = [];
  for (let m = main; nodes.has(m); m = nodes.get(m)[0]) chain.push(m);
  // Recreate merges from both actual parents. No manual resolution, extra
  // content, octopus or missing object gets an inferred ownership.
  const merges = [...nodes].filter(([, parents]) => parents.length === 2).map(([id]) => id);
  if (!remerged(range, merges)) return null;
  if ([...nodes.values()].some(parents => parents.length > 2)) return [];
  for (const merge of chain.reverse()) {
    const commits = [], stack = [merge];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id) || !nodes.has(id)) continue;
      seen.add(id);
      commits.push(id);
      stack.push(...nodes.get(id));
    }
    const [first, head] = nodes.get(merge);
    const matches = prs.filter(p => p.merged_at && p.merge_commit_sha === merge);
    if (matches.length !== 1 || !head) continue;
    const p = matches[0];
    if (p.base.ref !== "main" || p.base.repo?.id !== project || p.head.repo?.id !== project ||
      p.head.sha !== head || commits.some(id => ![1, 2].includes(nodes.get(id).length))) continue;
    const base = git("merge-base", "--all", first, head);
    if (!sha(base)) continue;
    const branch = delta(base, head), net = delta(first, merge);
    if (!net.count || !branch.count) continue;
    let kind = "product", remaining;
    if (head === latest.sha) {
      if (!/^v\d+\.\d+\.\d+$/.test(latest.tag) || !Number.isFinite(Date.parse(latest.published)) ||
        commits.length !== 1) continue;
      remaining = delta(head, merge);
      if (!remaining.management) continue;
      kind = "released-sync";
    } else if (!commits.includes(head)) continue;
    else if (branch.kind || net.kind) {
      if (branch.kind === "unresolved" || !branch.kind || branch.kind !== net.kind || branch.digest !== net.digest) continue;
      kind = branch.kind;
    } else if (branch.management && net.management) kind = "management";
    const group = { pr: p.number, first, head, merge, base, commits, kind, branch, net, ...(remaining && { remaining }) };
    groups.push({ ...group, id: digest([latest.tag, latest.sha, group]) });
  }
  return groups;
}

export class HistoryUnavailable extends Error {}

// Missing local history never proves that a release contains a merge.
export function history(latest, main, prs = []) {
  const result = { commits: null, included: new Set(), groups: [] };
  if (!latest) return result;
  try {
    const git = (...args) => run("git", args).trim();
    assert(sha(latest.sha) && sha(main));
    assert.equal(git("rev-parse", "--is-shallow-repository"), "false");
    git("merge-base", "--is-ancestor", latest.sha, main);
    result.included = new Set(git("rev-list", latest.sha).split("\n"));
    result.commits = git("rev-list", latest.sha + ".." + main).split("\n").filter(Boolean);
    assert(result.included.has(latest.sha) && (main === latest.sha || result.commits.includes(main)));
    if (result.commits.length) {
      const groups = ownership(latest, main, prs, git, result.commits);
      if (groups === null) result.remerge = "different";
      else result.groups = groups;
    }
  } catch {
    // Abort before refresh can expire checks or consume a new round.
    throw new HistoryUnavailable("Git history unavailable");
  }
  return result;
}

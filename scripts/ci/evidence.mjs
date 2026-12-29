import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { lightDiff, lightPR, lightPush } from "./backup-scope.mjs";
import { checksDiff } from "./checks-scope.mjs";
import { proof } from "./local-exchange.mjs";

// Repository workflow IDs, not display names. Re-registration requires review.
const workflows = { ci: 437099187, "backup-exchange": 454912425 };
const positive = n => Number.isSafeInteger(n) && n > 0;
const passed = row => row?.status === "completed" && row.conclusion === "success";
const sha = value => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const native = ["windows", "mac", "restore-windows", "windows-self"];
const ubuntu = "ubuntu-latest";

// A PR can retain every job/step name while changing what the steps do.
// Pin the reviewed workflow blobs at the actual checkout, never at local HEAD.
const approved = { ci: "d7d984433f70ab68adace5fc8994861dfb772ca2",
  "backup-exchange": "ac276ada0fe3e623632820702b2f51ff93600ffd" };
const previous = "ade329c3a8a9e8074ee7ce5d7e5201d6ba782930";
function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000,
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1" },
  }).trim();
}

function trustedWorkflow(name, tested, legacy) {
  const path = ".github/workflows/" + name + ".yml";
  const blob = legacy ? "b1abde86a7e50e8e0a85aafd2f0098e0aab814fa" : approved[name];
  try {
    return git("ls-tree", tested, "--", path) === "100644 blob " + blob + "\t" + path &&
      (!legacy || git("rev-list", "--first-parent", previous).split("\n").includes(tested));
  } catch {
    return false;
  }
}

// Compare the PR delta with what the merge actually applies. A change absent
// from the latter must already be the very same regular file on main.
function matchingScope(git, base, head, main, merge) {
  const changes = (from, to) => {
    const fields = git("diff", "--raw", "--no-abbrev", "--no-renames", "-z", "--no-ext-diff",
      "--no-textconv", "--ignore-submodules=none", from, to, "--").split("\0");
    assert(fields.pop() === "" && fields.length > 0 && fields.length % 2 === 0);
    const paths = new Map();
    for (let i = 0; i < fields.length; i += 2) {
      const path = fields[i + 1];
      const [, before, after, blob, status] =
        /^:(000000|100644|100755) (000000|100644|100755) [a-f0-9]{40} ([a-f0-9]{40}) ([ADM])$/.exec(fields[i]);
      assert(path && !paths.has(path) && !/[\x00-\x1f\x7f\\]/.test(path));
      paths.set(path, { change: before + after + status, entry: after + " blob " + blob + "\t" + path });
    }
    return paths;
  };
  const original = changes(base, head), applied = changes(main, merge);
  for (const [path, row] of applied) {
    if (/^(?:\.github|scripts\/ci)(?:\/|$)/.test(path) || original.get(path)?.change !== row.change) return false;
    original.delete(path);
  }
  if (original.size) {
    const present = new Set(git("ls-tree", "-rz", main).split("\0"));
    for (const { entry } of original.values()) if (!present.has(entry)) return false;
  }
  return true;
}

// An event can identify the fork point even though Actions tested today's
// main. Rebuild from objects only, without a checkout, hooks or merge drivers.
function verifiedTree(base, head, main, merge) {
  const ids = [base, head, main, merge];
  if (!ids.every(sha) || new Set(ids).size !== ids.length) return null;
  let dir;
  try {
    const env = { PATH: process.env.PATH, GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull, GIT_ATTR_NOSYSTEM: "1" };
    const read = (...args) => execFileSync("git", args, {
      env, cwd: dir, timeout: 30000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    });
    const git = (...args) => new TextDecoder("utf-8", { fatal: true }).decode(read(...args));
    const [shallow, objects, ...extra] = git("rev-parse", "--is-shallow-repository",
      "--path-format=absolute", "--git-path", "objects").trimEnd().split("\n");
    if (shallow !== "false" || !objects || extra.length || objects.includes(delimiter)) return null;
    dir = mkdtempSync(join(tmpdir(), "verified-merge-"));
    git("init", "--bare", "--quiet", "--template=");
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects;
    const tree = git("rev-parse", merge + "^{tree}").trim();
    if (!sha(tree) || git("show", "-s", "--format=%H %P", merge).trim() !== [merge, main, head].join(" ") ||
        git("merge-base", "--all", main, head).trim() !== base ||
        git("rev-list", "--objects", "--no-object-names", "--missing=print", merge).includes("?") ||
        !matchingScope(git, base, head, main, merge) ||
        lightDiff(base, head, read) || lightDiff(main, merge, read)) return null;
    return git("merge-tree", "--write-tree", main, head).trim() === tree ? tree : null;
  } catch {
    return null;
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

function on(job, platform) {
  return job?.labels?.length === 1 && job.labels[0] === platform;
}

function completed(job, step) {
  const matches = job?.steps?.filter(s => s.name === step);
  return matches?.length === 1 && passed(matches[0]);
}

// A partial rerun may list an earlier success with a new id and run_attempt.
// Without original-attempt evidence it cannot attest a new Windows round.
function executed(job, run) {
  const start = Date.parse(job.started_at), end = Date.parse(job.completed_at);
  return positive(job.runner_id) && Date.parse(run.run_started_at) <= start &&
    Date.parse(job.created_at) <= start && start <= end && end <= Date.parse(run.updated_at) &&
    job.steps?.every(s => passed(s) || (s.status === "completed" && s.conclusion === "skipped")) &&
    job.steps?.filter(passed).every(s => start <= Date.parse(s.started_at) &&
      Date.parse(s.started_at) <= Date.parse(s.completed_at) && Date.parse(s.completed_at) <= end);
}

// Check the job matrix only. The caller must separately verify the source.
export function exchangeSteps(jobs, tested, run) {
  const scope = jobs.get("scope");
  if (!on(scope, ubuntu)) return null;
  const markers = scope.steps?.filter(s => passed(s) && s.name?.startsWith("Scope "));
  if (markers?.length !== 1) return null;
  const [, before, revision] = /^Scope ([a-f0-9]{40}) ([a-f0-9]{40})$/.exec(markers[0].name) ?? [];
  if (revision !== tested) return null;
  const targets = native.map(name => jobs.get(name));
  const [windows, mac, restore, self] = targets;
  if (jobs.size === 3) {
    if (![...jobs.values()].every(job => executed(job, run))) return null;
    if ([windows, self].every(j => on(j, ubuntu) && completed(j, "Exempt Windows exchange"))) {
      return { mode: "light", before };
    }
    if (![windows, self].every(j => on(j, "windows-2022")) ||
        !["Test migrations (Windows x64)", "Export archive", "Upload archive"].every(s => completed(windows, s)) ||
        !completed(self, "Download Windows archive") || !completed(self, "Restore from Windows")) return null;
    return { mode: "local", before };
  }
  // Preserve the historical five-job contract. Missing native legs never
  // qualify for the new three-job contract just because the count changed.
  if (jobs.size !== native.length + 1) return null;
  if (targets.every(j => on(j, ubuntu) && completed(j, "Exempt native exchange"))) {
    return { mode: "light", before };
  }
  if (!on(mac, "macos-latest") || ![windows, restore, self].every(j => on(j, "windows-2022"))) return null;
  if (![windows, mac].every(j => ["Test migrations", "Export archive", "Upload archive"].every(s => completed(j, s))) ||
      !completed(mac, "Verify Mac download") ||
      ![mac, restore].every(j => completed(j, "Restore from Mac")) ||
      ![mac, self].every(j => completed(j, "Restore from Windows"))) return null;
  return { mode: "full", before };
}

const round = row => row.id + "." + row.attempt;

function localExchange(row, app, pr, project) {
  if (row.mode !== "local") return;
  row.ok = false;
  if (!app.ok || row.head !== app.head || row.merge !== app.merge ||
      (pr && pr.head.repo.id !== project)) return;
  try {
    const target = { tested: row.merge ?? row.head, app: round(app), backup: round(row) };
    const result = proof(process.env.IM_BACKUP_EVIDENCE, target, pr && [row.verifiedBase ?? row.before, row.head]);
    if (row.mergeTree && row.mergeTree !== result.tree) return;
    row.local = { ...target, ...result };
    row.ok = true;
  } catch {
    // No private evidence, stale batch, missing Git objects or an incomplete
    // exchange leaves this exact revision pending, even with green cloud jobs.
  }
}

function anchor(row) {
  if (!row?.ok) return false;
  if (row.mode === "full") return !row.merge;
  const local = row.local;
  return row.mode === "local" && local?.tested === (row.merge ?? row.head) &&
    local.backup === round(row) && /^[1-9]\d*\.[1-9]\d*$/.test(local.app) &&
    sha(local.tree) && /^[a-f0-9]{64}$/.test(local.digest) && local.until > Date.now();
}

function checksSteps(jobs, run, tested, pr, main) {
  const app = jobs.get("app"), scope = jobs.get("checks-scope"), unit = jobs.get("static");
  const windows = jobs.get("windows-lib");
  if (!windows || ![...jobs.values()].every(j => (j === windows || on(j, ubuntu)) && executed(j, run)) ||
      !completed(app, "Check " + tested) || !app.steps.every(passed) ||
      !completed(unit, "CI and regression tests") || !completed(unit, "Validate release notes")) return false;
  const markers = scope?.steps?.filter(s => s.name?.startsWith("Classify "));
  if (markers?.length !== 1 || !passed(markers[0])) return false;
  const before = markers[0].name.split(" ")[1];
  if (!sha(before) || markers[0].name !== "Classify " + before + " " + tested) return false;
  if (on(windows, ubuntu) && completed(windows, "Exempt Windows library tests")) {
    try {
      git("diff", "--quiet", "--no-ext-diff", "--no-textconv", "--no-renames", before, tested, "--", "src-tauri");
    } catch {
      return false;
    }
  } else if (!on(windows, "windows-latest") || !completed(windows, "Windows cargo test --lib")) return false;
  if (jobs.has("E2E exempt")) {
    if (jobs.size !== 5 || !completed(jobs.get("E2E exempt"), "Exempt browser tests") ||
        !completed(unit, "Offline release tests")) return false;
    // Recompute the exemption independently, including the tested merge tree.
    if (!pr) return lightPush(before, tested, checksDiff);
    return before === main && pr.head.repo.id === pr.base.repo.id &&
      lightPR(main, pr.head.sha, checksDiff) && lightPR(main, tested, checksDiff);
  }
  return jobs.size === 8 && ["Typecheck", "Run pnpm lint", "Run pnpm test"].every(s => completed(unit, s)) &&
    [1, 2, 3, 4].every(n => completed(jobs.get("E2E " + n + "/4"), "Playwright " + n + "/4")) &&
    completed(jobs.get("E2E 3/4"), "Isolated PERF-01");
}

function readJobs(api, r, checks, diverged) {
  const page = api(`/actions/runs/${r.id}/attempts/${r.run_attempt}/jobs?per_page=100`);
  const jobs = page.jobs;
  if (!Array.isArray(jobs) || jobs.length !== page.total_count || !jobs.length ||
      (diverged && checks.filter(c => c.check_suite.id === r.check_suite_id).length !== jobs.length) ||
      new Set(jobs.map(j => j.id)).size !== jobs.length ||
      new Set(jobs.map(j => j.name)).size !== jobs.length) return null;
  for (const j of jobs) {
    if (!positive(j.id) || !passed(j) || j.run_id !== r.id ||
        j.run_attempt !== r.run_attempt || j.head_sha !== r.head_sha) return null;
    if (diverged && (j.name === "app" || j.name === "scope")) {
      const marker = j.name === "app" ? "Check " : "Scope ";
      if (j.steps?.filter(s => s.name?.startsWith(marker)).length !== 1) return null;
    }
    if (checks) {
      const match = checks.filter(c => c.name === j.name);
      if (match.length !== 1 || match[0].id !== j.id || match[0].app?.id !== 15368 ||
          match[0].check_suite?.id !== r.check_suite_id || !passed(match[0])) return null;
    }
  }
  return new Map(jobs.map(j => [j.name, j]));
}

function index(api) {
  // One bounded window for both workflows, all open PRs and the main chain.
  // If the chain leaves this window, there is no proof to inherit.
  const { total_count, workflow_runs: runs } = api("/actions/runs?per_page=100");
  assert(Array.isArray(runs) && runs.length === Math.min(total_count, 100));
  assert(runs.every(r => positive(r.id)) && new Set(runs.map(r => r.id)).size === runs.length);
  return runs.sort((a, b) => b.id - a.id);
}

export function evidence(api, project, main) {
  const runs = index(api);
  const observed = new Set([main]);
  function inspect(workflow, r, pr, checks) {
    const head = pr?.head.sha ?? r?.head_sha;
    const row = { workflow, head, id: r?.id ?? null, attempt: r?.run_attempt ?? null, ok: false };
    if (!r || !passed(r) || !positive(r.run_attempt) || !positive(r.check_suite_id) ||
        r.workflow_id !== workflows[workflow] || r.repository?.id !== project ||
        r.path !== ".github/workflows/" + workflow + ".yml" || !sha(head) || r.head_sha !== head) return row;
    const diverged = pr && pr.base.sha !== main;
    if (pr) {
      const links = r.pull_requests?.filter(p => p.number === pr.number);
      const link = links?.[0];
      if (links?.length !== 1 || link.base?.sha !== pr.base.sha || link.base.ref !== "main" ||
          (diverged && (r.pull_requests.length !== 1 || link.head?.ref !== pr.head.ref ||
            r.head_commit?.id !== head || r.name !== (workflow === "ci" ? "Checks" : "Backup exchange"))) ||
          link.base.repo?.id !== project || link.head?.sha !== head || link.head.repo?.id !== pr.head.repo?.id ||
          !positive(pr.head.repo?.id) || r.head_repository?.id !== pr.head.repo.id ||
          r.head_branch !== pr.head.ref || !sha(pr.merge_commit_sha)) return row;
      row.merge = pr.merge_commit_sha;
    } else if (r.head_repository?.id !== project) return row;
    const jobs = readJobs(api, r, checks, diverged);
    if (!jobs) return row;
    const legacy = workflow === "backup-exchange" && jobs.size === native.length + 1;
    if ((legacy && pr) || !trustedWorkflow(workflow, row.merge ?? head, legacy)) return row;
    row.jobs = [...jobs.values()].map(j => j.id).sort((a, b) => a - b);
    if (workflow === "ci") {
      row.ok = checksSteps(jobs, r, row.merge ?? head, pr, main);
    } else {
      const result = exchangeSteps(jobs, row.merge ?? head, r);
      if (result && (!pr || result.before === pr.base.sha)) Object.assign(row, result, { ok: true });
    }
    if (row.ok) observed.add(head);
    return row;
  }

  const pushes = runs.filter(r => r.event === "push" && r.head_branch === "main");
  function current(workflow) {
    return pushes.filter(r => r.workflow_id === workflows[workflow] || r.path === ".github/workflows/" + workflow + ".yml");
  }
  const latest = current("ci")[0];
  const app = inspect("ci", latest?.head_sha === main ? latest : null);
  const backups = current("backup-exchange");
  const chain = [];
  let expected = main;
  for (const run of backups) {
    if (run.head_sha !== expected) break;
    const row = inspect("backup-exchange", run);
    if (row.ok) {
      const matching = expected === main ? app : inspect("ci", current("ci").find(r => r.head_sha === expected));
      if (row.mode === "local") localExchange(row, matching, null, project);
      else row.ok = matching.ok;
    }
    chain.push(row);
    if (!row.ok || row.mode !== "light" || !lightPush(row.before, expected)) break;
    expected = row.before;
  }
  const backup = { ...chain[0], workflow: "backup-exchange", head: main,
    ok: anchor(chain.at(-1)), inherited: chain.slice(1) };
  const ci = [app, backup];

  function pull(pr, checks) {
    if (pr.base.ref !== "main" || pr.base.repo?.id !== project || !sha(pr.base.sha) ||
        !checks.length || !checks.every(passed)) return [];
    const diverged = pr.base.sha !== main;
    if (diverged && (pr.head.repo?.id !== project || pr.head.repo.fork !== false ||
        pr.state !== "open" || !positive(pr.number) || !pr.head.ref || pr.head.ref === pr.base.ref ||
        !checks.every(c => positive(c.app?.id) && positive(c.check_suite?.id) && c.name?.trim()) ||
        new Set(checks.map(c => c.name.trim().toLowerCase())).size !== checks.length)) return [];
    const candidates = runs.filter(r => r.event === "pull_request" && r.head_sha === pr.head.sha);
    const rows = Object.keys(workflows).map(workflow => {
      const run = candidates.find(r => r.workflow_id === workflows[workflow] ||
        r.path === ".github/workflows/" + workflow + ".yml");
      const row = inspect(workflow, run, pr, checks);
      if (!diverged && row.mode === "light") {
        row.ok = pr.head.repo.id === project && backup.ok && lightPR(main, pr.head.sha);
        if (row.ok) row.inherited = chain;
      }
      return row;
    });
    if (diverged) {
      if (!rows.every(row => row.ok) || rows[1].mode !== "local") return [];
      const tree = verifiedTree(pr.base.sha, pr.head.sha, main, pr.merge_commit_sha);
      if (!tree) return [];
      for (const row of rows) Object.assign(row, { recordedBase: pr.base.sha, verifiedBase: main, mergeTree: tree });
    }
    localExchange(rows[1], rows[0], pr, project);
    return rows;
  }

  function verify() {
    if (!runs.length) return;
    // A rerun can replace an attempt while reading its jobs without moving HEAD.
    const snapshot = rows => rows.filter(r => observed.has(r.head_sha)).map(r => [r.id, r.run_attempt, r.workflow_id,
      r.check_suite_id, r.status, r.conclusion, r.head_sha, r.path, r.event, r.head_branch,
      r.repository?.id, r.head_repository?.id, r.name, r.head_commit?.id, r.run_started_at, r.updated_at,
      r.pull_requests?.map(p => [p.number, p.base?.sha, p.base?.ref, p.base?.repo?.id,
        p.head?.sha, p.head?.ref, p.head?.repo?.id])]);
    assert.deepEqual(snapshot(index(api)), snapshot(runs));
  }
  return { ci, pull, verify };
}

export function verifiedCI(ci, head) {
  const [app, backup] = ci;
  const valid = row => row.ok === true && positive(row.id) && positive(row.attempt) && sha(row.head);
  if (ci.length !== 2 || app.workflow !== "ci" || backup.workflow !== "backup-exchange" ||
      !ci.every(c => c.head === head && valid(c)) || app.id === backup.id) return false;
  if (backup.mode === "local" && (backup.local?.app !== round(app) || backup.merge !== app.merge)) return false;
  const fields = ["recordedBase", "verifiedBase", "mergeTree"];
  if (ci.some(row => fields.some(key => key in row))) {
    if (backup.mode !== "local" || backup.inherited || backup.before !== app.recordedBase ||
        ![...fields, "merge"].every(key => sha(app[key]) && app[key] === backup[key]) ||
        new Set([head, app.merge, app.recordedBase, app.verifiedBase]).size !== 4 ||
        backup.local.tree !== app.mergeTree || !ci.every(r => Array.isArray(r.jobs) && r.jobs.every(positive)) ||
        ![5, 8].includes(app.jobs.length) || backup.jobs.length !== 3 ||
        new Set([...app.jobs, ...backup.jobs]).size !== app.jobs.length + backup.jobs.length) return false;
  }
  const chain = [backup, ...(backup.inherited ?? [])];
  return chain.every((r, i) => r.workflow === "backup-exchange" && valid(r) &&
    (i === chain.length - 1 ? anchor(r) : r.mode === "light" && r.before === chain[i + 1].head));
}

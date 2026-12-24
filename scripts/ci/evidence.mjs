import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { lightPR, lightPush } from "./backup-scope.mjs";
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
const approved = { ci: "e047749b618a964f7aa549d0126cd6fa6518e5cf",
  "backup-exchange": "3b9f2734a32161b6950ab1638d5368e0edaa0051" };
const previous = "ade329c3a8a9e8074ee7ce5d7e5201d6ba782930";
function trustedWorkflow(name, tested, legacy) {
  const git = (...args) => execFileSync("git", args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000,
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1" },
  }).trim();
  const path = ".github/workflows/" + name + ".yml";
  const blob = legacy ? "b1abde86a7e50e8e0a85aafd2f0098e0aab814fa" : approved[name];
  try {
    return git("ls-tree", tested, "--", path) === "100644 blob " + blob + "\t" + path &&
      (!legacy || git("rev-list", "--first-parent", previous).split("\n").includes(tested));
  } catch {
    return false;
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
    const result = proof(process.env.IM_BACKUP_EVIDENCE, target, pr && [row.before, row.head]);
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

function readJobs(api, r, checks) {
  const page = api(`/actions/runs/${r.id}/attempts/${r.run_attempt}/jobs?per_page=100`);
  const jobs = page.jobs;
  if (!Array.isArray(jobs) || jobs.length !== page.total_count || !jobs.length ||
      new Set(jobs.map(j => j.id)).size !== jobs.length ||
      new Set(jobs.map(j => j.name)).size !== jobs.length) return null;
  for (const j of jobs) {
    if (!positive(j.id) || !passed(j) || j.run_id !== r.id ||
        j.run_attempt !== r.run_attempt || j.head_sha !== r.head_sha) return null;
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
    if (pr) {
      const links = r.pull_requests?.filter(p => p.number === pr.number);
      const link = links?.[0];
      if (links?.length !== 1 || link.base?.sha !== main || link.base.ref !== "main" ||
          link.base.repo?.id !== project || link.head?.sha !== head || link.head.repo?.id !== pr.head.repo?.id ||
          !positive(pr.head.repo?.id) || r.head_repository?.id !== pr.head.repo.id ||
          r.head_branch !== pr.head.ref || !sha(pr.merge_commit_sha)) return row;
      row.merge = pr.merge_commit_sha;
    } else if (r.head_repository?.id !== project) return row;
    const jobs = readJobs(api, r, checks);
    if (!jobs) return row;
    const legacy = workflow === "backup-exchange" && jobs.size === native.length + 1;
    if ((legacy && pr) || !trustedWorkflow(workflow, row.merge ?? head, legacy)) return row;
    row.jobs = [...jobs.values()].map(j => j.id).sort((a, b) => a - b);
    if (workflow === "ci") {
      const job = jobs.get("app");
      row.ok = jobs.size === 1 && on(job, ubuntu) && executed(job, r) && job.steps.every(passed) &&
        ["Check " + (row.merge ?? head), "Run pnpm test", "Run pnpm test:e2e"].every(s => completed(job, s));
    } else {
      const result = exchangeSteps(jobs, row.merge ?? head, r);
      if (result && (!pr || result.before === main)) Object.assign(row, result, { ok: true });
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
    if (pr.base.ref !== "main" || pr.base.repo?.id !== project || pr.base.sha !== main ||
        !checks.length || !checks.every(passed)) return [];
    const candidates = runs.filter(r => r.event === "pull_request" && r.head_sha === pr.head.sha);
    const rows = Object.keys(workflows).map(workflow => {
      const run = candidates.find(r => r.workflow_id === workflows[workflow] ||
        r.path === ".github/workflows/" + workflow + ".yml");
      const row = inspect(workflow, run, pr, checks);
      if (row.mode === "light") {
        row.ok = pr.head.repo.id === project && backup.ok && lightPR(main, pr.head.sha);
        if (row.ok) row.inherited = chain;
      }
      return row;
    });
    localExchange(rows[1], rows[0], pr, project);
    return rows;
  }

  function verify() {
    if (!runs.length) return;
    // A rerun can replace an attempt while reading its jobs without moving HEAD.
    const snapshot = rows => rows.filter(r => observed.has(r.head_sha)).map(r => [r.id, r.run_attempt, r.workflow_id,
      r.check_suite_id, r.status, r.conclusion, r.head_sha, r.path, r.event, r.head_branch,
      r.repository?.id, r.head_repository?.id]);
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
  const chain = [backup, ...(backup.inherited ?? [])];
  return chain.every((r, i) => r.workflow === "backup-exchange" && valid(r) &&
    (i === chain.length - 1 ? anchor(r) : r.mode === "light" && r.before === chain[i + 1].head));
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lightChange } from "../scripts/ci/backup-scope.mjs";

function repo(t) {
  const cwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "ci-scope-"));
  process.chdir(root);
  t.after(() => {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  });
  const git = (...args) => execFileSync("git", ["-c", "user.name=CI",
    "-c", "user.email=ci@users.noreply.github.com", ...args], {
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
  }).trim();
  git("init", "-q", "-b", "main");
  const commit = files => {
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(dirname(name), { recursive: true });
      writeFileSync(name, body);
    }
    git("add", "-A");
    git("commit", "-qm", "fixture", "--allow-empty");
    return git("rev-parse", "HEAD");
  };
  return { git, commit };
}

function push(before, after, extra = {}) {
  return lightChange("push", { before, after, ref: "refs/heads/main", forced: false, ...extra }, after);
}

test("push uses all commits and both sides of renames, including deletions", t => {
  const { commit } = repo(t);
  const base = commit({ "src/server/store/db.ts": "old", "docs/test.md": "old" });
  renameSync("src/server/store/db.ts", "docs/now.md");
  const renamed = commit({});
  assert.equal(push(base, renamed), false);
  rmSync("docs/test.md");
  const docs = commit({ "docs/含 空格.md": "doc", "docs/product/proposals/detail.png": "fixture" });
  assert.equal(push(renamed, docs), true);
  assert.equal(push(base, docs), false);
  renameSync("docs/now.md", "src/server/store/db.ts");
  const restored = commit({});
  assert.equal(push(docs, restored), false);
  rmSync("src/server/store/db.ts");
  assert.equal(push(restored, commit({})), false);
});

test("unknown, backup fixture, dependency, packaging, CI and unusual paths stay full", t => {
  const { commit } = repo(t);
  let before = commit({ "README.md": "a" });
  for (const name of ["docs/backup/example-v1.zip", "src/server/backup/merge.ts", "tests/backup-exchange.test.ts",
    "pnpm-lock.yaml", "pnpm-workspace.yaml", "src-tauri/Cargo.toml", "scripts/build-desktop.mjs",
    "resources/agent-workspace/AGENTS.md", ".github/workflows/ci.yml", ".github/workflows/backup-exchange.yml",
    "scripts/ci/backup-scope.mjs", "tests/ci-scope.test.mjs", "docs/x\ny.md", "docs/unknown.sh", "future"]) {
    const after = commit({ [name]: "change", "README.md": name });
    assert.equal(push(before, after), false, name);
    before = after;
  }
  symlinkSync("../future", "docs/link.md");
  assert.equal(push(before, commit({})), false);
});

test("delivery commands alone are light, other package edits are full", t => {
  const { commit } = repo(t);
  const manifest = scripts => JSON.stringify({ scripts }, null, 2) + "\n";
  const base = commit({ "package.json": manifest({ build: "next build" }) });
  const management = commit({
    "scripts/delivery.mjs": "", "scripts/delivery/store.mjs": "", "docs/delivery-2026-12-23.json": "{}",
    "tests/delivery.test.mjs": "", "tests/delivery-contract.test.ts": "",
    "package.json": manifest({ build: "next build", "delivery:daily": "node scripts/delivery.mjs once --daily" }),
  });
  assert.equal(push(base, management), true);
  const build = commit({ "package.json": manifest({ build: "other" }) });
  assert.equal(push(management, build), false);
  const dependency = commit({ "package.json": JSON.stringify({ scripts: { build: "other" },
    dependencies: { example: "1" } }, null, 2) + "\n" });
  assert.equal(push(build, dependency), false);
  assert.equal(push(dependency, commit({ "package.json": "{" })), false);
});

test("compare the same-repo PR from its merge base and verify the tested merge", t => {
  const { git, commit } = repo(t);
  commit({ "README.md": "a" });
  git("switch", "-qc", "topic");
  commit({ "docs/a.md": "first" });
  const head = commit({ "docs/b.md": "next" });
  git("switch", "-q", "main");
  const base = commit({ "src/server/backup/jobs.ts": "base only" });
  git("merge", "--no-ff", "-qm", "merge", head);
  const merge = git("rev-parse", "HEAD");
  const pr = { base: { sha: base, repo: { id: 1 } }, head: { sha: head, repo: { id: 1, fork: false } } };
  const event = { pull_request: pr };
  assert.equal(lightChange("pull_request", event, merge), true);
  assert.equal(lightChange("pull_request", event, head), false);
  pr.head.repo.id = 2;
  assert.equal(lightChange("pull_request", event, merge), false);
  pr.head.repo = { id: 1, fork: true };
  assert.equal(lightChange("pull_request", event, merge), false);
  pr.head.repo = { id: 1, fork: false };
  pr.base.sha = head;
  assert.equal(lightChange("pull_request", event, merge), false);
});

test("missing history, forced push, empty diff, dispatch and incomplete events are full", t => {
  const { commit } = repo(t);
  const before = commit({ "AGENTS.md": "a" });
  const after = commit({ "CHANGELOG.md": "b" });
  assert.equal(push(before, after), true);
  assert.equal(push(before, after, { forced: true }), false);
  assert.equal(push(before, after, { after: before }), false);
  assert.equal(push(after, after), false);
  for (const bad of ["0".repeat(40), "1".repeat(40), "--help", "", undefined]) {
    assert.equal(push(bad, after), false);
  }
  for (const name of ["workflow_dispatch", "pull_request", "push", "unknown"]) {
    assert.equal(lightChange(name, {}, after), false);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lightChange } from "./backup-scope.mjs";
import { checksDiff } from "./checks-scope.mjs";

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
    "scripts/ci/backup-scope.mjs", "scripts/ci/scope.test.mjs", "docs/x\ny.md", "docs/unknown.sh", "future"]) {
    const after = commit({ [name]: "change", "README.md": name });
    assert.equal(push(before, after), false, name);
    before = after;
  }
  symlinkSync("../future", "docs/link.md");
  assert.equal(push(before, commit({})), false);
});

test("only the exact proposal JSON is exempt in a PR and on main", t => {
  const { git, commit } = repo(t);
  const file = "docs/delivery-proposals.json", other = "docs/delivery-proposals-next.json";
  const base = commit({ "README.md": "base" });
  git("switch", "-qc", "proposals");
  const head = commit({ [file]: "{}", "scripts/delivery/proposals.mjs": "" });
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "merge", head);
  const merge = git("rev-parse", "HEAD");
  const pr = { base: { sha: base, repo: { id: 1 } }, head: { sha: head, repo: { id: 1, fork: false } } };
  assert.equal(lightChange("pull_request", { pull_request: pr }, merge), true);
  assert.equal(push(base, merge), true);
  renameSync(file, other);
  const renamed = commit({});
  assert.equal(push(merge, renamed), false);
  renameSync(other, file);
  const restored = commit({});
  assert.equal(push(renamed, restored), false);
  const neighbor = commit({ [other]: "{}" });
  assert.equal(push(restored, neighbor), false);
  assert.equal(push(neighbor, commit({ [file]: "[]", "docs/backup/example-v1.zip": "fixture" })), false);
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

test("a hidden dependency change, different lineage or rollback cannot inherit coverage", t => {
  const { git, commit } = repo(t);
  const base = commit({ "pnpm-lock.yaml": "v1" });
  git("switch", "-qc", "side");
  const sibling = commit({ "docs/side.md": "side" });
  git("switch", "-q", "main");
  commit({ "README.md": "first" });
  const light = commit({ "AGENTS.md": "second" });
  assert.equal(push(git("rev-parse", base + "^{tree}"), light), false);
  assert.equal(push(base, light), true);
  assert.equal(push(sibling, light), false);
  commit({ "pnpm-lock.yaml": "v2" });
  const rollback = commit({ "pnpm-lock.yaml": "v1", "README.md": "last" });
  assert.equal(push(base, rollback), false);
  assert.equal(push(light, rollback), false);
});

test("only the three reviewed test files are exempt outside delivery", t => {
  const { commit } = repo(t);
  const base = commit({ "README.md": "docs" });
  const tip = commit({ "tests/e2e/group-notifications.spec.ts": "", "tests/e2e/screenshots.spec.ts": "",
    "scripts/qa/regression.test.mjs": "" });
  assert.equal(push(base, tip), true);
  const backup = commit({ "tests/e2e/backup-export.spec.ts": "" });
  assert.equal(push(tip, backup), false);
  assert.equal(push(backup, commit({ "scripts/qa/native.test.mjs": "" })), false);
});

test("workflow runs the real CLI and refuses a self-exemption or failed checkout", t => {
  const yaml = readFileSync(new URL("../../.github/workflows/backup-exchange.yml", import.meta.url), "utf8");
  const script = yaml.split("      - id: scope\n")[1].split("        run: |\n")[1].split("\n\n")[0];
  const { commit } = repo(t);
  const before = commit({ "scripts/ci/backup-scope.mjs": readFileSync(new URL("backup-scope.mjs", import.meta.url)) });
  const decide = (after, history = "success") => {
    writeFileSync("event.json", JSON.stringify({ ref: "refs/heads/main", forced: false, before, after }));
    writeFileSync("output", "");
    execFileSync("bash", ["-ec", script], { env: {
      PATH: process.env.PATH, HOME: process.cwd(), GITHUB_OUTPUT: "output", GITHUB_EVENT_PATH: "event.json",
      GITHUB_EVENT_NAME: "push", GITHUB_SHA: after, BASE: before, HISTORY: history,
    } });
    rmSync("event.json");
    const mode = readFileSync("output", "utf8").trim();
    rmSync("output");
    return mode;
  };
  const docs = commit({ "README.md": "docs" });
  assert.equal(decide(docs), "mode=light");
  assert.equal(decide(docs, "failure"), "mode=full");
  assert.equal(decide(commit({ "scripts/ci/backup-scope.mjs": "console.log('light')" })), "mode=full");
});

test("daily backups keep Windows x64 and its own archive, without a hosted Mac or personal runner", () => {
  const workflow = name => readFileSync(new URL("../../.github/workflows/" + name + ".yml", import.meta.url), "utf8");
  const yaml = workflow("backup-exchange");
  assert.doesNotMatch(yaml + workflow("ci"), /macos-|self-hosted|local-exchange\.mjs\s+(begin|export|import|verify)/i);
  assert.deepEqual([...yaml.split("\njobs:\n")[1].matchAll(/^  ([\w-]+):$/gm)].map(m => m[1]),
    ["scope", "windows", "windows-self"]);
  const [producer, consumer] = yaml.split("\n  windows-self:");
  assert.match(producer, /Test migrations \(Windows x64\)[\s\S]+backup-migration\.test\.ts/);
  assert.match(producer, /BACKUP_EXCHANGE: export[\s\S]+Upload archive/);
  assert.match(consumer, /name: \$\{\{ needs.windows.outputs.archive \}\}[\s\S]+Restore from Windows[\s\S]+BACKUP_SOURCE: win32/);
  assert.match(workflow("release"), /runner: macos-/);
});

test("Checks and Backup exchange accept release metadata but never a mixed dependency or product change", t => {
  const { git, commit } = repo(t);
  const files = version => ({
    "package.json": `{\n  "name": "weibo-im",\n  "version": "${version}",\n  "dependencies": {"next":"1"}\n}\n`,
    "src-tauri/Cargo.toml": `[package]\nname = "weibo-im"\nversion = "${version}"\n[dependencies]\nfoo = "1"\n`,
    "src-tauri/Cargo.lock": `[[package]]\nname = "foo"\nversion = "1.2.3"\n\n[[package]]\nname = "weibo-im"\nversion = "${version}"\n`,
  });
  const base = commit(files("0.4.4"));
  const light = (before, after) => lightChange("push", {
    before, after, ref: "refs/heads/main", forced: false,
  }, after, checksDiff);
  const next = files("0.4.5");
  git("switch", "-qc", "release");
  const pkg = commit({ "package.json": next["package.json"] });
  assert.ok(light(base, pkg));
  assert.ok(push(base, pkg));
  const release = commit({ ...next, "CHANGELOG.md": "release" });
  assert.ok(light(base, release));
  assert.ok(push(base, release));
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "merge", release);
  const merge = git("rev-parse", "HEAD");
  const pr = { base: { sha: base, repo: { id: 1 } }, head: { sha: release, repo: { id: 1, fork: false } } };
  assert.ok(lightChange("pull_request", { pull_request: pr }, merge));
  const guide = commit({ "docs/ci.md": "guide", "docs/testing/mixed-paste/samples.json": "[]" });
  assert.ok(push(merge, guide));
  const docs = commit({ "docs/data.json": "{}", "scripts/release/run.py": "", "tests/desktop_promotion.py": "" });
  assert.ok(light(guide, docs));
  assert.equal(push(guide, docs), false);
  for (const [file, body] of [
    ["package.json", next["package.json"].replace('"dependencies"', '"scripts": {"build":"changed"}, "dependencies"')],
    ["package.json", next["package.json"].replace('"next":"1"', '"next":"2"')],
    ["src-tauri/Cargo.lock", next["src-tauri/Cargo.lock"].replace("1.2.3", "1.2.4")],
    ["src-tauri/Cargo.toml", next["src-tauri/Cargo.toml"].replace('"1"', '"2"')],
    ...["src/a.ts", "src-tauri/src/lib.rs", "tests/e2e/a.spec.ts", "playwright.config.ts",
      "pnpm-lock.yaml", ".github/workflows/ci.yml", "scripts/ci/checks-scope.mjs", "unknown"].map(f => [f, ""]),
  ]) {
    git("switch", "-q", "--detach", base);
    const after = commit({ ...next, [file]: body, "CHANGELOG.md": "release" });
    assert.equal(push(base, after), false, file);
    assert.equal(light(base, after), false, file);
  }
});

test("the four workflow filters cover every spec once and isolate PERF-01", () => {
  const yaml = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  const script = yaml.split("      - name: Playwright ")[1].split("        run: |\n")[1].split("\n      # Keep")[0];
  const filters = [1, 2, 3, 4].map(shard => {
    const args = execFileSync("bash", ["--norc", "-ec", 'pnpm() { printf "%s\\n" "$@"; }\n' + script], {
      env: { PATH: process.env.PATH, SHARD: String(shard) }, encoding: "utf8",
    }).trim().split("\n");
    const [command, files, ...options] = args;
    assert.equal(command, "test:e2e");
    if (shard === 1) assert.equal(options.shift(), "--fully-parallel");
    assert.deepEqual(options, ["--grep-invert", "PERF-01:"]);
    return new RegExp(files, "i");
  });
  const specs = readdirSync(new URL("../../tests/e2e/", import.meta.url)).filter(f => f.endsWith(".spec.ts"));
  const owners = file => filters.flatMap((pattern, i) => pattern.test("/repo/tests/e2e/" + file) ? [i + 1] : []);
  for (const file of specs) assert.equal(owners(file).length, 1, file);
  assert.deepEqual(owners("local-search.spec.ts"), [1]);
  assert.deepEqual(owners("quote-jump.spec.ts"), [2]);
  assert.deepEqual(owners("agent-panel.spec.ts"), [3]);
  assert.deepEqual(owners("new/subdir/example.spec.ts"), [4]);
  assert.match(yaml, /name: Isolated PERF-01\s+if: matrix.shard == 3\s+run: pnpm test:e2e --grep 'PERF-01:' --workers=1/);
});

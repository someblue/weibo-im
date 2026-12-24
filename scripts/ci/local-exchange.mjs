// Run only by the two operators, on a previously reviewed git archive. No network,
// credentials, guest control, shell commands or automatic execution from GitHub.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { machine, release } from "node:os";

const platforms = ["darwin", "win32"];
// Node 22.20 on Windows ARM64 reports os.machine() as "unknown". Keep that
// raw observation and check the native Node build and Windows architecture too.
function native(os, arch, cpu, windows) {
  assert(platforms.includes(os) && arch === "arm64");
  if (os === "win32") assert(["arm64", "unknown"].includes(cpu) && windows === "ARM64");
  else assert.equal(cpu, "arm64");
}
const files = ["plain.zip", "encrypted.zip"];
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const digest = value => hash(JSON.stringify(value));
const save = (name, data) => writeFileSync(name, JSON.stringify(data) + "\n", { flag: "wx", mode: 0o600 });
const mkdir = path => mkdirSync(path, { mode: 0o700 });
const key = ({ tested, app, backup }) => [tested, app, backup].join("-");
const git = (...args) => execFileSync("git", args, {
  encoding: "utf8", env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1" },
});

function read(path) {
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size < 1024 * 1024);
  return readFileSync(path);
}
const json = path => JSON.parse(read(path));
function directory(path) {
  assert(isAbsolute(path) && lstatSync(path).isDirectory());
  return path;
}

// Windows needs only the archive, not a checkout or Git. Compare every tracked
// path and Git blob, including workflow, fixture, config and dependency inputs.
function source(tested) {
  assert(/^[0-9a-f]{40}$/.test(tested));
  const list = git("ls-tree", "-rz", tested).split("\0").filter(Boolean).map(row => {
    const [, blob, name] = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/u.exec(row);
    return [name, blob];
  });
  return { tree: git("show", "-s", "--format=%T", tested).trim(), inputs: digest(list.sort()) };
}

export function inputs(root) {
  const list = [];
  function visit(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (!dir && entry.name === "node_modules") continue;
      const file = dir + entry.name;
      if (entry.isDirectory()) visit(file + "/");
      else {
        assert(entry.isFile(), "Non-regular input");
        const data = readFileSync(join(root, file));
        list.push([file, createHash("sha1").update("blob " + data.length + "\0").update(data).digest("hex")]);
      }
    }
  }
  visit("");
  return digest(list.sort());
}

function current(plan) {
  assert(plan.version === 1 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(plan.batch));
  assert(Number.isSafeInteger(plan.start) && Number.isSafeInteger(plan.until) &&
    plan.start <= Date.now() && Date.now() < plan.until, "Expired or future batch");
  assert((plan.app === "offline" && plan.backup === "offline") ||
    (plan.app !== plan.backup && [plan.app, plan.backup].every(r => /^[1-9]\d*\.[1-9]\d*$/.test(r))));
}

function begin(root, tested, app, backup, until) {
  const plan = { version: 1, tested, ...source(tested), app, backup, batch: randomUUID(),
    start: Date.now(), until: Date.parse(until) };
  current(plan);
  const batch = join(directory(root), key(plan));
  mkdir(batch);
  save(join(batch, "plan.json"), plan);
  console.log(batch, digest(plan));
}

// Count and identify the full reviewed suites, including the optional 7zz case.
// New cases require updating this expectation after checking the actual titles.
const cases = {
  migration: [38, "3e2bfaae21d8c0804a990a7e400152a8effc8152a05f022b748ae582bc8d7029"],
  exchange: [2, "fb0b1d3197e9e37d04a4484192c3b9611839077615068795ee3caaf8692d03c6"],
};
export function summary(result, suite) {
  const [file] = result.testResults;
  const tests = file.assertionResults;
  assert(result.success === true && result.testResults.length === 1 && file.status === "passed");
  assert(result.numFailedTests === 0 && result.numPendingTests === 0 && result.numTodoTests === 0);
  assert(result.numPassedTests === tests.length && result.numTotalTests === tests.length);
  assert(tests.every(t => t.status === "passed" && !t.failureMessages.length));
  const names = [tests.length, digest(tests.map(t => t.fullName).sort())];
  assert.deepEqual(names, cases[suite]);
  return { names, start: result.startTime, end: Math.ceil(file.endTime) };
}

function archives(dir) {
  return files.map(name => {
    const data = read(join(dir, name));
    return { name, bytes: data.length, sha256: hash(data) };
  });
}
function exported(batch, os, plan) {
  const dir = directory(join(batch, os));
  const out = json(join(dir, "export.json"));
  assert(out.os === os && out.node === "22.20.0");
  native(os, out.arch, out.machine, out.windows);
  assert(out.plan === digest(plan) && typeof out.release === "string" && out.release.length);
  assert.deepEqual(out.files, archives(dir));
  assert.notEqual(out.files[0].sha256, out.files[1].sha256);
  return out;
}

function host(batch, plan, os) {
  const out = exported(batch, os, plan);
  const peer = platforms.find(p => p !== os);
  const incoming = json(join(batch, os, "import.json"));
  assert.equal(incoming.receiver, digest(out));
  const other = exported(batch, peer, plan);
  assert.equal(incoming.sender, digest(other));
  assert.equal(incoming.source, peer);
  assert(incoming.restore.start >= other.self.end);
  let after = plan.start;
  for (const [run, suite] of [[out.migration, "migration"], [out.export, "exchange"],
    [out.self, "exchange"], [incoming.restore, "exchange"]]) {
    assert.deepEqual(run.names, cases[suite]);
    assert(Number.isSafeInteger(run.start) && Number.isSafeInteger(run.end) &&
      after <= run.start && run.start <= run.end && run.end <= Date.now());
    after = run.end;
  }
  return digest({ out, incoming });
}

function run(os, dir, suite, from, expected) {
  const scratch = mkdtempSync(join(dir, "run-"));
  const env = { PATH: process.env.PATH, HOME: scratch, USERPROFILE: scratch, TMPDIR: scratch,
    TEMP: scratch, TMP: scratch, APPDATA: scratch, LOCALAPPDATA: scratch, CI: "1" };
  if (os === "win32") env.SystemRoot = process.env.SystemRoot;
  if (suite === "exchange") {
    env.BACKUP_EXCHANGE = from ? "import" : "export";
    env.BACKUP_EXCHANGE_DIR = from ? join(scratch, "incoming") : dir;
    if (from) {
      env.BACKUP_SOURCE = from;
      mkdir(env.BACKUP_EXCHANGE_DIR);
      const src = join(dir, "..", from);
      for (const file of files) writeFileSync(join(env.BACKUP_EXCHANGE_DIR, file), read(join(src, file)), { flag: "wx" });
      assert.deepEqual(archives(env.BACKUP_EXCHANGE_DIR), expected);
    }
  }
  const report = join(scratch, "result.json");
  execFileSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "tests/backup-" + suite + ".test.ts",
    "--reporter=json", "--outputFile=" + report], { env, stdio: "inherit" });
  return summary(json(report), suite);
}

function execute(command, batch, expected) {
  const os = process.platform;
  const plan = json(join(directory(batch), "plan.json"));
  current(plan);
  const windows = os === "win32" ? process.env.PROCESSOR_ARCHITECTURE : undefined;
  native(os, process.arch, machine(), windows);
  assert.equal(process.versions.node, "22.20.0");
  assert.equal(digest(plan), expected);
  assert(!existsSync(join(batch, "verified.json")));
  assert.equal(inputs(process.cwd()), plan.inputs);
  const modules = directory(join(process.cwd(), "node_modules"));
  const vitest = directory(join(modules, "vitest"));
  assert.equal(JSON.parse(readFileSync(join(vitest, "package.json"))).version, "5.0.0");
  const dir = join(batch, os);
  if (command === "export") {
    mkdir(dir);
    const migration = run(os, dir, "migration");
    const output = run(os, dir, "exchange");
    const before = archives(dir);
    const self = run(os, dir, "exchange", os, before);
    assert.deepEqual(archives(dir), before);
    assert.equal(inputs(process.cwd()), plan.inputs);
    const out = { os, arch: process.arch, machine: machine(), windows, node: process.versions.node, release: release(),
      plan: expected, migration, export: output, files: before, self };
    save(join(dir, "export.json"), out);
    console.log(digest(out));
  } else {
    assert(!existsSync(join(dir, "import.json")));
    const peer = platforms.find(p => p !== os);
    const receiver = digest(exported(batch, os, plan));
    const other = exported(batch, peer, plan);
    const sender = digest(other);
    const restore = run(os, dir, "exchange", peer, other.files);
    assert.equal(inputs(process.cwd()), plan.inputs);
    save(join(dir, "import.json"), { source: peer, receiver, sender, restore });
    console.log(host(batch, plan, os));
  }
}

function verify(batch, peer) {
  const plan = json(join(directory(batch), "plan.json"));
  current(plan);
  const local = host(batch, plan, "darwin");
  assert.equal(host(batch, plan, "win32"), peer, "Compare the Windows operator's receipt out of band");
  const proof = { local, peer, plan: digest(plan) };
  save(join(batch, "verified.json"), proof);
  console.log(key(plan), digest(proof));
}

// Only the operator's private directory is a trust source. Never import a file
// from a PR, a workflow log, a repository path or an artifact automatically.
export function proof(root, target, parents) {
  assert(root && process.getuid);
  const home = realpathSync(directory(root));
  assert(!(home + sep).startsWith(realpathSync(git("rev-parse", "--show-toplevel").trim()) + sep));
  const batch = directory(join(home, key(target)));
  for (const path of [home, batch]) {
    const stat = lstatSync(path);
    assert(stat.uid === process.getuid() && !(stat.mode & 0o077));
  }
  const plan = json(join(batch, "plan.json"));
  current(plan);
  const { tested, app, backup, inputs, tree } = plan;
  assert.deepEqual({ tested, app, backup }, target);
  assert.deepEqual({ inputs, tree }, source(tested));
  if (parents) assert.equal(git("show", "-s", "--format=%P", tested).trim(), parents.join(" "));
  const receipt = json(join(batch, "verified.json"));
  assert.deepEqual(receipt, { local: host(batch, plan, "darwin"), peer: host(batch, plan, "win32"), plan: digest(plan) });
  return { tree, until: plan.until, digest: digest(receipt) };
}

if (import.meta.main) {
  process.umask(0o077);
  const [command, ...args] = process.argv.slice(2);
  if (command === "begin" && args.length === 5) begin(...args);
  else if (["export", "import"].includes(command) && args.length === 2) execute(command, ...args);
  else if (command === "verify" && args.length === 2) verify(...args);
  else throw Error("Expected begin, export, import or verify. See docs/ci.md.");
}

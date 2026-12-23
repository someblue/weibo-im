// Offline, on the host. The approved launch channel must supply independent
// observations. Never query the machine, start an executable or trust its proof alone.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

const mode = "native-self-check-v1";
const pid = n => Number.isInteger(n) && n > 0 && n < 0xffffffff;
const digest = /^[0-9a-f]{64}$/;
const hash = data => createHash("sha256").update(data).digest("hex");

// JSON.parse keeps only the last duplicate key. Count *all* string tokens
// followed by a colon and compare with surviving members, including nested ones.
export function parseEvidence(bytes) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  let members = 0;
  const result = JSON.parse(text, (_, value) => {
    if (value && typeof value === "object" && !Array.isArray(value)) members += Object.keys(value).length;
    return value;
  });
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?/g)) {
    if (token.endsWith(":")) members--;
  }
  assert.equal(members, 0, "duplicate JSON member");
  return result;
}

export function preflight(slot, expected, before, bytes) {
  const { identifier, revision, port, binary } = slot;
  const tag = identifier.slice(-16);
  assert.match(tag, /^[0-9a-f]{16}$/);
  assert.match(revision, /^[0-9a-f]{40}$/);
  assert.ok(Number.isInteger(port) && port >= 49152 && port <= 65535);
  assert.deepEqual(slot, { mode, identifier: "com.someblue.weibo-im.qa-" + tag,
    name: "Weibo IM QA " + tag, binary: "im-qa-" + tag, port, revision });
  assert.match(expected.commit, /^[0-9a-f]{40}$/);
  assert.notEqual(expected.commit, revision);
  assert.match(expected.build, /^[A-Za-z0-9_-]{8,64}$/);
  assert.match(expected.sha256, digest);
  const { commit, build, sha256, arch, signer } = expected;
  assert.deepEqual(expected, { commit, build, sha256, arch, signer,
    branch: "qa/windows-probe-" + tag, source: revision, port });
  assert.ok(["arm64", "x64"].includes(expected.arch));
  assert.equal(hash(bytes), expected.sha256);
  assert.equal(bytes.readUInt16LE(0), 0x5a4d);
  const pe = bytes.readUInt32LE(60);
  assert.ok(pe >= 64 && bytes.readUInt32LE(pe) === 0x4550);
  assert.equal(bytes.readUInt16LE(pe + 4), expected.arch === "arm64" ? 0xaa64 : 0x8664);
  assert.equal(bytes.readUInt16LE(pe + 24), 0x20b);
  assert.equal(bytes.readUInt16LE(pe + 24 + 68), 2); // Windows GUI
  for (const text of [mode, identifier, binary + ".exe", revision, expected.commit, expected.build]) {
    assert.ok(bytes.includes(text), "missing native QA identity");
  }

  if (expected.signer !== "unsigned") assert.match(expected.signer, digest);
  assert.match(before.local, /^C:\\Users\\[^\\/:*?"<>|~\x00-\x1f]+(?<![ .])\\AppData\\Local$/);
  assert.ok(pid(before.session));
  const root = win32.join(before.local, identifier);
  const image = win32.join(root, binary + ".exe");
  assert.deepEqual(before, {
    local: before.local, root, image, entries: [binary + ".exe"], arch: expected.arch,
    session: before.session, sha256: expected.sha256, signer: expected.signer,
    ordinaryUser: true, unlockedIdle: true, privateNtfs: true, unlinked: true, fresh: true,
    signatureApproved: true, policyAllowed: true, port, listeners: [],
  });
  return "QA_INPUTS_MATCH";
}

function instance(before, { owner, created }) {
  assert.ok(pid(owner));
  assert.match(created, /^[0-9a-f]{16}$/);
  assert.notEqual(created, "0000000000000000");
  return { owner, created, image: before.image, session: before.session };
}

// A comparison alone can never count an execution. The CLI pins the input
// bytes and live handle identity before accepting the first matching receipt.
export function receipt(slot, expected, before, bytes, observed, proof, proofBytes) {
  preflight(slot, expected, before, bytes);
  assert.deepEqual(proof, parseEvidence(proofBytes));
  const { port } = slot;
  const { session, root } = before;
  const { owner, created } = instance(before, observed);
  const { browser, elapsedMs } = observed;
  assert.ok(pid(browser) && owner !== browser);
  assert.ok(Number.isInteger(elapsedMs) && elapsedMs >= 5000 && elapsedMs <= 75000);
  assert.deepEqual(observed, {
    owner, created, image: before.image, session, browser, port, live: [{ address: "127.0.0.1", port, owner }],
    browserSession: session, browserData: win32.join(root, "state", "webview"),
    exited: true, exitCode: 0, elapsedMs, listeners: [], unlockedIdle: true, hidden: true,
    freshPrivateFile: win32.join(root, "state", "proof.json"), proofSha256: hash(proofBytes),
  });
  assert.match(proof.instance, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(proof, {
    mode, slot: slot.identifier, source: slot.revision, commit: expected.commit, build: expected.build,
    sha256: expected.sha256, owner, created, session, browser, port, instance: proof.instance,
    browserExited: true, browserExitCode: 0, jobActive: 1, privateProfile: true,
    portRebound: true, result: "hidden-session-prompt",
  });
  return "QA_EVIDENCE_MATCH";
}

function readPrivate(path, limit = 2048) {
  assert.equal(realpathSync(path), resolve(path));
  const parent = lstatSync(dirname(resolve(path)));
  const stat = lstatSync(path);
  assert.ok(parent.isDirectory() && parent.uid === process.getuid() && !(parent.mode & 0o077));
  assert.equal(stat.uid, parent.uid);
  assert.ok(stat.isFile() && stat.nlink === 1 && stat.size <= limit);
  return readFileSync(path);
}

export function verify(args) {
  assert.ok([4, 5, 6].includes(args.length));
  const raw = args.map((file, i) => readPrivate(file, i === 3 ? 128 * 1024 * 1024 : 2048));
  const data = raw.map((bytes, i) => i === 3 ? bytes : parseEvidence(bytes));
  const [slot, , before, , sample] = data;
  assert.equal(basename(args[3]), slot.binary + ".exe");
  if (args.length === 6) receipt(...data, raw[5]);
  else preflight(...data);

  // One fresh slot per launch. The trusted host retains these records beside
  // slot.json, separate from guest files. Never overwrite or reset a slot.
  const dir = dirname(resolve(args[0]));
  const file = name => join(dir, ".qa-" + name);
  const load = name => parseEvidence(readPrivate(file(name)));
  const pin = (name, value) => writeFileSync(file(name), JSON.stringify(value),
    { flag: "wx", mode: 0o600, flush: true });
  const { dev, ino } = lstatSync(dir, { bigint: true });
  const source = hash(JSON.stringify([String(dev), String(ino), ...raw.slice(0, 4).map(hash)]));
  const now = Date.now();
  if (args.length === 4) {
    for (const name of ["bound", "accepted"]) {
      assert.equal(lstatSync(file(name), { throwIfNoEntry: false }), undefined);
    }
    pin("prepared", { source, at: now });
    return "QA_PREFLIGHT";
  }
  const plan = load("prepared");
  assert.deepEqual(plan, { source, at: plan.at });
  const identity = instance(before, sample);
  const live = args.length === 5 ? null : load("bound");
  const bound = live === null ? now : live.at;
  assert.ok(Number.isSafeInteger(plan.at) && Number.isSafeInteger(bound) && bound <= now);
  // Compare FILETIME at 100 ns precision with the host clock's millisecond intervals.
  const ticks = BigInt("0x" + identity.created) - 116444736000000000n;
  assert.ok(ticks >= BigInt(plan.at) * 10000n && ticks < BigInt(bound + 1) * 10000n);
  assert.ok(BigInt(bound) * 10000n <= ticks + 75000n * 10000n);
  const binding = { source, preparedAt: plan.at, at: bound, identity: hash(JSON.stringify(identity)) };
  if (args.length === 5) {
    assert.deepEqual(sample, identity);
    assert.equal(lstatSync(file("accepted"), { throwIfNoEntry: false }), undefined);
    pin("bound", binding);
    return "QA_BOUND";
  }
  assert.deepEqual(live, binding);
  const end = ticks + BigInt(sample.elapsedMs) * 10000n;
  assert.ok(BigInt(bound) * 10000n <= end && end < BigInt(now + 1) * 10000n);
  const result = hash(JSON.stringify([plan, binding, hash(raw[4]), hash(raw[5])]));
  try {
    pin("accepted", result);
    return "QA_OK hidden-session-prompt replay-only owner-and-exit-verified";
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    assert.equal(load("accepted"), result);
    return "QA_REVIEW";
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(verify(process.argv.slice(2)));
  } catch {
    // Assertion text can contain private paths and process identifiers.
    console.error("QA_REJECTED");
    process.exitCode = 1;
  }
}

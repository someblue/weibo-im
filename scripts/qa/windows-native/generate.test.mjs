import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { assets } from "./assets.mjs";
import { generate } from "./generate.mjs";
import { parseEvidence, preflight, receipt, verify } from "./receipt.mjs";

const revision = process.env.QA_WINDOWS_SOURCE || "463bfad0da3ecff9308122a999368a85f84596db";
const text = (path, name) => fs.readFileSync(join(path, name), "utf8");

test("reject duplicate evidence members, even escaped or nested, without mistaking string data for keys", () => {
  const parse = input => parseEvidence(Buffer.from(input));
  for (const input of ['{"exitCode":5,"exitCode":0}', '{"x":1,"x":1}',
    '{"live":[{"owner":1,"own\\u0065r":2}]}', '{"k":{"wrong":true},"k":{}}']) {
    assert.throws(() => parse(input), /duplicate JSON member/);
  }
  assert.throws(() => parseEvidence(Buffer.from([34, 0xff, 34])));
  const value = { name: 'a "key": 2', data: [{ "": 1 }, { "": 2 }] };
  assert.deepEqual(parse(JSON.stringify(value, null, 2)), value);
});

test("pin one launch and distinguish first acceptance from review of the exact original", t => {
  const tag = "a".repeat(16), port = 50001, identifier = "com.someblue.weibo-im.qa-" + tag;
  const binary = "im-qa-" + tag, mode = "native-self-check-v1";
  const slot = { identifier, port, name: "Weibo IM QA " + tag, binary, revision, mode };
  // Header and string fixture only, never a runnable application.
  const commit = "b".repeat(40), build = "test_build", signer = "c".repeat(64);
  const bytes = Buffer.alloc(512);
  bytes.write("MZ");
  bytes.writeUInt32LE(64, 60);
  bytes.write("PE", 64);
  bytes.writeUInt16LE(0xaa64, 68);
  bytes.writeUInt16LE(0x20b, 88);
  bytes.writeUInt16LE(2, 156);
  bytes.write([mode, identifier, binary + ".exe", revision, commit, build].join("\0"), 200);
  const hash = data => createHash("sha256").update(data).digest("hex");
  const sha256 = hash(bytes);
  const expected = { commit, build, signer, sha256, arch: "arm64", source: revision, port,
    branch: "qa/windows-probe-" + tag };
  const local = String.raw`C:\Users\Fixture\AppData\Local`, root = local + "\\" + identifier;
  const image = root + "\\" + binary + ".exe";
  const session = 1, owner = 2, browser = 3, created = "01dc000000000001";
  const startMs = Number((BigInt("0x" + created) - 116444736000000000n) / 10000n);
  let now = startMs - 1000;
  t.mock.method(Date, "now", () => now);
  const before = { local, root, image, entries: [binary + ".exe"], arch: "arm64",
    session, sha256, signer, ordinaryUser: true, unlockedIdle: true, privateNtfs: true, unlinked: true,
    fresh: true, signatureApproved: true, policyAllowed: true, port, listeners: [] };
  const proof = { mode, slot: identifier, source: revision, commit, build, sha256, owner, created, session,
    browser, port, instance: "00000000-0000-4000-8000-000000000000", browserExited: true, browserExitCode: 0,
    jobActive: 1, privateProfile: true, portRebound: true, result: "hidden-session-prompt" };
  const proofBytes = Buffer.from(JSON.stringify(proof));
  const active = { owner, created, image, session };
  const observed = { ...active, browser, port, live: [{ address: "127.0.0.1", port, owner }],
    browserSession: session, browserData: root + "\\state\\webview", proofSha256: hash(proofBytes),
    exited: true, exitCode: 0, elapsedMs: 7500, listeners: [], unlockedIdle: true, hidden: true,
    freshPrivateFile: root + "\\state\\proof.json" };
  const args = [slot, expected, before, bytes, observed, proof, proofBytes];
  assert.equal(preflight(...args), "QA_INPUTS_MATCH");
  assert.equal(receipt(...args), "QA_EVIDENCE_MATCH");
  const reject = (index, changes) => {
    for (const [key, value] of Object.entries(changes)) {
      const copy = args.slice();
      copy[index] = { ...args[index], [key]: value };
      if (index === 5) {
        copy[6] = Buffer.from(JSON.stringify(copy[5]));
        copy[4] = { ...observed, proofSha256: hash(copy[6]) };
      }
      assert.throws(() => receipt(...copy), "accepted " + key);
    }
  };
  reject(0, { mode: undefined, binary: "weibo-im", port: 43183, revision: commit, extra: "" });
  reject(1, { branch: "main", commit: revision, build: "other_build", signer: "unsigned", sha256: signer });
  reject(2, { image: root, local: "\\\\shared\\fixture", entries: ["state"], privateNtfs: false, fresh: false,
    unlinked: false, listeners: [owner], arch: "x64", signatureApproved: false, policyAllowed: undefined,
    ordinaryUser: false, unlockedIdle: false, sha256: signer, signer: "invalid" });
  reject(4, { owner: browser, created: "01dc000000000002", browser: 4, port: 50002, live: [],
    listeners: [owner], image: root, session: 2, exited: false, exitCode: 2, elapsedMs: 75001,
    hidden: false, freshPrivateFile: root, browserSession: 2, browserData: root, proofSha256: signer });
  reject(5, { instance: "", slot: "", source: commit, sha256: signer, jobActive: 2, browserExited: false,
    browserExitCode: 1, portRebound: false, privateProfile: false, result: "", unexpected: true });
  for (const offset of [0, 64, 68, 88, 156, 200]) {
    const bad = Buffer.from(bytes);
    bad[offset] ^= 1;
    const sha256 = hash(bad);
    assert.throws(() => preflight(slot, { ...expected, sha256 }, { ...before, sha256 }, bad));
  }
  const dir = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), "qa-receipt-"));
  try {
    const files = args.slice(0, 6).map((data, i) => {
      const path = join(dir, i === 3 ? binary + ".exe" : i + ".json");
      fs.writeFileSync(path, i === 3 ? data : JSON.stringify(data), { flag: "wx", mode: 0o600 });
      return path;
    });
    const tool = fileURLToPath(new URL("./receipt.mjs", import.meta.url));
    const cli = (...paths) => spawnSync(process.execPath, [tool, ...paths], { encoding: "utf8" });
    const first = files.slice(0, 4);
    const bind = [...first, join(dir, "live.json")];
    const put = (path, value) => fs.writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
    put(bind[4], active);
    assert.throws(() => verify(files));
    assert.equal(verify(first), "QA_PREFLIGHT");
    assert.throws(() => verify(first));
    assert.throws(() => verify(files));
    assert.throws(() => verify(bind)); // creation in the future
    now = startMs + 100;
    put(bind[4], { ...active, created: "01db000000000001" });
    assert.throws(() => verify(bind)); // old complete evidence predates this launch
    put(bind[4], active);
    put(files[1], { ...expected, signer: "unsigned" });
    put(files[2], { ...before, signer: "unsigned" });
    assert.throws(() => verify(bind)); // internally consistent but different source facts
    put(files[1], expected);
    put(files[2], before);
    assert.equal(verify(bind), "QA_BOUND");
    assert.throws(() => verify(bind));
    assert.throws(() => verify(files)); // live sample alone cannot stand for exit
    now = startMs + 8000;
    const other = { ...proof, instance: "11111111-1111-4111-8111-111111111111" };
    put(files[5], other);
    assert.throws(() => verify(files)); // guest digest still pins original UUID
    const changed = { ...proof, owner: 8 };
    put(files[5], changed);
    put(files[4], { ...observed, owner: 8, live: [{ ...observed.live[0], owner: 8 }],
      proofSha256: hash(JSON.stringify(changed)) });
    assert.throws(() => verify(files)); // both sources swapped after binding
    put(files[5], proof);
    fs.writeFileSync(files[4], JSON.stringify(observed).replace('"exitCode":0', '"exitCode":3,"exitCode":0'));
    assert.throws(() => verify(files), /duplicate JSON member/);
    put(files[4], observed);
    assert.match(verify(files), /^QA_OK /);
    now += 86400000;
    assert.equal(verify(files), "QA_REVIEW");
    assert.equal(cli(...files).stdout.trim(), "QA_REVIEW");
    put(files[5], other);
    put(files[4], { ...observed, proofSha256: hash(JSON.stringify(other)) });
    assert.throws(() => verify(files)); // conflicting second claim
    put(files[5], proof);
    put(files[4], observed);
    assert.equal(verify(files), "QA_REVIEW");
    const transplant = fs.mkdtempSync(join(dir, "copy-"));
    for (const entry of [".qa-prepared", ".qa-bound", "0.json"]) {
      fs.copyFileSync(join(dir, entry), join(transplant, entry));
    }
    assert.throws(() => verify([join(transplant, "0.json"), ...files.slice(1)]));
    fs.unlinkSync(join(transplant, ".qa-prepared"));
    assert.throws(() => verify([join(transplant, "0.json"), ...first.slice(1)]));
    fs.linkSync(files[5], join(dir, "other"));
    const rejected = cli(...files);
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, "");
    assert.equal(rejected.stderr.trim(), "QA_REJECTED");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("fresh source overlays isolate Windows from all installed product entry points", () => {
  assert.throws(() => generate("HEAD"));
  const ids = new Set();
  for (let n = 0; n < 2; n++) {
    const path = generate(revision);
    try {
      const source = join(path, "source");
      const slot = JSON.parse(text(path, "slot.json"));
      assert.match(slot.identifier, /^com\.someblue\.weibo-im\.qa-[a-f0-9]{16}$/);
      assert.ok(slot.port >= 49152 && slot.port <= 65535);
      ids.add(slot.identifier);
      assert.equal(slot.revision, revision);
      assert.equal(fs.statSync(path).mode & 0o077, 0);
      const config = JSON.parse(text(source, "src-tauri/tauri.conf.json"));
      assert.equal(config.identifier, slot.identifier);
      assert.equal(config.mainBinaryName, slot.binary);
      assert.deepEqual(config.app.windows, []);
      assert.deepEqual(config.app.security.capabilities[0].permissions, []);
      assert.equal(config.bundle.resources, undefined);
      assert.equal(config.plugins, undefined);
      assert.deepEqual(Object.keys(JSON.parse(text(source, "src-tauri/tauri.windows.conf.json"))), ["bundle"]);
      assert.deepEqual(fs.readdirSync(join(source, "src-tauri/capabilities")), []);
      const host = text(source, "src-tauri/src/main.rs");
      assert.ok(host.includes(slot.identifier) && host.includes(String(slot.port)) && host.includes(revision));
      assert.match(host, /\.visible\(false\)\s*\.focused\(false\)\s*\.focusable\(false\)/);
      assert.match(host, /"127\.0\.0\.1", PORT/);
      assert.match(host, /NewWindowResponse::Deny/);
      assert.match(host, /include_bytes!\("\.\.\/target\/qa-contacts.json"\)/);
      assert.doesNotMatch(host, /43183|43184|weibo_im_lib|\.plugin\(|invoke_handler|\.show\(|TcpStream::connect|Command::new/);
      assert.deepEqual(fs.readdirSync(path).sort(), ["slot.json", "source"]);
      assert.equal(slot.mode, "native-self-check-v1");
      assert.ok(host.includes(slot.binary + ".exe") && host.includes(slot.mode));
      assert.match(host, /\.incognito\(true\)[\s\S]*\.additional_browser_args\(""\)/);
      assert.match(host, /BrowserProcessId[\s\S]*IsInPrivateModeEnabled[\s\S]*UserDataFolder/);
      assert.match(host, /Boundary::open[\s\S]*Job::start[\s\S]*run_return[\s\S]*job.drained[\s\S]*create_new\(true\)/);
      const win = text(source, "src-tauri/src/qa_windows.rs");
      assert.match(win, /IsProcessInJob[\s\S]*AssignProcessToJobObject[\s\S]*IsProcessInJob\(child.raw/);
      assert.match(win, /WaitForSingleObject\(browser.raw[\s\S]*GetExitCodeProcess[\s\S]*while self.active\(\)\? != 1/);
      for (const name of ["GetNamedSecurityInfoW", "FILE_ATTRIBUTE_REPARSE_POINT", "nNumberOfLinks",
        "TokenElevation", "GetLastInputInfo", "OpenInputDesktop", "RegOpenKeyExW", "IsWow64Process2"]) {
        assert.ok(win.includes(name), name);
      }
      assert.doesNotMatch(host + win, /TerminateProcess|TerminateJobObject|SetInformationJobObject|SetNamedSecurityInfo|--disable|PowerShell|\.ps1/i);
      const original = file => execFileSync("git", ["show", revision + ":" + file], { encoding: "utf8" });
      const lock = "src-tauri/Cargo.lock", toml = "src-tauri/Cargo.toml";
      assert.equal(text(source, lock).replace(' "serde_json",\n "sha2",\n "tauri",', ' "serde_json",\n "tauri",')
        .replace(/ "uuid",\n "webview2-com",\n( "windows",\n)? "windows-core 0\.61\.2",\n "windows-sys 0\.61\.2",/,
          ' "uuid",\n$1 "windows-sys 0.61.2",'), original(lock));
      assert.equal(text(source, toml).split("[target.'cfg(windows)'.dependencies]")[0],
        original(toml).split("[target.'cfg(windows)'.dependencies]")[0]);
      assert.equal(text(source, ".github/workflows/windows.yml"), original(".github/workflows/windows.yml"));
      assert.ok(!fs.existsSync(join(source, "src-tauri/target")));
      assert.match(text(source, "tests/windows-qa-contract.test.ts"), /await GET\(\)/);
    } finally {
      fs.rmSync(path, { recursive: true });
    }
  }
  assert.equal(ids.size, 2);
});

test("exact front-end inventory fails closed on wrong source, build, path or altered bytes", () => {
  const root = fs.mkdtempSync(join(tmpdir(), "im-qa-static-"));
  try {
    const files = {};
    const manifest = { revision, platform: "win32-arm64", buildId: "test_build", files };
    const build = "server/.next/BUILD_ID";
    const index = "server/.next/server/app/index.html";
    const header = String.raw`<script>window.__next_f.push("\"b\":\"test_build\"")</script>`;
    const style = '<link rel="stylesheet" href="/_next/static/chunks/1.css">';
    const script = '<script src="/_next/static/chunks/1.js" async=""></script>';
    const table = () => assets(root, revision, "arm64");
    const save = () => fs.writeFileSync(join(root, "manifest.json"), JSON.stringify(manifest));
    fs.mkdirSync(join(root, "server/.next/server/app"), { recursive: true });
    fs.mkdirSync(join(root, "server/.next/static/chunks"), { recursive: true });
    function put(name, value) {
      fs.writeFileSync(join(root, name), value);
      files[name] = createHash("sha256").update(value).digest("hex");
      save();
    }
    files["server/server.js"] = "not shipped";
    put(build, manifest.buildId);
    put(index, header + style + script);
    put("server/.next/static/chunks/1.js", "void 0");
    put("server/.next/static/chunks/1.css", "body {}");
    assert.equal(table().split("include_bytes!").length - 1, 3);
    assert.throws(() => assets(root, "0".repeat(40), "arm64"));
    assert.throws(() => assets(root, revision, "x64"), /wrong target/);
    assert.throws(() => assets(root, revision), /unsupported target/);
    put(build, "different");
    assert.throws(table, /wrong BUILD_ID/);
    put(build, manifest.buildId);
    for (const [page, why] of [
      [style + script, /homepage build ID/],
      [header + style, /requires script/],
      [header + style + "<!--" + script + "-->", /requires script/],
      [header + style + script.replace("1.js", "missing.js"), /missing script/],
      [header + style.replace("1.css", "missing.css") + script, /missing stylesheet/],
      [header + style + script + '<link rel="preload" as="script" href="/wrong.js">', /missing preload/],
    ]) {
      put(index, page);
      assert.throws(table, why);
    }
    put(index, header + style + script);
    for (const name of ["../outside", "unrelated/_buildManifest.js", "chunks/inject.txt", "chunks/a.js\""]) {
      const key = "server/.next/static/" + name;
      files[key] = "0000";
      save();
      assert.throws(table);
      delete files[key];
    }
    save();
    fs.writeFileSync(join(root, "server/.next/static/chunks/1.js"), "altered");
    assert.throws(table, /asset integrity/);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
});

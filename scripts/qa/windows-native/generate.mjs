// Only export a reviewed commit. Never accept an existing output directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "../identity.mjs";
import { variant } from "../native-variant.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: resolve(here, "../../.."), maxBuffer: 64 * 1024 ** 2 });
const template = name => fs.readFileSync(join(here, name), "utf8");
// Only the archived Windows target references these already locked crates directly.
function nativeBindings(read) {
  const features = ["Win32_Security_Authorization", "Win32_Storage_FileSystem", "Win32_System_JobObjects",
    "Win32_System_Registry", "Win32_System_RemoteDesktop", "Win32_System_StationsAndDesktops",
    "Win32_UI_Input_KeyboardAndMouse"];
  const cargo = once(read("src-tauri/Cargo.toml"), 'windows-sys = { version = "0.61", features = [',
    'sha2 = "=0.10.9"\nwebview2-com = "=0.38.2"\nwindows-core = "=0.61.2"\n' +
    'windows-sys = { version = "0.61", features = [' + features.map(f => JSON.stringify(f) + ", ").join(""));
  const lock = read("src-tauri/Cargo.lock");
  for (const pkg of ["sha2@0.10.9", "webview2-com@0.38.2", "windows-core@0.61.2", "windows-sys@0.61.2"]) {
    const [name, version] = pkg.split("@");
    assert.ok(lock.includes('name = "' + name + '"\nversion = "' + version + '"\n'), "locked binding " + pkg);
  }
  const updated = once(lock, /name = "weibo-im"\n[^[]*\[[^\]]+\]/, block =>
    once(once(block, ' "serde_json",', ' "serde_json",\n "sha2",'),
      /( "windows",\n)? "windows-sys 0\.61\.2",/, ' "webview2-com",\n$1 "windows-core 0.61.2",\n "windows-sys 0.61.2",'));
  return { cargo, updated };
}

export function generate(revision) {
  assert.match(revision, /^[0-9a-f]{40}$/);
  assert.equal(git("rev-parse", "--verify", revision + "^{commit}").toString().trim(), revision);
  const entries = git("ls-tree", "-rz", revision).toString().split("\0").filter(Boolean);
  assert.ok(entries.every(e => /^100(644|755) blob /.test(e)), "Only regular tracked files");
  const slot = variant(randomInt(49152, 65536));
  const tag = slot.identifier.slice(-16);
  const dir = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), "im-win-qa-"));
  const src = join(dir, "source");
  fs.mkdirSync(src, { mode: 0o700 });
  execFileSync("tar", ["-xf", "-", "-C", src], { input: git("archive", "--format=tar", revision) });
  const read = file => fs.readFileSync(join(src, file), "utf8");
  const add = (file, bytes) => fs.writeFileSync(join(src, file), bytes, { flag: "wx" });
  const config = JSON.parse(read("src-tauri/tauri.conf.json"));
  const windows = JSON.parse(read("src-tauri/tauri.windows.conf.json"));
  assert.equal(config.identifier, "com.someblue.weibo-im");
  if (Object.hasOwn(windows, "plugins")) {
    assert.deepEqual(windows.plugins, { "deep-link": { desktop: { schemes: ["weibo-im-notification"] } } });
    // Never let an isolated NSIS install claim the production activation protocol.
    delete windows.plugins;
    fs.writeFileSync(join(src, "src-tauri/tauri.windows.conf.json"), JSON.stringify(windows, null, 2) + "\n");
  }
  assert.deepEqual(Object.keys(windows), ["bundle"]);
  assert.deepEqual(Object.keys(windows.bundle).sort(), ["targets", "useLocalToolsDir", "windows"]);
  assert.deepEqual(windows.bundle.targets, ["nsis"]);
  assert.deepEqual(Object.keys(windows.bundle.windows), ["nsis"]);
  assert.deepEqual(windows.bundle.windows.nsis, { installMode: "currentUser", displayLanguageSelector: true, languages: ["SimpChinese", "English"] });
  assert.equal(config.build.beforeBuildCommand, "pnpm desktop:prepare");
  assert.equal(JSON.parse(read("package.json")).scripts.test, "vitest run");
  assert.match(read("src-tauri/src/main.rs"), /fn main\(\) \{\s*weibo_im_lib::run\(\);\s*\}\s*$/);
  const binary = "im-qa-" + tag;
  const info = { ...slot, revision, binary, mode: "native-self-check-v1" };
  // No distributed runtime, CLI, credentials, product plugins or remote IPC capabilities.
  const qa = {
    identifier: slot.identifier, productName: slot.name, mainBinaryName: binary,
    build: { frontendDist: "bootstrap", beforeBuildCommand: "pnpm desktop:prepare && node scripts/windows-assets.mjs" },
    app: { windows: [], security: { capabilities: [{ identifier: "qa", windows: ["qa"], permissions: [] }] } },
    bundle: { active: true, targets: ["nsis"], icon: config.bundle.icon },
  };
  fs.writeFileSync(join(src, "src-tauri/tauri.conf.json"), JSON.stringify(qa, null, 2) + "\n");
  fs.rmSync(join(src, "src-tauri/capabilities"), { recursive: true });
  fs.mkdirSync(join(src, "src-tauri/capabilities"));
  const host = once(template("host.rs"), "/* SLOT */",
    "const SLOT: &str = \"" + slot.identifier + "\";\nconst PORT: u16 = " + slot.port +
    ";\nconst SOURCE: &str = \"" + revision + "\";\nconst BINARY: &str = \"" + binary + ".exe\";");
  fs.writeFileSync(join(src, "src-tauri/src/main.rs"), host);
  const { cargo, updated } = nativeBindings(read);
  fs.writeFileSync(join(src, "src-tauri/Cargo.toml"), cargo);
  fs.writeFileSync(join(src, "src-tauri/Cargo.lock"), updated);
  add("src-tauri/src/qa_windows.rs", template("qa_windows.rs"));
  add("tests/windows-qa-contract.test.ts", template("contract.ts.in"));
  add("scripts/windows-assets.mjs", template("assets.mjs"));
  fs.writeFileSync(join(dir, "slot.json"), JSON.stringify(info, null, 2) + "\n", { flag: "wx" });
  return dir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 3, "Pass one reviewed full commit SHA");
  process.umask(0o077);
  console.log(generate(process.argv[2]));
}

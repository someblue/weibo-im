// Generate a separate, non-distributable macOS host for the child-exit test only.
// No account directory, live upstream, production listener, GUI input or visible window.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";

const [product, output, mode] = process.argv.slice(2);
const revision = "463bfad0da3ecff9308122a999368a85f84596db";
const src = join(product, "src-tauri");
const config = JSON.parse(readFileSync(join(src, "tauri.conf.json"), "utf8"));
const profile = "com.someblue.weibo-im.rc2.local";
assert.equal(config.identifier, profile);
let lib = readFileSync(join(src, "src/lib.rs"), "utf8");
assert.equal(lib, readFileSync(new URL("lib.rs.in", import.meta.url), "utf8").replace("__PRODUCT_SHA__", revision));
if (mode === "--verify") {
  const runtime = resolve(src, "target/release/bundle/macos/Weibo IM RC2.app/Contents/Resources/runtime");
  const manifest = JSON.parse(readFileSync(join(runtime, "manifest.json"), "utf8"));
  assert.ok(manifest.dirty && manifest.revision === revision && manifest.platform === "darwin-arm64");
  const expected = ["fixture hidden page ready", "fixture mock exited, port still held", "fixture destroyed", "fixture exited"];
  const host = resolve(output, "target/release/weibo-im");
  const binary = readFileSync(host);
  const { identifier } = JSON.parse(readFileSync(join(output, "tauri.conf.json"), "utf8"));
  assert.match(identifier, /^com\.someblue\.weibo-im\.lifecycle-[0-9a-f-]{36}$/);
  assert.ok([...expected, identifier, "QA_SYNTHETIC_RUNTIME", "--require", "native-exit"].every(key => binary.includes(key)));
  assert.ok(!binary.includes("127.0.0.1:43183") && !binary.includes("127.0.0.1:43242"));
  assert.ok(readFileSync(join(output, "mock-upstream.cjs")).equals(readFileSync(new URL("mock-upstream.cjs", import.meta.url))));
  const home = mkdtempSync(resolve(output, "home-"));
  try {
    const result = spawnSync(host, [], {
      cwd: output, encoding: "utf8", timeout: 30000,
      env: { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin", QA_SYNTHETIC_RUNTIME: runtime },
    });
    if (result.error) throw result.error;
    const markers = result.stderr.split("\n").filter(line => expected.includes(line));
    assert.deepEqual(markers, expected);
    console.log(markers.join("\n"));
  } finally { rmSync(home, { recursive: true, force: true }); }
  process.exit(0);
}
assert.equal(mode, undefined);
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const { port } = socket.address();
socket.close();
await once(socket, "close");
assert.ok(port > 49151);
const identifier = "com.someblue.weibo-im.lifecycle-" + randomUUID().toLowerCase();
const onceOnly = (from, to) => {
  const edited = lib.replace(from, () => to);
  assert.notEqual(edited, lib);
  lib = edited;
};
lib = lib.replaceAll("43242", String(port)).replaceAll(profile, identifier);
onceOnly(/fn session\([\s\S]*?\nfn owns_port/, "fn owns_port");
onceOnly(/    use objc2_app_kit[\s\S]*?    let reservation =/, `    let owner = "21";
    let peer = "22";
    let send = false;
    if cfg!(debug_assertions) || app.config().identifier != PROFILE { return Err("wrong fixture".into()); }
    let reservation =`);
onceOnly(/    let home = NSHomeDirectoryForUser[\s\S]*?    let manifest:/,
  '    let runtime = PathBuf::from(env::var("QA_SYNTHETIC_RUNTIME")?);\n    let manifest:');
onceOnly('    command.arg(runtime.join("launcher.cjs"))', `    let profile = scratch.path().join("Library/Application Support/${profile}");
    fs::create_dir_all(&profile)?;
    fs::set_permissions(&profile, fs::Permissions::from_mode(0o700))?;
    let file = profile.join("weibo-session.json");
    fs::write(&file, serde_json::to_vec(&serde_json::json!({"uid": owner, "cookie": uuid::Uuid::new_v4().to_string()}))?)?;
    fs::set_permissions(&file, fs::Permissions::from_mode(0o600))?;
    fs::write(scratch.path().join("identity"), owner)?;
    command.arg("--require").arg(env::current_dir()?.join("mock-upstream.cjs")).arg(runtime.join("launcher.cjs"))`);
onceOnly('.env("HOME", scratch.path())', '.env("QA_MOCK_CASE", "native-exit").env("HOME", scratch.path())');
onceOnly('.title("微博私信 RC2 · 单一测试私聊")', `.visible(false).focused(false)
        .on_page_load(|window, page| {
            if matches!(page.event(), tauri::webview::PageLoadEvent::Finished)
                && matches!(window.is_visible(), Ok(false)) && matches!(window.is_focused(), Ok(false)) {
                eprintln!("fixture hidden page ready");
            }
        })`);
onceOnly("    let handle = app.handle().clone();", `    if window.is_visible()? || window.is_focused()? { return Err("unexpected activation".into()); }
    window.on_window_event(|event| {
        if matches!(event, tauri::WindowEvent::Destroyed) { eprintln!("fixture destroyed"); }
    });
    let handle = app.handle().clone();`);
onceOnly("            matches!(child.child.try_wait(), Ok(None))", `            let status = child.child.try_wait().unwrap();
            if let Some(code) = status {
                if code.code() == Some(67) && TcpListener::bind(ADDRESS).is_err() {
                    eprintln!("fixture mock exited, port still held");
                }
            }
            status.is_none()`);
onceOnly("let app = tauri::Builder", "let mut app = tauri::Builder");
onceOnly("    app.run(|app, event|", "    app.set_activation_policy(tauri::ActivationPolicy::Prohibited);\n    app.run(|app, event|");
onceOnly("drop(service.lock().unwrap().take());", 'drop(service.lock().unwrap().take());\n                eprintln!("fixture exited");');
assert.doesNotMatch(lib, /NSHomeDirectoryForUser|app_data_dir|43242|43183|NSRunningApplication/);
config.identifier = identifier;
config.productName = "DM Lifecycle Fixture";
config.build = { frontendDist: "bootstrap" };
config.bundle = { active: false, icon: config.bundle.icon };
config.plugins = {};
mkdirSync(output, { mode: 0o700 });
for (const file of ["Cargo.lock", "Cargo.toml", "bootstrap", "icons", "build.rs", "capabilities", "src/main.rs"]) {
  cpSync(join(src, file), join(output, file), { recursive: true });
}
cpSync(new URL("mock-upstream.cjs", import.meta.url), join(output, "mock-upstream.cjs"));
writeFileSync(join(output, "src/lib.rs"), lib);
writeFileSync(join(output, "tauri.conf.json"), JSON.stringify(config));
console.log("Generated ephemeral hidden host", port);

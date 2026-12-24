// Generate a separate, non-distributable macOS host for synthetic DM and child-exit tests only.
// No account directory, live upstream, production listener, GUI input or visible window.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { checkedRuntime, previous, quotes, reviewedProduct } from "./products.mjs";
import { quoteJourney } from "./quote-journey.mjs";

// Keep the old two-path invocation pinned to the previous candidate.
const [product, output, ...args] = process.argv.slice(2);
const verify = args.at(-1) === "--verify";
if (verify) args.pop();
assert.ok(args.length <= 1);
const [revision = previous] = args;
const { version } = reviewedProduct(revision);
assert.equal(version, "0.4.3");
assert.equal(JSON.parse(readFileSync(join(product, "package.json"), "utf8")).version, version);
const src = join(product, "src-tauri");
const config = JSON.parse(readFileSync(join(src, "tauri.conf.json"), "utf8"));
const profile = "com.someblue.weibo-im.rc2.local";
assert.equal(config.identifier, profile);
let lib = readFileSync(join(src, "src/lib.rs"), "utf8");
assert.equal(lib, readFileSync(new URL("lib.rs.in", import.meta.url), "utf8").replace("__PRODUCT_SHA__", revision));
if (verify) {
  const { runtime } = checkedRuntime(resolve(src, "target/release/bundle/macos/Weibo IM RC2.app/Contents/Resources/runtime"), revision);
  const exit = ["fixture hidden page ready", "fixture mock exited, port still held", "fixture destroyed", "fixture exited"];
  const address = readFileSync(join(output, "src/lib.rs"), "utf8").match(/^const ADDRESS: &str = "(127\.0\.0\.1:(\d+))";$/m);
  assert.ok(address && Number(address[2]) > 49151 && Number(address[2]) <= 65535);
  const host = resolve(output, "target/release/weibo-im");
  const binary = readFileSync(host);
  const { identifier } = JSON.parse(readFileSync(join(output, "tauri.conf.json"), "utf8"));
  assert.match(identifier, /^com\.someblue\.weibo-im\.lifecycle-[0-9a-f-]{36}$/);
  assert.ok([...exit, identifier, revision, address[1], "QA_SYNTHETIC_RUNTIME", "--require", "native-exit"].every(key => binary.includes(key)));
  assert.ok(!binary.includes("127.0.0.1:43183") && !binary.includes("127.0.0.1:43242"));
  assert.ok(readFileSync(join(output, "mock-upstream.cjs")).equals(readFileSync(new URL("mock-upstream.cjs", import.meta.url))));
  const cases = [["native-exit", ["exit"]]];
  if (revision === quotes) cases.push(["quote-context", ["back", "latest", "first-back", "first-latest"]],
    ["quote-probe", ["back", "latest"]]);
  for (const [scenario, actions] of cases) {
    for (const action of actions) {
      const home = mkdtempSync(resolve(output, "home-"));
      try {
        const result = spawnSync(host, [], {
          cwd: output, encoding: "utf8", timeout: 65000,
          env: { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin",
            QA_SYNTHETIC_RUNTIME: runtime, QA_MOCK_CASE: scenario, QA_ACTION: action },
        });
        if (result.error) throw result.error;
        const expected = action === "exit" ? exit : [exit[0], "fixture quotes passed", ...exit.slice(2)];
        const markers = result.stderr.split("\n").filter(line => [...exit, "fixture quotes passed", "fixture quotes failed"].includes(line));
        assert.deepEqual(markers, expected, scenario + " " + action);
        const released = createServer().listen(Number(address[2]), "127.0.0.1");
        await once(released, "listening");
        released.close();
        await once(released, "close");
        console.log(scenario, action, ...markers, "port released");
      } finally { rmSync(home, { recursive: true, force: true }); }
    }
  }
  process.exit(0);
}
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
onceOnly("fs::{MetadataExt, PermissionsExt}", "fs::PermissionsExt");
onceOnly("path::{Path, PathBuf}", "path::PathBuf");
// Give the synthetic host time to reap its child before the outer timeout.
onceOnly("Duration::from_secs(300)", "Duration::from_secs(50)");
onceOnly(/fn uid\([\s\S]*?\nfn owns_port/, "fn owns_port");
onceOnly(/    use objc2_app_kit[\s\S]*?    let reservation =/, `    let owner = "21";
    let peer = "22";
    let send = false;
    let action = env::var("QA_ACTION")?;
    let scenario = match (env::var("QA_MOCK_CASE")?.as_str(), action.as_str()) {
        ("native-exit", "exit") => "native-exit",${revision === quotes ? `
        ("quote-context", "back" | "latest" | "first-back" | "first-latest") => "quote-context",
        ("quote-probe", "back" | "latest") => "quote-probe",` : ""}
        _ => return Err("Invalid synthetic scenario".into()),
    };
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
onceOnly('.tempdir_in("/private/tmp")?', '.tempdir_in(env::temp_dir())?');
onceOnly('.env("HOME", scratch.path())', `.env("QA_MOCK_CASE", scenario).env("QA_FIXTURE_REVISION", "${revision}").env("HOME", scratch.path())`);
onceOnly("    app.manage(Mutex", `    let calls = service._scratch.path().join("requests");
    app.manage(Mutex`);
onceOnly("    let url: tauri::Url", `    use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
    let finished = Arc::new(AtomicBool::new(false));
    let result = finished.clone();
    let mut init = init;
    if scenario != "native-exit" {
        let journey = r###"(${quoteJourney})"###;
        let probe = scenario == "quote-probe";
        let latest = action.ends_with("latest");
        let first_only = action.starts_with("first-");
        init.push_str(&format!("if(window.__dmQA?.send===false) {journey}({probe},{latest},{first_only}).then(()=>document.title='dm-check-ok',()=>document.title='dm-check-error');"));
    }
    let url: tauri::Url`);
onceOnly("        .on_navigation(", `        .on_document_title_changed(move |window, title| {
            if matches!(title.as_str(), "dm-check-ok" | "dm-check-error") && scenario != "native-exit" {
                let expected = if scenario == "quote-probe" { vec!["lookup-14", "lookup-9"] } else { vec!["lookup-14"] };
                // Normal polling can repeat the latest page. No other probes or outbound calls.
                let checked = fs::read_to_string(&calls).is_ok_and(|log| {
                    log.starts_with("verify\\nlatest\\n")
                        && log.lines().filter(|line| !matches!(*line, "verify" | "latest")).eq(expected)
                });
                if title == "dm-check-ok" && checked && matches!(window.is_visible(), Ok(false)) && matches!(window.is_focused(), Ok(false)) {
                    eprintln!("fixture quotes passed");
                } else { eprintln!("fixture quotes failed"); }
                result.store(true, Ordering::Release);
            }
        })
        .on_navigation(`);
onceOnly("if !alive || Instant::now() >= expires", "if !alive || finished.load(Ordering::Acquire) || Instant::now() >= expires");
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

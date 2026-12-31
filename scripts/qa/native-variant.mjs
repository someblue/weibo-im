// Overlay only a disposable archive. Every replacement fails closed on source drift.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";

import { identity, identityFiles, once } from "./identity.mjs";

export function variant(port) {
  assert.ok(Number.isInteger(port) && port >= 49152 && port <= 65535);
  const tag = randomBytes(8).toString("hex");
  return { port, name: "Weibo IM QA " + tag, identifier: "com.someblue.weibo-im.qa-" + tag };
}

export function overlay(base, slot, revision, commitAt) {
  const { port, name, identifier } = slot;
  const origin = "http://127.0.0.1:" + port;
  const config = JSON.parse(base["src-tauri/tauri.conf.json"]);
  assert.equal(config.identifier, "com.someblue.weibo-im");
  config.productName = name;
  config.identifier = identifier;
  config.plugins = {};
  config.build = { frontendDist: "bootstrap" };
  config.bundle.targets = ["app"];
  const files = { "src-tauri/tauri.conf.json": JSON.stringify(config) };
  // Read-only diagnostics and visibility, no login, updater, opener, clipboard or notifications.
  files["src-tauri/capabilities/qa.json"] = JSON.stringify({
    identifier: "qa", windows: ["main"], remote: { urls: [origin] }, permissions: ["core:window:allow-is-visible", "allow-read-desktop-log"],
  });
  let lib = base["src-tauri/src/lib.rs"];
  lib = once(lib, /\.manage\(image_clipboard::ClipboardFile[\s\S]*?\.setup\(\|app\| \{/, ".manage(support::Snapshots::default()).invoke_handler(tauri::generate_handler![support::read_desktop_log]).setup(|app| {");
  lib = once(lib, /#\[cfg\(target_os = "macos"\)\]\s*if busy && activate_existing_instance[\s\S]*?report_startup_failure\(app, error\.as_ref\(\), busy\);/,
    'eprintln!("QA startup failure busy={busy}: {error}");');
  // Apply before the event loop begins. Doing this inside setup is too late on macOS.
  lib = once(lib, "let app = builder", "let mut app = builder");
  lib = once(lib, "app.run(|app, event| match event {", `app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
    app.run(|app, event| match event {`);
  lib = once(lib, /#\[cfg\(target_os = "macos"\)\]\s*tauri::RunEvent::Reopen[\s\S]*?tauri::RunEvent::Exit =>/, "tauri::RunEvent::Exit =>");
  lib = once(lib, "let _ = notification_diagnostics::enable_foreground_notification_presentation();",
    `if cfg!(debug_assertions) || app.config().identifier != "${identifier}" {
        return Err("wrong QA host".into());
    }`);
  lib = once(lib, '.title("微博私信")', `.title("${name}")
        .focused(false)
        .incognito(true)
        .on_page_load(|window, page| {
            if matches!(page.event(), tauri::webview::PageLoadEvent::Finished)
                && page.url().as_str() == "${origin}/"
                && matches!(window.is_visible(), Ok(false))
                && matches!(window.is_focused(), Ok(false)) {
                eprintln!("QA hidden page ready");
                // Exercise real main-window IPC without UI input. Only a checksum leaves the WebView.
                let _ = window.eval(r#"const readQaLog = session => window.__TAURI_INTERNALS__.invoke('read_desktop_log', {
                    target:{accountId:'uid:1',conversationKey:'group:1',askMid:'2',session}
                });
                readQaLog('stale').then(()=>{throw Error('stale preview')},()=>readQaLog('qa')).then(async ({text})=>{
                    const bytes=new TextEncoder().encode(text);
                    const digest=await crypto.subtle.digest('SHA-256',bytes);
                    const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
                    return fetch('/qa-log-check',{method:'POST',headers:{'x-qa-digest':hash}});
                })"#);
            }
        })`);
  lib = once(lib, /#\[cfg\(target_os = "macos"\)\]\s*\{\s*let name = objc2_foundation[\s\S]*?login::start_renewal\(app.handle\(\).clone\(\)\);/,
    `if window.is_visible()? || window.is_focused()? { return Err("unexpected QA activation".into()); }
    window.with_webview(|webview| unsafe {
        let view = &*webview.inner().cast::<objc2_web_kit::WKWebView>();
        if !view.configuration().websiteDataStore().isPersistent() {
            eprintln!("QA ephemeral storage");
        }
    })?;
    let owner = app.handle().clone();
    std::thread::spawn(move || {
        let _ = std::io::stdin().read_line(&mut String::new());
        owner.exit(0);
    });`);
  lib = once(lib, /#\[cfg\(target_os = "macos"\)\]\s*fn activate_existing_instance[\s\S]*?#\[cfg\(test\)\]/, "#[cfg(test)]");
  if (slot.foreground) {
    lib += "\n" + fs.readFileSync(new URL("./foreground.rs", import.meta.url), "utf8");
    lib = once(lib, "let _ = std::io::stdin().read_line(&mut String::new());", `if show_requested(std::io::stdin().lock()) {
            if owner.set_activation_policy(tauri::ActivationPolicy::Accessory).is_ok()
                && window.show().is_ok() && window.set_focus().is_ok() {
                eprintln!("QA window shown");
                let _ = std::io::stdin().read_line(&mut String::new());
            }
        }`);
  }
  files["src-tauri/src/lib.rs"] = lib;
  let runtime = once(base["src-tauri/src/runtime.rs"], "pub const PORT: u16 = 43183;", "pub const PORT: u16 = " + port + ";");
  runtime = once(runtime, "let captured = login_env::capture(&login_env::login_shell(), login_env::CAPTURE_TIMEOUT);",
    'let captured = login_env::CapturedEnvironment { variables: Default::default(), source: "isolated QA".into() };');
  runtime = once(runtime, 'command.arg(runtime.join("launcher.cjs")).current_dir(data);',
    `command.env_clear().env("HOME", data).env("PATH", "/usr/bin:/bin")
            .env("TMPDIR", data).env("NODE_COMPILE_CACHE", data.join("cache"))
            .arg(runtime.join("launcher.cjs")).current_dir(data);`);
  runtime = once(runtime, /if let Ok\(downloads\) = app.path\(\).download_dir\(\) \{[^}]+\}/,
    `let downloads = data.join("downloads");
        fs::create_dir_all(&downloads)?;
        command.env("WEIBO_IM_DOWNLOAD_DIR", downloads);`);
  runtime = once(runtime, 'fs::create_dir_all(&data)?;', `if !data.ends_with("${identifier}") || data.join("weibo-session.json").exists() {
            return Err("QA requires a clean, isolated profile".into());
        }
        fs::create_dir_all(&data)?;`);
  runtime = once(runtime, "let service = Self {", `let pid = child.id();
        let owns_port = || -> bool {
            Command::new("/usr/sbin/lsof")
                .args(["-nP", "-a", "-p", &pid.to_string(), &format!("-iTCP:{PORT}"), "-sTCP:LISTEN", "-Fn"])
                .output().is_ok_and(|o| o.status.success() && String::from_utf8_lossy(&o.stdout)
                    .lines().any(|line| line == format!("n{address}")))
        };
        let service = Self {`);
  runtime = once(runtime, "drop(reservation);", `if manifest["qaSlot"] != "${identifier}" || manifest["qaPort"] != PORT ||
            manifest["revision"] != "${revision}" || manifest["buildId"].as_str().unwrap_or("").is_empty() {
            return Err("wrong QA manifest".into());
        }
        let instance = uuid::Uuid::new_v4().to_string();
        drop(reservation);`);
  runtime = once(runtime, "command.env_clear()", 'command.env_clear().env("WEIBO_QA_INSTANCE", &instance)');
  runtime = once(runtime, "if let Ok(mut stream) =", `if !owns_port() {
                thread::sleep(Duration::from_millis(100));
                continue;
            }
            if let Ok(mut stream) =`);
  runtime = once(runtime, "HTTP/1.1\\r\\nHost:", "HTTP/1.0\\r\\nHost:");
  runtime = once(runtime, '&& response.contains(manifest["buildId"].as_str().ok_or("Missing build ID")?)',
    `&& response.split_once("\\r\\n\\r\\n")
                        .and_then(|(_, body)| serde_json::from_str::<serde_json::Value>(body).ok())
                        .is_some_and(|health| health["service"] == "weibo-im-desktop"
                            && health["instance"] == instance && health["serverPid"] == pid
                            && health["revision"] == manifest["revision"] && health["buildId"] == manifest["buildId"])
                    && owns_port() && service.child.lock().unwrap().try_wait()?.is_none()`);
  runtime = once(runtime, '"port": PORT,', '"qaSlot": manifest["qaSlot"], "instance": instance, "port": PORT,');
  files["src-tauri/src/runtime.rs"] = runtime;
  // Pin the shipped QA CLI before any request, including stale runtime.json or explicit overrides.
  for (const file of ["src/cli/discovery.ts", "src/cli/help.ts"]) {
    files[file] = once(base[file], "127.0.0.1:43183", "127.0.0.1:" + port)
      .replaceAll("com.someblue.weibo-im", identifier);
  }
  Object.assign(files, identity(base, revision, slot));
  // Exercise the actual shell key and request schema, with a synthetic recipient
  // in place of a signed-in account. This archive cannot submit a message.
  const route = "src/app/api/desktop/support/route.ts";
  files[route] = once(base[route], "return jsonResponse(await supportReply(input.data));",
    'return jsonResponse(input.data.action === "inspect" && input.data.target.askMid === "2" ? { session: "qa" } : null);');
  files["scripts/desktop-launcher.cjs"] = "if (process.env.PORT !== '" + port + "') throw Error('QA port mismatch');\n" +
    base["scripts/qa/loopback.cjs"] + "\n" + base["scripts/desktop-launcher.cjs"].replaceAll("43183", String(port));
  files["scripts/desktop-launcher.cjs"] = stressPipes(files["scripts/desktop-launcher.cjs"]);
  // An archive intentionally has no .git directory. Keep the actual source revision and mark it dirty.
  files["scripts/prepare-desktop.mjs"] = once(base["scripts/prepare-desktop.mjs"],
    /revision: execFileSync\("git"[^\n]+\n  dirty: execFileSync\("git"[^\n]+/,
    "revision: " + JSON.stringify(revision) + ",\n  dirty: true,")
    .replace(/commitAt: execFileSync\("git"[^\n]+/, "commitAt: " + JSON.stringify(commitAt) + ",");
  files["scripts/sign-desktop.mjs"] = once(base["scripts/sign-desktop.mjs"], "Weibo IM.app", name + ".app");
  return files;
}

export function templates(dir) {
  const files = ["src/app/api/desktop/support/route.ts", "src-tauri/tauri.conf.json", "src-tauri/src/lib.rs", "src-tauri/src/runtime.rs",
    "src/cli/discovery.ts", "src/cli/help.ts", ...identityFiles, "scripts/qa/loopback.cjs",
    "scripts/desktop-launcher.cjs", "scripts/prepare-desktop.mjs", "scripts/sign-desktop.mjs"];
  return Object.fromEntries(files.map(f => [f, fs.readFileSync(join(dir, f), "utf8")]));
}

// Don't race the first snapshot against the synthetic rotation burst. The actual
// server can report ready only after both writes have left Node's stream buffers.
export function stressPipes(launcher) {
  const start = 'require(path.join(__dirname, "server/server.js"));';
  return once(launcher, start, `
let pendingQaWrites = 2;
function qaFlushed(error) {
  if (error) throw error;
  if (--pendingQaWrites === 0) ${start}
}
process.stdout.write("Cookie: SUB=qa-private\\n" + 'IM1 {"event":"quote_save_failed"}\\n'.repeat(25000), qaFlushed);
process.stderr.write('Authorization: Bearer qa-private\\nIM1 {"event":"environment_fallback"}\\n', qaFlushed);
`);
}

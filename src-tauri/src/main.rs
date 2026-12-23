// Windows release-only QA main. No product service, plugins, tray, child Node or command handlers.
#![windows_subsystem = "windows"]

use std::{
    env, fs,
    io::{self, BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::atomic::{AtomicBool, Ordering::SeqCst},
    thread,
    time::Duration,
};
use tauri::{webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindowBuilder};

const SLOT: &str = "com.someblue.weibo-im.qa-1e42a1125204bdf2";
const PORT: u16 = 52297;
const SOURCE: &str = "463bfad0da3ecff9308122a999368a85f84596db";
include!("../target/windows-assets.rs");
const CONTACTS: &[u8] = include_bytes!("../target/qa-contacts.json");
static REPLAYED: AtomicBool = AtomicBool::new(false);
static READY: AtomicBool = AtomicBool::new(false);
const CSP: &str = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; \
    img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; \
    base-uri 'none'; form-action 'none'; object-src 'none'; worker-src 'none'";

fn serve(mut stream: TcpStream, agent: &str) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    let mut headers = BufReader::new((&stream).take(8192)).lines();
    let Some(Ok(line)) = headers.next() else { return Ok(()) };
    let Some(path) = line.strip_prefix("GET ").and_then(|s| s.strip_suffix(" HTTP/1.1")) else {
        return Ok(());
    };
    let (mut host, mut ua) = (false, false);
    loop {
        let Some(Ok(line)) = headers.next() else { return Ok(()) };
        if line.is_empty() { break; }
        let Some((key, value)) = line.split_once(':') else { return Ok(()) };
        if key.eq_ignore_ascii_case("Host") {
            if host || value.trim() != format!("127.0.0.1:{PORT}") { return Ok(()); }
            host = true;
        }
        if key.eq_ignore_ascii_case("User-Agent") {
            if ua || value.trim() != agent { return Ok(()); }
            ua = true;
        }
    }
    if !host || !ua { return Ok(()); }

    let (status, mime, bytes): (&str, &str, &[u8]) = if path == "/api/weibo/contacts" {
        REPLAYED.store(true, SeqCst);
        ("401 Unauthorized", "application/json", CONTACTS)
    } else if let Some((_, mime, bytes)) = FILES.iter().find(|item| item.0 == path) {
        ("200 OK", *mime, *bytes)
    } else {
        ("404 Not Found", "text/plain", b"")
    };
    write!(stream, "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\n\
        Cache-Control: private, no-store\r\nContent-Security-Policy: {CSP}\r\n\
        Permissions-Policy: camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=()\r\n\
        X-Content-Type-Options: nosniff\r\nX-DNS-Prefetch-Control: off\r\nConnection: close\r\n\r\n", bytes.len())?;
    stream.write_all(bytes)
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let root = app.path().app_local_data_dir()?;
    let exe = env::current_exe()?;
    let boot = uuid::Uuid::parse_str(&env::var("IM_QA_BOOT")?)?.to_string();
    if cfg!(debug_assertions) || !cfg!(windows) || app.config().identifier != SLOT
        || !(49152..=65535).contains(&PORT) || !root.ends_with(SLOT)
        || exe.parent() != Some(root.as_path()) || env::var("IM_QA_COMMIT")? != COMMIT
        || env::var("IM_QA_SOURCE")? != SOURCE || env::var("IM_QA_BUILD")? != BUILD
        || env::vars_os().any(|(k,_)| {
            let name = k.to_string_lossy().to_ascii_uppercase();
            name.starts_with("WEBVIEW2_") || name.starts_with("WEIBO_")
        })
    {
        return Err("QA launch identity mismatch".into());
    }
    // Bind once in the host itself. No port discovery, service handoff or reconnect fallback.
    let listener = TcpListener::bind(("127.0.0.1", PORT))?;
    let state = root.join("state");
    fs::create_dir(&state)?;
    let profile = state.join("webview");
    fs::create_dir(&profile)?;
    let agent = format!("IM-QA/{boot}");
    for _ in 0..6 {
        let socket = listener.try_clone()?;
        let user_agent = agent.clone();
        thread::spawn(move || {
            for stream in socket.incoming().flatten() {
                let _ = serve(stream, &user_agent);
            }
        });
    }

    let url = tauri::Url::parse(&format!("http://127.0.0.1:{PORT}/"))?;
    let signal = format!("qa-ready-{boot}");
    let script = r#"
        window.addEventListener('DOMContentLoaded', () => {
          const check = () => {
            const banner = document.querySelector('[data-testid=session-prompt]');
            const button = banner?.querySelector('button[data-testid=session-login]');
            if (banner?.textContent.includes('尚未登录微博') && button?.textContent.trim() === '登录微博'
                && button.getBoundingClientRect().width > 0 && !document.hasFocus()) {
              observer.disconnect();
              document.title = '__SIGNAL__';
            }
          };
          const observer = new MutationObserver(check);
          observer.observe(document.body, {subtree:true, childList:true, characterData:true, attributes:true});
          check();
        }, {once:true});
    "#.replace("__SIGNAL__", &signal);
    let origin = url.clone();
    let view = WebviewWindowBuilder::new(app, "qa", WebviewUrl::External(url.clone()))
        .title(SLOT)
        .visible(false).focused(false).focusable(false).skip_taskbar(true)
        .inner_size(1080.0, 720.0)
        .incognito(true).data_directory(profile)
        .disable_drag_drop_handler().devtools(false)
        .user_agent(&agent)
        .on_navigation(move |target| target == &origin)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .initialization_script(script)
        .on_document_title_changed(move |window, title| {
            if title != signal || !REPLAYED.load(SeqCst)
                || !window.url().is_ok_and(|value| value == url)
                || !matches!(window.is_visible(), Ok(false))
                || !matches!(window.is_focused(), Ok(false)) { return; }
            READY.store(true, SeqCst);
        })
        .build()?;
    if view.is_visible()? || view.is_focused()? { return Err("QA activation".into()); }
    let owner = app.handle().clone();
    thread::spawn(move || {
        for _ in 0..200 {
            if READY.load(SeqCst) {
                let proof = serde_json::json!({
                    "slot": SLOT, "source": SOURCE, "commit": COMMIT, "build": BUILD, "instance": boot,
                    "port": PORT, "owner": std::process::id(), "result": "hidden-session-prompt"
                });
                let ok = fs::write(state.join("proof.tmp"), proof.to_string())
                    .and_then(|_| fs::rename(state.join("proof.tmp"), state.join("proof.json"))).is_ok();
                // Give the verifier time to sample the still-live listener and WebView2 child.
                thread::sleep(Duration::from_secs(5));
                owner.exit(if ok { 0 } else { 3 });
                return;
            }
            thread::sleep(Duration::from_millis(200));
        }
        owner.exit(4);
    });
    Ok(())
}

fn main() {
    let result = tauri::Builder::default()
        .setup(|app| {
            // Returning an error from Tauri's setup hook panics in the native event loop.
            if setup(app).is_err() { app.handle().exit(2); }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                window.app_handle().exit(5);
            }
        })
        .run(tauri::generate_context!());
    if result.is_err() { std::process::exit(2); }
}

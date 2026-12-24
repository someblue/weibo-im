// Windows release-only QA main. No product service, plugins, tray, child Node or command handlers.
#![windows_subsystem = "windows"]

use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{self, BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        Arc, Mutex, OnceLock,
    },
    thread,
    time::Duration,
};
use tauri::{webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindowBuilder};
use webview2_com::{
    take_pwstr,
    Microsoft::Web::WebView2::Win32::{ICoreWebView2Environment7, ICoreWebView2_13},
};
use windows_core::Interface;
mod qa_windows;
use qa_windows::{desktop, require, Boundary, Handle, Job, Result, Stage};

const SLOT: &str = "com.someblue.weibo-im.qa-a7dc07cec63c2539";
const PORT: u16 = 57934;
const SOURCE: &str = "d170fcb51450ac9a1e330cf6ec04feaeb1869219";
const BINARY: &str = "im-qa-a7dc07cec63c2539.exe";
include!("../target/windows-assets.rs");
const CONTACTS: &[u8] = include_bytes!("../target/qa-contacts.json");
static REPLAYED: AtomicBool = AtomicBool::new(false);
static READY: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);
static FAILED: AtomicBool = AtomicBool::new(false);
static COMPLETED: AtomicBool = AtomicBool::new(false);
const CSP: &str = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; \
    img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; \
    base-uri 'none'; form-action 'none'; object-src 'none'; worker-src 'none'";

fn serve(mut stream: TcpStream, agent: &str) -> io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    let mut headers = BufReader::new((&stream).take(8192)).lines();
    let Some(Ok(line)) = headers.next() else {
        return Ok(());
    };
    let Some(path) = line
        .strip_prefix("GET ")
        .and_then(|s| s.strip_suffix(" HTTP/1.1"))
    else {
        return Ok(());
    };
    let (mut host, mut ua) = (false, false);
    loop {
        let Some(Ok(line)) = headers.next() else {
            return Ok(());
        };
        if line.is_empty() {
            break;
        }
        let Some((key, value)) = line.split_once(':') else {
            return Ok(());
        };
        if key.eq_ignore_ascii_case("Host") {
            if host || value.trim() != format!("127.0.0.1:{PORT}") {
                return Ok(());
            }
            host = true;
        }
        if key.eq_ignore_ascii_case("User-Agent") {
            if ua || value.trim() != agent {
                return Ok(());
            }
            ua = true;
        }
    }
    if !host || !ua {
        return Ok(());
    }

    let (status, mime, bytes): (&str, &str, &[u8]) = if path == "/api/weibo/contacts" {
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
    stream.write_all(bytes)?;
    if status == "401 Unauthorized" {
        REPLAYED.store(true, SeqCst);
    }
    Ok(())
}

struct Probe {
    boundary: Boundary,
    job: Job,
    boot: String,
    browser: OnceLock<(u32, Mutex<Option<Handle>>)>,
}

impl Probe {
    fn browser_live(&self) -> Result<bool> {
        let Some((_, holder)) = self.browser.get() else {
            return Ok(false);
        };
        let guard = holder.lock().map_err(|_| "browser lock")?;
        self.job.live_browser(guard.as_ref().ok_or("missing handle")?)?;
        Ok(true)
    }
}

// COM calls stay on the WebView's owner thread. Never discover browsers by name.
fn verify_webview(probe: &Probe, view: tauri::webview::PlatformWebview) -> Result<()> {
    let profile = probe.boundary.root.join("state").join("webview");
    unsafe {
        let mut pid = 0;
        let mut folder = windows_core::PWSTR::null();
        let mut private = windows_core::BOOL::default();
        let browser = view.controller().CoreWebView2()?;
        browser.BrowserProcessId(&mut pid)?;
        browser
            .cast::<ICoreWebView2_13>()?
            .Profile()?
            .IsInPrivateModeEnabled(&mut private)?;
        require(private.as_bool())?;
        view.environment()
            .cast::<ICoreWebView2Environment7>()?
            .UserDataFolder(&mut folder)?;
        require(!folder.is_null() && std::path::Path::new(&take_pwstr(folder)) == profile)?;
        probe.boundary.directory(&profile)?;
        let child = probe.job.browser(pid, probe.boundary.session)?;
        require(probe.browser.set((pid, Mutex::new(Some(child)))).is_ok())
    }
}

fn setup(app: &mut tauri::App, probe: Arc<Probe>) -> Result<()> {
    let root = &probe.boundary.root;
    require(
        app.config().identifier == SLOT
            && app.path().app_local_data_dir()? == *root
            && app.path().home_dir()? == std::path::Path::new(&env::var("USERPROFILE")?),
    )?;
    let profile = root.join("state").join("webview");
    let agent = format!("IM-QA/{}", probe.boot);
    let url = tauri::Url::parse(&format!("http://127.0.0.1:{PORT}/"))?;
    let signal = format!("qa-ready-{}", probe.boot);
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
        .visible(false)
        .focused(false)
        .focusable(false)
        .skip_taskbar(true)
        .inner_size(1080.0, 720.0)
        .incognito(true)
        // Supply no overrides. The pinned Wry default would disable SmartScreen.
        .additional_browser_args("")
        .data_directory(profile)
        .disable_drag_drop_handler()
        .devtools(false)
        .user_agent(&agent)
        .on_navigation(move |target| target == &origin)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .initialization_script(script)
        .on_document_title_changed(move |window, title| {
            if title != signal
                || !REPLAYED.load(SeqCst)
                || !window.url().is_ok_and(|value| value == url)
                || !matches!(window.is_visible(), Ok(false))
                || !matches!(window.is_focused(), Ok(false))
            {
                return;
            }
            READY.store(true, SeqCst);
        })
        .build()?;
    require(!view.is_visible()? && !view.is_focused()?)?;
    let live = probe.clone();
    view.with_webview(move |wv| {
        if verify_webview(&live, wv).is_err() {
            FAILED.store(true, SeqCst);
        }
    })?;
    let owner = app.handle().clone();
    thread::spawn(move || {
        let mut samples = 0;
        for _ in 0..225 {
            let browser = probe.browser_live();
            if FAILED.load(SeqCst)
                || desktop(probe.boundary.session).ok() != Some(probe.boundary.input)
                || browser.is_err()
                || !matches!(view.is_visible(), Ok(false))
                || !matches!(view.is_focused(), Ok(false))
            {
                FAILED.store(true, SeqCst);
                owner.exit(5);
                return;
            }
            if READY.load(SeqCst) && matches!(browser, Ok(true)) {
                // Leave the owned listener and browser live for an independent sample.
                if samples == 25 {
                    if view.close().is_ok() {
                        COMPLETED.store(true, SeqCst);
                    } else {
                        FAILED.store(true, SeqCst);
                        owner.exit(3);
                    }
                    return;
                }
                samples += 1;
            }
            thread::sleep(Duration::from_millis(200));
        }
        owner.exit(4);
    });
    Ok(())
}

fn check(stage: &mut Stage) -> Result<()> {
    *stage = Stage::Build;
    require(cfg!(windows) && !cfg!(debug_assertions) && (49152..=65535).contains(&PORT))?;
    let boundary = Boundary::open(SLOT, BINARY, stage)?;
    let job = Job::start(stage)?;
    *stage = Stage::ImageRead;
    let digest = format!("{:x}", Sha256::digest(fs::read(boundary.root.join(BINARY))?));
    let state = boundary.root.join("state");
    *stage = Stage::Bind;
    let listener = TcpListener::bind(("127.0.0.1", PORT))?;
    *stage = Stage::Address;
    require(listener.local_addr()?.ip().is_loopback() && listener.local_addr()?.port() == PORT)?;
    *stage = Stage::Nonblocking;
    listener.set_nonblocking(true)?;
    // Prepare only a new private profile. No user or machine environment changes.
    *stage = Stage::Environment;
    let mut remove = Vec::new();
    for (key, _) in env::vars_os() {
        let name = key.to_string_lossy().to_ascii_uppercase();
        require(
            !name.starts_with("WEBVIEW2_") && !name.starts_with("WEIBO_") && !name.starts_with("IM_QA_"),
        )?;
        if !matches!(name.as_str(), "SYSTEMROOT" | "LOCALAPPDATA" | "USERPROFILE") {
            remove.push(key);
        }
    }
    *stage = Stage::CreateState;
    fs::create_dir(&state)?;
    *stage = Stage::Other;
    boundary.directory(&state)?;
    fs::create_dir(state.join("webview"))?;
    boundary.directory(&state.join("webview"))?;
    for key in remove {
        env::remove_var(key);
    }
    env::set_var("WINDIR", r"C:\Windows");
    env::set_var("PATH", r"C:\Windows\System32");
    env::set_var("TEMP", &state);
    env::set_var("TMP", &state);
    let probe = Arc::new(Probe {
        boundary,
        job,
        boot: uuid::Uuid::new_v4().to_string(),
        browser: OnceLock::new(),
    });
    let mut workers = Vec::new();
    for _ in 0..6 {
        let socket = listener.try_clone()?;
        let agent = format!("IM-QA/{}", probe.boot);
        workers.push(thread::spawn(move || {
            while !STOP.load(SeqCst) {
                match socket.accept() {
                    Ok((stream, _)) => {
                        let _ = serve(stream, &agent);
                    }
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10))
                    }
                    Err(_) => {
                        FAILED.store(true, SeqCst);
                        break;
                    }
                }
            }
        }));
    }
    drop(listener);
    let run = probe.clone();
    let app = tauri::Builder::default()
        .setup(move |app| {
            if setup(app, run).is_err() {
                FAILED.store(true, SeqCst);
                app.handle().exit(2);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                FAILED.store(true, SeqCst);
                window.app_handle().exit(5);
            }
        })
        .build(tauri::generate_context!())?;
    let code = app.run_return(|_, _| {});
    STOP.store(true, SeqCst);
    for worker in workers {
        require(worker.join().is_ok())?;
    }
    let (browser_pid, holder) = probe.browser.get().ok_or("missing browser")?;
    let browser = holder
        .lock()
        .map_err(|_| "browser lock")?
        .take()
        .ok_or("missing handle")?;
    probe.job.drained(browser)?;
    require(
        code == 0
            && COMPLETED.load(SeqCst)
            && !FAILED.load(SeqCst)
            && desktop(probe.boundary.session)? == probe.boundary.input,
    )?;
    drop(TcpListener::bind(("127.0.0.1", PORT))?);
    probe.boundary.directory(&state)?;
    let job_active = probe.job.active()?;
    require(job_active == 1)?;
    let proof = serde_json::json!({
        "mode":"native-self-check-v1", "slot":SLOT, "source":SOURCE, "commit":COMMIT, "build":BUILD,
        "instance":probe.boot, "port":PORT, "owner":std::process::id(), "browser":browser_pid,
        "session":probe.boundary.session, "created":probe.boundary.created, "sha256":digest,
        "browserExited":true, "browserExitCode":0, "jobActive":job_active,
        "portRebound":true, "privateProfile":true, "result":"hidden-session-prompt"
    });
    let mut output = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(state.join("proof.json"))?;
    output.write_all(proof.to_string().as_bytes())?;
    output.sync_all()?;
    Ok(())
}

fn main() {
    let mut stage = Stage::Other;
    if check(&mut stage).is_err() {
        std::process::exit(stage as i32);
    }
}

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
mod deadline {
// Host-local monotonic clock. No window, process enumeration or Job handles.
use std::{
    io,
    sync::{
        atomic::{AtomicU8, Ordering::SeqCst},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};

// Ordered milestones, not diagnoses. The high bit freezes the first timeout.
#[derive(Clone, Copy)]
#[repr(u8)]
pub enum Phase {
    Admission = 60,
    Runtime = 61,
    Setup = 62,
    WindowBuild = 63,
    WindowCheck = 64,
    ComDispatch = 65,
    ComVerify = 66,
    AwaitReplay = 67,
    AwaitPrompt = 68,
    Sampling = 69,
    Closing = 70,
    LoopExit = 71,
    Workers = 72,
    Browser = 73,
    FinalChecks = 74,
    Receipt = 75,
}
const EXPIRED: u8 = 128;

pub struct Deadline {
    start: Instant,
    limit: Duration,
    phase: AtomicU8,
}

impl Deadline {
    pub fn arm(
        limit: Duration,
        hard: Duration,
        stop: impl FnOnce(i32) + Send + 'static,
    ) -> io::Result<Arc<Self>> {
        let clock = Arc::new(Self {
            start: Instant::now(),
            limit,
            phase: AtomicU8::new(Phase::Admission as u8),
        });
        // Arm the last resort first. Never wait here on a lock, UI request or join.
        let fuse = clock.clone();
        thread::Builder::new().spawn(move || {
            fuse.wait(hard);
            std::process::exit(fuse.expire());
        })?;
        let grace = clock.clone();
        thread::Builder::new().spawn(move || {
            grace.wait(limit);
            stop(grace.expire());
        })?;
        Ok(clock)
    }

    fn wait(&self, target: Duration) {
        loop {
            let left = target.saturating_sub(self.start.elapsed());
            if left.is_zero() { return; }
            thread::sleep(left);
        }
    }

    fn expire(&self) -> i32 {
        (self.phase.fetch_or(EXPIRED, SeqCst) & !EXPIRED) as i32
    }

    // Callers enforce the clock themselves even if either timer has not run yet.
    pub fn status(&self, otherwise: i32) -> i32 {
        self.status_at(self.start.elapsed(), otherwise)
    }

    fn status_at(&self, elapsed: Duration, otherwise: i32) -> i32 {
        if elapsed >= self.limit || self.phase.load(SeqCst) & EXPIRED != 0 {
            self.expire()
        } else {
            otherwise
        }
    }

    pub fn enter(&self, phase: Phase) -> bool {
        self.status(0) == 0 && self.phase.fetch_max(phase as u8, SeqCst) & EXPIRED == 0
    }

    pub fn remaining(&self) -> Duration {
        self.limit.saturating_sub(self.start.elapsed())
    }

    // A delayed flush cannot publish. If the final no-replace rename itself
    // stalls, even a complete file cannot redeem the failed process exit.
    pub fn publish<E>(&self, commit: impl FnOnce() -> Result<(), E>) -> Result<bool, E> {
        if self.status(0) != 0 {
            return Ok(false);
        }
        commit()?;
        Ok(self.status(0) == 0)
    }
}
}

use deadline::{Deadline, Phase};
mod qa_windows;
use qa_windows::{desktop, require, Boundary, Handle, Job, Result, Stage};

const SLOT: &str = "com.someblue.weibo-im.qa-a61be877eb99c49b";
const PORT: u16 = 60360;
const SOURCE: &str = "4a0e15d9efc1765bd4c50ab3ab955399bc0666d4";
const BINARY: &str = "im-qa-a61be877eb99c49b.exe";
include!("../target/windows-assets.rs");
const CONTACTS: &[u8] = include_bytes!("../target/qa-contacts.json");
static REPLAYED: AtomicBool = AtomicBool::new(false);
static READY: AtomicBool = AtomicBool::new(false);
static FAILED: AtomicBool = AtomicBool::new(false);
static LISTENER: Mutex<Option<TcpListener>> = Mutex::new(None);
static APP: OnceLock<std::sync::Weak<tauri::AppHandle>> = OnceLock::new();

fn stop_listening() {
    // One nonblocking listener. No worker holds this lock while reading a client.
    drop(LISTENER.lock().unwrap_or_else(|err| err.into_inner()).take());
}

fn timeout(code: i32) {
    FAILED.store(true, SeqCst);
    stop_listening();
    if let Some(app) = APP.get().and_then(|owner| owner.upgrade()) {
        app.exit(code);
    }
}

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
    if !host || !ua || FAILED.load(SeqCst) {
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
    clock: Arc<Deadline>,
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

fn setup(app: &tauri::AppHandle, probe: Arc<Probe>) -> Result<()> {
    require(probe.clock.enter(Phase::Setup))?;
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
    require(probe.clock.enter(Phase::WindowBuild))?;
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
    // A returned builder can represent a queued native creation, not a live WebView.
    require(probe.clock.enter(Phase::WindowCheck))?;
    require(!view.is_visible()? && !view.is_focused()?)?;
    let live = probe.clone();
    require(probe.clock.enter(Phase::ComDispatch))?;
    view.with_webview(move |wv| {
        if !live.clock.enter(Phase::ComVerify) || verify_webview(&live, wv).is_err() {
            FAILED.store(true, SeqCst);
        } else {
            live.clock.enter(Phase::AwaitReplay);
        }
    })?;
    let mut samples = 0;
    for _ in 0..225 {
        let browser = probe.browser_live();
        if FAILED.load(SeqCst)
            || desktop(probe.boundary.session).ok() != Some(probe.boundary.input)
            || browser.is_err()
            || !matches!(view.is_visible(), Ok(false))
            || !matches!(view.is_focused(), Ok(false))
        {
            return Err("invalid sample".into());
        }
        if matches!(browser, Ok(true)) {
            if READY.load(SeqCst) {
                require(probe.clock.enter(Phase::Sampling))?;
                // Leave the owned listener and browser live for an independent sample.
                if samples == 25 {
                    require(probe.clock.enter(Phase::Closing))?;
                    view.close()?;
                    require(probe.clock.enter(Phase::LoopExit))?;
                    return Ok(());
                }
                samples += 1;
            } else if REPLAYED.load(SeqCst) {
                require(probe.clock.enter(Phase::AwaitPrompt))?;
            }
        }
        thread::sleep(Duration::from_millis(200));
    }
    Err("sampling exhausted".into())
}

fn check(stage: &mut Stage, clock: &Arc<Deadline>) -> Result<()> {
    *stage = Stage::Build;
    require(cfg!(windows) && !cfg!(debug_assertions) && (49152..=65535).contains(&PORT))?;
    let boundary = Boundary::open(SLOT, BINARY, stage)?;
    let job = Job::start(stage)?;
    *stage = Stage::ImageRead;
    let digest = format!("{:x}", Sha256::digest(fs::read(boundary.root.join(BINARY))?));
    let state = boundary.root.join("state");
    *stage = Stage::Bind;
    require(clock.status(0) == 0)?;
    let listener = TcpListener::bind(("127.0.0.1", PORT))?;
    *stage = Stage::Address;
    require(listener.local_addr()?.ip().is_loopback() && listener.local_addr()?.port() == PORT)?;
    *stage = Stage::Nonblocking;
    listener.set_nonblocking(true)?;
    {
        let mut socket = LISTENER.lock().map_err(|_| "listener lock")?;
        require(socket.is_none() && clock.status(0) == 0)?;
        *socket = Some(listener);
    }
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
    require(clock.status(0) == 0)?;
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
        clock: clock.clone(),
        boundary,
        job,
        boot: uuid::Uuid::new_v4().to_string(),
        browser: OnceLock::new(),
    });
    let mut workers = Vec::new();
    for _ in 0..6 {
        let agent = format!("IM-QA/{}", probe.boot);
        workers.push(thread::spawn(move || {
            while !FAILED.load(SeqCst) {
                let accepted = {
                    let guard = LISTENER.lock().unwrap_or_else(|err| err.into_inner());
                    let Some(socket) = guard.as_ref() else { break };
                    socket.accept()
                };
                match accepted {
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
    require(clock.enter(Phase::Runtime))?;
    let run = probe.clone();
    let (closed, completion) = std::sync::mpsc::sync_channel(1);
    let app = tauri::Builder::default()
        .setup(move |app| {
            // Return control to the event loop before waiting for window creation.
            // Wry still dispatches native construction and COM on the owning thread.
            let owner = app.handle().clone();
            thread::Builder::new().spawn(move || {
                let watch = run.clock.clone();
                if setup(&owner, run).is_ok() {
                    let _ = closed.send(());
                } else {
                    FAILED.store(true, SeqCst);
                    if watch.status(0) == 0 {
                        owner.exit(2);
                    }
                }
            })?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                FAILED.store(true, SeqCst);
                window.app_handle().exit(5);
            }
        })
        .build(tauri::generate_context!())?;
    let owner = Arc::new(app.handle().clone());
    require(APP.set(Arc::downgrade(&owner)).is_ok() && clock.status(0) == 0)?;
    let code = app.run_return(|_, _| {});
    drop(owner);
    clock.enter(Phase::Workers);
    stop_listening();
    for worker in workers {
        require(worker.join().is_ok())?;
    }
    clock.enter(Phase::Browser);
    let (browser_pid, holder) = probe.browser.get().ok_or("missing browser")?;
    let browser = holder
        .lock()
        .map_err(|_| "browser lock")?
        .take()
        .ok_or("missing handle")?;
    probe.job.drained(browser)?;
    require(
        code == 0
            && !FAILED.load(SeqCst)
            && completion.recv_timeout(clock.remaining()).is_ok()
            && clock.enter(Phase::FinalChecks)
            && !FAILED.load(SeqCst)
            && desktop(probe.boundary.session)? == probe.boundary.input,
    )?;
    drop(TcpListener::bind(("127.0.0.1", PORT))?);
    probe.boundary.directory(&state)?;
    let job_active = probe.job.active()?;
    require(job_active == 1)?;
    let proof = serde_json::json!({
        "mode":"native-self-check-v2", "slot":SLOT, "source":SOURCE, "commit":COMMIT, "build":BUILD,
        "instance":probe.boot, "port":PORT, "owner":std::process::id(), "browser":browser_pid,
        "session":probe.boundary.session, "created":probe.boundary.created, "sha256":digest,
        "browserExited":true, "browserExitCode":0, "jobActive":job_active,
        "portRebound":true, "privateProfile":true, "result":"hidden-session-prompt"
    });
    require(clock.enter(Phase::Receipt))?;
    let mut output = tempfile::NamedTempFile::new_in(&state)?;
    output.write_all(proof.to_string().as_bytes())?;
    output.as_file().sync_all()?;
    require(!FAILED.load(SeqCst))?;
    let path = state.join("proof.json");
    require(clock.publish(|| output.persist_noclobber(path).map(drop))?)
}

fn main() {
    // Both timers precede bind and UI initialization. Leave slack for external
    // observation at 75 s. A failed timer setup must never open the listener.
    let Ok(clock) = Deadline::arm(Duration::from_secs(60), Duration::from_secs(70), timeout) else {
        std::process::exit(56);
    };
    let mut stage = Stage::Other;
    let code = if check(&mut stage, &clock).is_err() {
        stage as i32
    } else {
        0
    };
    let result = clock.status(code);
    if result != 0 {
        std::process::exit(result);
    }
}

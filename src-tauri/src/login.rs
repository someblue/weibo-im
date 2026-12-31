//! In-app Weibo authentication (ADR-0005).
//!
//! Weibo's own pages do the authenticating; we never reimplement its protocol. Each login owns a
//! persistent WebKit data store, and that cookie jar is the single source of truth for the
//! session: it holds the per-domain cookies, their expiry, and the rotating long-lived `ALC`
//! credential on login.sina.com.cn. Only verified sessions cross the private channel to the
//! desktop registry. Each renewal is pinned to a specific UID and login revision.
//!
//! Login and renewal are one operation: load weibo.com in that store. When `ALC` is still valid,
//! Weibo's single sign-on silently issues fresh cookies; otherwise Weibo sends the window to its
//! sign-in page, and only an interactive attempt goes on to show it to the user.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
#[cfg(windows)]
use std::{fs, path::PathBuf};

use crate::login_flow::{self, LoginHost, Phase};
use crate::login_validation::UpstreamValidator;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

/// Hosts whose cookies belong to a Weibo session. A logged-in session spans both: `SUB` / `SUBP`
/// exist under `weibo.com` *and* `sina.com.cn`, and the API host we call needs them.
const SESSION_DOMAINS: [&str; 2] = ["weibo.com", "sina.com.cn"];

/// Hosts the login window may navigate to. Anything else is refused so the window cannot be
/// steered somewhere unrelated while it holds a real login form.
const NAVIGABLE_DOMAINS: [&str; 4] = ["weibo.com", "sina.com.cn", "sina.cn", "weibo.cn"];

const LOGIN_URL: &str = "https://passport.weibo.com/sso/signin";
/// Loading the home page is what makes Weibo renew an expired session from `ALC`.
const HOME_URL: &str = "https://weibo.com/";

const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);
const SILENT_TIMEOUT: Duration = Duration::from_secs(45);
/// The API session lasts about seven days and `ALC` thirty, sliding with every renewal. Renewing
/// twice a day keeps a wide margin under both without touching Weibo more than a browser would.
const RENEW_AFTER: Duration = Duration::from_secs(12 * 60 * 60);
const RENEW_RETRY: Duration = Duration::from_secs(2 * 60 * 60);
const RENEW_CHECK: Duration = Duration::from_secs(30 * 60);
const RENEW_FIRST_CHECK: Duration = Duration::from_secs(15);

type StoreId = [u8; 16];

/// Never returned to JavaScript.
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
struct StoredSession {
    cookie: String,
    uid: String,
    /// Hex identifier of the WebKit data store that holds this session's cookie jar.
    store: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    Interactive,
    Silent,
}

pub struct Channel {
    pub key: String,
    pub url: tauri::Url,
    pub owner_alive: fn(&AppHandle, &Channel) -> bool,
}
async fn request(app: &AppHandle, body: Value) -> Result<Value, String> {
    let channel = app.try_state::<Channel>().ok_or("state_failed")?;
    if !(channel.owner_alive)(app, &channel) {
        return Err("state_failed".into());
    }
    // Recheck AFTER connecting, before the socket can carry credentials.
    // A replacement listener cannot inherit a TCP connection to a dead child.
    let owner = app.clone();
    let check_owner = tower::ServiceBuilder::new().and_then(move |socket| {
        let channel = owner.state::<Channel>();
        let valid = (channel.owner_alive)(&owner, &channel);
        std::future::ready(if valid {
            Ok(socket)
        } else {
            Err("owner unavailable".into())
        })
    });
    let client = reqwest::Client::builder()
        .connector_layer(check_owner)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "state_failed")?;
    let reply = client
        .post(channel.url.clone())
        .header("x-im-shell", &channel.key)
        .json(&body)
        .send()
        .await
        .map_err(|_| "save_failed")?;
    if !(channel.owner_alive)(app, &channel) {
        return Err("state_failed".into());
    }
    let ok = reply.status().is_success();
    let response = reply.json::<Value>().await.map_err(|_| "save_failed")?;
    if !ok {
        return Err(match response["error"]["code"].as_str() {
            Some("ACCOUNT_MISMATCH") => "account_mismatch",
            Some("ACCOUNT_EXISTS") => "account_exists",
            Some("ACCOUNT_CHANGED") => "cancelled",
            _ => "save_failed",
        }
        .into());
    }
    Ok(response)
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Target {
    uid: String,
    revision: String,
}
#[derive(Deserialize)]
struct Entry {
    #[serde(flatten)]
    target: Target,
    current: u8,
    store: Option<String>,
    saved: f64,
    login: String,
}
async fn entries(app: &AppHandle) -> Result<Vec<Entry>, String> {
    serde_json::from_value(request(app, json!({"action":"list"})).await?)
        .map_err(|_| "state_failed".into())
}
fn label(id: u64, mode: Mode) -> String {
    match mode {
        Mode::Interactive => format!("weibo-login-{id}"),
        Mode::Silent => format!("weibo-renew-{id}"),
    }
}

static ACTIVE: Mutex<Vec<(String, u64)>> = Mutex::new(Vec::new());
struct Attempt(u64);
impl Attempt {
    fn begin(uid: &str) -> Result<Self, String> {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let mut active = ACTIVE.lock().map_err(|_| "state_failed")?;
        if active.iter().any(|(key, _)| key == uid) {
            return Err("already_running".into());
        }
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        active.push((uid.into(), id));
        Ok(Self(id))
    }
}
impl Drop for Attempt {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE.lock() {
            active.retain(|(_, id)| *id != self.0);
        }
    }
}
fn diagnostic(app: &AppHandle, mode: Option<Mode>, code: &str) {
    use crate::desktop_log::{record, Event, LoginPhase::*};
    let phase = match code {
        "waiting" | "checking" | "started" => return,
        "verified_and_saved" if mode == Some(Mode::Silent) => return,
        "verified_and_saved" => VerifiedAndSaved,
        "logged_out" => LoggedOut,
        "logout_failed" => LogoutFailed,
        "rejected" => Rejected,
        "unavailable" => Unavailable,
        "timeout" => Timeout,
        "cancelled" => Cancelled,
        "close_failed" => CloseFailed,
        "login_required" => LoginRequired,
        "save_failed" => SaveFailed,
        _ => Failed,
    };
    record(
        app,
        Event::WeiboLogin {
            interactive: mode == Some(Mode::Interactive),
            phase,
        },
    );
}

/// What the UI learns about a completed login. Deliberately carries no cookie material.
#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct LoginSummary {
    pub cookie_count: usize,
    pub has_session: bool,
}

/// Normalises a cookie domain for comparison: WKWebView hands back `weibo.com` while
/// Chromium-style stores keep the leading dot (`.weibo.com`), and both reach this code.
fn normalize_domain(domain: &str) -> &str {
    domain.trim_start_matches('.')
}

fn matches_session_domain(domain: &str) -> bool {
    let host = normalize_domain(domain);
    SESSION_DOMAINS
        .iter()
        .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")))
}

pub fn is_navigable_host(host: &str) -> bool {
    NAVIGABLE_DOMAINS
        .iter()
        .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")))
}

/// Where Weibo sends a browser whose cookies cannot be turned into a session: its sign-in page,
/// or the visitor system that anonymous home-page loads end on.
fn is_sign_in_page(url: &tauri::Url) -> bool {
    url.host_str() == Some("passport.weibo.com")
        && (url.path().starts_with("/sso/signin") || url.path().starts_with("/visitor"))
}

/// Builds the `Cookie:` header from everything the WebView holds.
///
/// It takes the *whole* cookie store on purpose. `WebviewWindow::cookies_for_url` compares domains
/// by exact string equality with no parent/subdomain logic, so asking it for `api.weibo.com` — the
/// host this app actually calls — returns nothing at all, and login would silently produce an
/// empty credential (ADR-0005 §III). Filtering here is the fix.
///
/// SSO can update domains at different times. Prefer the API host, then weibo.com, then Sina.
/// Sort names so a native-store enumeration change does not look like a new login candidate.
pub fn build_cookie_header<'a, I>(cookies: I) -> String
where
    I: IntoIterator<Item = (&'a str, &'a str, &'a str)>,
{
    let mut taken = std::collections::BTreeMap::new();
    for (name, value, domain) in cookies {
        if name.is_empty() || value.is_empty() || !matches_session_domain(domain) {
            continue;
        }
        let priority = match normalize_domain(domain) {
            "api.weibo.com" => 0,
            "weibo.com" => 1,
            "sina.com.cn" => 2,
            _ => 3,
        };
        let entry = taken.entry(name).or_insert((priority, value));
        if priority < entry.0 {
            *entry = (priority, value);
        }
    }
    taken
        .into_iter()
        .map(|(name, (_, value))| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ")
}

fn format_store(store: &StoreId) -> String {
    store.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn parse_store(text: &str) -> Option<StoreId> {
    if text.len() != 32 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let mut store = [0u8; 16];
    for (index, byte) in store.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(store)
}

/// A random RFC 4122 version-4 identifier; the store name must not be guessable or reused.
fn new_store() -> Result<StoreId, String> {
    Ok(*uuid::Uuid::new_v4().as_bytes())
}

struct WindowHost {
    verified: Mutex<Option<StoredSession>>,
    app: AppHandle,
    window: tauri::WebviewWindow,
    id: u64,
    mode: Mode,
    store: StoreId,
    sign_in_reached: Arc<AtomicBool>,
}
impl LoginHost for WindowHost {
    fn is_open(&self) -> bool {
        self.app
            .get_webview_window(&label(self.id, self.mode))
            .is_some()
    }
    fn needs_user(&self) -> bool {
        // An interactive window starts on the sign-in page; there the user is the next step.
        self.mode == Mode::Silent && self.sign_in_reached.load(Ordering::Relaxed)
    }
    fn candidate(&self) -> Result<String, String> {
        let cookies = self
            .window
            .cookies()
            .map_err(|_| "cookie_read_failed".to_string())?;
        Ok(build_cookie_header(cookies.iter().map(|cookie| {
            (
                cookie.name(),
                cookie.value(),
                cookie.domain().unwrap_or_default(),
            )
        })))
    }
    fn commit(&self, header: &str, uid: &str) -> Result<(), String> {
        if self
            .app
            .get_webview_window(&label(self.id, self.mode))
            .is_none()
        {
            return Err("cancelled".into());
        }
        let session = StoredSession {
            cookie: header.into(),
            uid: uid.into(),
            store: format_store(&self.store),
        };
        *self.verified.lock().map_err(|_| "state_failed")? = Some(session);
        Ok(())
    }
    fn phase(&self, phase: Phase) {
        let (code, title) = match phase {
            Phase::Waiting => ("waiting", "微博登录 · 请完成登录"),
            Phase::Checking => ("checking", "微博登录 · 正在验证登录状态"),
            Phase::Rejected => ("rejected", "微博登录 · 凭证未通过验证，请继续登录"),
            Phase::Offline => ("unavailable", "微博登录 · 暂时无法验证，稍后自动重试"),
        };
        diagnostic(&self.app, Some(self.mode), code);
        let _ = self.window.set_title(title);
    }
}

/// Shared with the native regression probe. No capability grants apply to these windows, so the
/// remote Weibo pages they show can reach no Tauri command.
pub(crate) fn build_login_window(
    app: &AppHandle,
    label: String,
    url: WebviewUrl,
    store: StoreId,
    sign_in_reached: Arc<AtomicBool>,
) -> Result<tauri::WebviewWindow, String> {
    let builder = WebviewWindowBuilder::new(app, label, url);
    #[cfg(target_os = "macos")]
    let builder = builder.data_store_identifier(store);
    #[cfg(windows)]
    let builder = builder.data_directory(profile_root(app)?.join(format_store(&store)));
    builder
        .visible(false)
        .title("微博登录")
        .inner_size(980.0, 720.0)
        .min_inner_size(720.0, 560.0)
        .on_navigation(move |target| {
            if is_sign_in_page(target) {
                sign_in_reached.store(true, Ordering::Relaxed);
            }
            target.host_str().is_some_and(is_navigable_host)
        })
        .build()
        .map_err(|_| "window_failed".to_string())
}

/// Runs one window over one data store until the flow settles, then closes the window.
async fn attempt_in(
    app: &AppHandle,
    id: u64,
    mode: Mode,
    store: StoreId,
    validator: &UpstreamValidator,
    timeout: Duration,
) -> Result<(usize, StoredSession), String> {
    let url = match mode {
        Mode::Interactive => LOGIN_URL,
        Mode::Silent => HOME_URL,
    };
    let sign_in_reached = Arc::new(AtomicBool::new(false));
    let window = build_login_window(
        app,
        label(id, mode),
        WebviewUrl::External(url.parse().unwrap()),
        store,
        sign_in_reached.clone(),
    )?;
    if mode == Mode::Interactive {
        if window.show().is_err() {
            let _ = window.close();
            return Err("window_failed".into());
        }
        let _ = window.set_focus();
    }
    let host = WindowHost {
        verified: Mutex::new(None),
        app: app.clone(),
        window,
        id,
        mode,
        store,
        sign_in_reached,
    };
    let result = login_flow::run(&host, validator, timeout).await;
    if host.window.close().is_err() {
        diagnostic(app, Some(mode), "close_failed");
    }
    let count = result?;
    let verified = host
        .verified
        .into_inner()
        .map_err(|_| "state_failed")?
        .ok_or("save_failed")?;
    Ok((count, verified))
}

async fn authenticate(
    app: &AppHandle,
    mode: Mode,
    target: Option<Target>,
    saved: Option<StoreId>,
    operation: Option<String>,
) -> Result<LoginSummary, String> {
    let attempt = Attempt::begin(target.as_ref().map_or("add", |t| &t.uid))?;
    let validator = UpstreamValidator::new()?;
    let (store, timeout, action) = match mode {
        Mode::Silent => (saved.ok_or("login_required")?, SILENT_TIMEOUT, "renew"),
        Mode::Interactive => (
            new_store()?,
            LOGIN_TIMEOUT,
            if target.is_some() { "login" } else { "add" },
        ),
    };
    let verified = attempt_in(app, attempt.0, mode, store, &validator, timeout).await;
    let (count, credential) = match verified {
        Ok(value) => value,
        Err(code) => {
            if mode == Mode::Interactive {
                remove_store(app, store).await;
            }
            diagnostic(app, Some(mode), &code);
            return Err(code);
        }
    };
    let result = request(
        app,
        json!({"action":action,"target":target,"id":operation,"credential":credential}),
    )
    .await;
    let reply = match result {
        Ok(value) => value,
        Err(code) => {
            // On a lost reply the write may already have succeeded. Never delete a live store.
            if mode == Mode::Interactive
                && entries(app).await.is_ok_and(|rows| {
                    rows.iter()
                        .all(|r| r.store.as_deref() != Some(&credential.store))
                })
            {
                remove_store(app, store).await;
            }
            diagnostic(app, Some(mode), &code);
            return Err(code);
        }
    };
    if let Some(previous) = reply["discard"].as_str().and_then(parse_store) {
        remove_store(app, previous).await;
    }
    diagnostic(app, Some(mode), "verified_and_saved");
    Ok(LoginSummary {
        cookie_count: count,
        has_session: true,
    })
}

/// Best-effort cleanup; a store that outlives this is pruned on the next start. A store is never
/// reused once its session is gone, so isolation does not depend on this succeeding.
#[cfg(windows)]
fn profile_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| "store_failed".to_string())?
        .join("login-profiles"))
}

pub(crate) async fn remove_store(app: &AppHandle, store: StoreId) -> bool {
    // WebKit refuses to delete a store while a closing window still holds it.
    for _ in 0..10 {
        #[cfg(target_os = "macos")]
        let removed = app.remove_data_store(store).await.is_ok();
        #[cfg(windows)]
        let removed = match profile_root(app) {
            Ok(root) => match fs::remove_dir_all(root.join(format_store(&store))) {
                Ok(()) => true,
                Err(error) => error.kind() == std::io::ErrorKind::NotFound,
            },
            Err(_) => return false,
        };
        #[cfg(not(any(windows, target_os = "macos")))]
        let removed = true;
        if removed {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    false
}

/// Whether the background loop should renew now: the session has not been rewritten for
/// `RENEW_AFTER`, and a failed attempt is not retried more often than `RENEW_RETRY`. Wall-clock
/// time, because a monotonic timer stops while the Mac sleeps.
fn renewal_due(saved_at: SystemTime, last_attempt: Option<SystemTime>, now: SystemTime) -> bool {
    let elapsed = |since: SystemTime| now.duration_since(since).unwrap_or_default();
    elapsed(saved_at) >= RENEW_AFTER
        && last_attempt.map_or(true, |attempted| elapsed(attempted) >= RENEW_RETRY)
}

/// Keeps the session alive while the app runs, so neither the UI nor the CLI ever meets an
/// expired session that Weibo would have renewed for a browser.
pub fn start_renewal(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(RENEW_FIRST_CHECK).await;
        let mut attempts = HashMap::new();
        loop {
            if let Ok(rows) = entries(&app).await {
                let now = SystemTime::now();
                for row in rows {
                    if row.login == "blocked" {
                        continue;
                    }
                    let Some(store) = row.store.as_deref().and_then(parse_store) else {
                        continue;
                    };
                    let saved_at = SystemTime::UNIX_EPOCH + Duration::from_millis(row.saved as u64);
                    if !renewal_due(saved_at, attempts.get(&store).copied(), now) {
                        continue;
                    }
                    attempts.insert(store, now);
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ =
                            authenticate(&app, Mode::Silent, Some(row.target), Some(store), None)
                                .await;
                    });
                }
            }
            tokio::time::sleep(RENEW_CHECK).await;
        }
    });
}
#[tauri::command]
pub async fn start_weibo_login(
    app: AppHandle,
    target: Option<Target>,
    operation: Option<String>,
) -> Result<LoginSummary, String> {
    authenticate(&app, Mode::Interactive, target, None, operation).await
}
#[tauri::command]
pub async fn renew_weibo_session(app: AppHandle) -> Result<LoginSummary, String> {
    let row = entries(&app)
        .await?
        .into_iter()
        .find(|row| row.current == 1)
        .ok_or("login_required")?;
    authenticate(
        &app,
        Mode::Silent,
        Some(row.target),
        row.store.as_deref().and_then(parse_store),
        None,
    )
    .await
}
pub async fn weibo_logout(
    app: AppHandle,
    target: Option<Target>,
    operation: Option<String>,
    on_removed: impl FnOnce(&str, bool),
) -> Result<(), String> {
    let target = match target {
        Some(value) => value,
        None => {
            entries(&app)
                .await?
                .into_iter()
                .find(|row| row.current == 1)
                .ok_or("login_required")?
                .target
        }
    };
    let result = request(
        &app,
        json!({"action":"logout","target":target,"id":operation}),
    )
    .await?;
    let removed = result["result"]["uid"].as_str().ok_or("state_failed")?;
    on_removed(removed, result["wasCurrent"].as_bool().unwrap_or(false));
    if let Some(store) = result["discard"].as_str().and_then(parse_store) {
        remove_store(&app, store).await;
    }
    diagnostic(&app, None, "logged_out");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn different_accounts_can_renew_concurrently_and_same_account_coalesces() {
        let a = Attempt::begin("101").unwrap();
        let b = Attempt::begin("202").unwrap();
        assert_ne!(a.0, b.0);
        assert!(Attempt::begin("101").is_err());
        drop(a);
        assert!(Attempt::begin("101").is_ok());
        assert!(Attempt::begin("202").is_err());
    }

    #[test]
    fn keeps_session_cookies_from_both_weibo_and_sina() {
        // A real logged-in store holds SUB/SUBP under both sites; dropping either half is how a
        // login ends up looking successful while every upstream call returns 401.
        let header = build_cookie_header(vec![
            ("SUB", "aaa", ".weibo.com"),
            ("SUBP", "bbb", "sina.com.cn"),
            ("SINAGLOBAL", "ccc", ".sina.com.cn"),
        ]);
        assert_eq!(header, "SINAGLOBAL=ccc; SUB=aaa; SUBP=bbb");
    }

    #[test]
    fn conflicting_domain_credentials_have_stable_api_host_precedence() {
        let cookies = vec![
            ("SUB", "sina", ".sina.com.cn"),
            ("SUB", "weibo", ".weibo.com"),
            ("SUB", "api", "api.weibo.com"),
        ];
        assert_eq!(build_cookie_header(cookies.clone()), "SUB=api");
        assert_eq!(build_cookie_header(cookies.into_iter().rev()), "SUB=api");
    }

    #[test]
    fn treats_dotted_and_bare_domains_the_same() {
        // WKWebView normalises the leading dot away, Chromium-style stores keep it.
        assert!(matches_session_domain(".weibo.com"));
        assert!(matches_session_domain("weibo.com"));
        assert!(matches_session_domain("api.weibo.com"));
        assert!(matches_session_domain(".passport.weibo.com"));
        assert!(matches_session_domain("login.sina.com.cn"));
    }

    #[test]
    fn rejects_unrelated_and_lookalike_domains() {
        assert!(!matches_session_domain("example.com"));
        assert!(!matches_session_domain("notweibo.com"));
        assert!(!matches_session_domain("weibo.com.evil.test"));
    }

    #[test]
    fn drops_empty_names_and_values_and_deduplicates() {
        let header = build_cookie_header(vec![
            ("SUB", "first", ".weibo.com"),
            ("SUB", "second", ".sina.com.cn"),
            ("EMPTY", "", ".weibo.com"),
            ("", "novalue", ".weibo.com"),
        ]);
        assert_eq!(header, "SUB=first");
    }

    #[test]
    fn a_store_without_sub_is_not_a_candidate() {
        // Cookie presence is only a precondition for upstream validation.
        let header = build_cookie_header(vec![
            ("SINAGLOBAL", "x", ".weibo.com"),
            ("XSRF-TOKEN", "y", "weibo.com"),
        ]);
        assert!(!header.is_empty());
        assert!(!login_flow::has_candidate(&header));
    }

    #[test]
    fn a_store_with_a_non_empty_sub_is_only_a_candidate() {
        assert!(login_flow::has_candidate("SINAGLOBAL=x; SUB=abc; SUBP=def"));
        assert!(!login_flow::has_candidate("SUB=; SUBP=def"));
        assert!(!login_flow::has_candidate("SUBP=def"));
        // A name merely ending in SUB must not be mistaken for it.
        assert!(!login_flow::has_candidate("XSUB=abc"));
    }

    #[test]
    fn login_window_navigation_is_limited_to_weibo() {
        assert!(is_navigable_host("passport.weibo.com"));
        assert!(is_navigable_host("login.sina.com.cn"));
        assert!(is_navigable_host("weibo.cn"));
        assert!(!is_navigable_host("evil.test"));
        assert!(!is_navigable_host("weibo.com.evil.test"));
    }

    #[test]
    fn store_identifiers_round_trip_and_are_fresh_version_4_uuids() {
        let store = new_store().unwrap();
        assert_eq!(parse_store(&format_store(&store)), Some(store));
        assert_eq!(store[6] >> 4, 4);
        assert_eq!(store[8] >> 6, 0b10);
        assert_ne!(new_store().unwrap(), store);
        assert_eq!(parse_store("ab"), None);
        assert_eq!(parse_store(&"g".repeat(32)), None);
    }

    #[test]
    fn renewal_runs_twice_a_day_and_backs_off_after_a_failed_attempt() {
        let saved = std::time::UNIX_EPOCH + Duration::from_secs(1_000_000);
        let hours = |count: u64| Duration::from_secs(count * 60 * 60);
        assert!(!renewal_due(saved, None, saved + hours(11)));
        assert!(renewal_due(saved, None, saved + hours(12)));
        let attempted = saved + hours(12);
        assert!(!renewal_due(saved, Some(attempted), attempted + hours(1)));
        assert!(renewal_due(saved, Some(attempted), attempted + hours(2)));
        // A clock that moved backwards never triggers a renewal storm.
        assert!(!renewal_due(saved, None, saved - hours(1)));
    }

    #[test]
    fn only_weibo_sign_in_and_visitor_pages_mean_a_person_is_needed() {
        let page = |url: &str| is_sign_in_page(&url.parse().unwrap());
        assert!(page("https://passport.weibo.com/sso/signin?entry=miniblog"));
        assert!(page(
            "https://passport.weibo.com/visitor/visitor?entry=miniblog"
        ));
        // Single sign-on passes through these while it renews a session.
        assert!(!page("https://login.sina.com.cn/sso/login.php?gateway=1"));
        assert!(!page(
            "https://passport.weibo.com/sso/crossdomain?action=login"
        ));
        assert!(!page("https://weibo.com/"));
        assert!(!page("https://evil.test/sso/signin"));
    }
}

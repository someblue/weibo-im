//! In-app Weibo login (ADR-0005).
//!
//! The user signs in on Weibo's own page inside a dedicated WebView; we only read the resulting
//! cookies. No login endpoint is reimplemented, so a change to how Weibo authenticates people is
//! not a change we have to follow.
//!
//! The captured header is written to the very file `runtime.rs` already points the Node server at
//! (`WEIBO_SESSION_FILE`), and that server re-reads it per request — so writing the file *is* the
//! integration. There is no second state channel and no restart.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::login_flow::{self, LoginHost, Phase};
use crate::login_validation::UpstreamValidator;

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

/// Hosts whose cookies belong to a Weibo session. A logged-in session spans both: `SUB` / `SUBP`
/// exist under `weibo.com` *and* `sina.com.cn`, and the API host we call needs them.
const SESSION_DOMAINS: [&str; 2] = ["weibo.com", "sina.com.cn"];

/// Hosts the login window may navigate to. Anything else is refused so the window cannot be
/// steered somewhere unrelated while it holds a real login form.
const NAVIGABLE_DOMAINS: [&str; 4] = ["weibo.com", "sina.com.cn", "sina.cn", "weibo.cn"];

const LOGIN_URL: &str = "https://passport.weibo.com/sso/signin";
#[derive(Default)]
struct LoginState {
    generation: u64,
    active: Option<u64>,
}
impl LoginState {
    fn begin(&mut self) -> Result<u64, String> {
        if self.active.is_some() {
            return Err("already_running".into());
        }
        self.generation += 1;
        self.active = Some(self.generation);
        Ok(self.generation)
    }
    fn finish(&mut self, id: u64) {
        if self.active == Some(id) {
            self.active = None;
        }
    }
    fn cancel(&mut self) -> Option<u64> {
        self.active.take()
    }
    fn commit(&self, id: u64, path: &Path, header: &str) -> Result<(), String> {
        if self.active != Some(id) {
            return Err("cancelled".into());
        }
        write_session(path, header).map_err(|_| "save_failed".into())
    }
    fn logout(&mut self, path: &Path) -> (Option<u64>, Result<(), String>) {
        let active = self.cancel();
        let result = match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("logout_failed".to_string()),
        };
        (active, result)
    }
}
// The lock serializes commit and logout. Never hold it across .await or window dispatch.
static LOGIN_STATE: Mutex<LoginState> = Mutex::new(LoginState {
    generation: 0,
    active: None,
});

fn label(id: u64) -> String {
    format!("weibo-login-{id}")
}

struct Attempt(u64);
impl Drop for Attempt {
    fn drop(&mut self) {
        if let Ok(mut state) = LOGIN_STATE.lock() {
            state.finish(self.0);
        }
    }
}

fn diagnostic(app: &AppHandle, attempt: u64, event: &str) {
    // All call sites use fixed codes. No URLs, cookies, response bodies or account IDs.
    if let Ok(directory) = app.path().app_data_dir() {
        if fs::create_dir_all(&directory).is_ok() {
            if let Ok(mut file) = fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(directory.join("desktop.log"))
            {
                let timestamp = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis();
                let _ = writeln!(
                    file,
                    "{}",
                    serde_json::json!({"event":"weibo_login", "at_ms":timestamp, "attempt":attempt, "phase":event})
                );
            }
        }
    }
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

fn session_file(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("could not resolve the application data directory: {error}"))?;
    Ok(directory.join("weibo-session.json"))
}

/// Writes the credential atomically, so an interrupted write cannot leave a half-written cookie
/// that the server would then send upstream. Permissions are tightened before the rename, never
/// after, so the file is never briefly world-readable.
fn write_session(path: &Path, header: &str) -> Result<(), String> {
    let directory = path
        .parent()
        .ok_or_else(|| "session path has no parent directory".to_string())?;
    fs::create_dir_all(directory)
        .map_err(|error| format!("could not create {directory:?}: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(directory, fs::Permissions::from_mode(0o700))
            .map_err(|_| "could not restrict session directory".to_string())?;
    }

    let body = serde_json::json!({ "cookie": header }).to_string();
    let temporary = directory.join("weibo-session.json.tmp");
    {
        let mut file = fs::File::create(&temporary)
            .map_err(|error| format!("could not open the temporary session file: {error}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))
                .map_err(|error| format!("could not restrict the session file: {error}"))?;
        }
        file.write_all(body.as_bytes())
            .map_err(|error| format!("could not write the session file: {error}"))?;
        file.sync_all()
            .map_err(|error| format!("could not flush the session file: {error}"))?;
    }
    fs::rename(&temporary, path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("could not install the session file: {error}")
    })
}

struct WindowHost {
    app: AppHandle,
    window: tauri::WebviewWindow,
    id: u64,
}
impl LoginHost for WindowHost {
    fn is_open(&self) -> bool {
        let current = LOGIN_STATE
            .lock()
            .map(|state| state.active == Some(self.id))
            .unwrap_or(false);
        current && self.app.get_webview_window(&label(self.id)).is_some()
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
    fn commit(&self, header: &str) -> Result<(), String> {
        if self.app.get_webview_window(&label(self.id)).is_none() {
            return Err("cancelled".into());
        }
        let state = LOGIN_STATE.lock().map_err(|_| "state_failed".to_string())?;
        state.commit(
            self.id,
            &session_file(&self.app).map_err(|_| "save_failed".to_string())?,
            header,
        )
    }
    fn phase(&self, phase: Phase) {
        let (code, title) = match phase {
            Phase::Waiting => ("waiting", "微博登录 · 请完成登录"),
            Phase::Checking => ("checking", "微博登录 · 正在验证登录状态"),
            Phase::Rejected => ("rejected", "微博登录 · 凭证未通过验证，请继续登录"),
            Phase::Offline => ("unavailable", "微博登录 · 暂时无法验证，稍后自动重试"),
        };
        diagnostic(&self.app, self.id, code);
        let _ = self.window.set_title(title);
    }
}

/// Shared with the native regression probe; production always passes LOGIN_URL.
pub(crate) fn build_login_window(
    app: &AppHandle,
    id: u64,
    url: WebviewUrl,
) -> Result<tauri::WebviewWindow, String> {
    WebviewWindowBuilder::new(app, label(id), url)
        .incognito(true)
        .visible(false)
        .title("微博登录")
        .inner_size(980.0, 720.0)
        .min_inner_size(720.0, 560.0)
        // No capability grants apply to these unique login windows.
        .on_navigation(|target| target.host_str().is_some_and(is_navigable_host))
        .build()
        .map_err(|_| "window_failed".to_string())
}

/// Every attempt gets a fresh, non-persistent cookie store before its first navigation.
/// An old caller's `fresh` argument is harmless: fresh authentication is now unconditional.
#[tauri::command]
pub async fn start_weibo_login(app: AppHandle) -> Result<LoginSummary, String> {
    let attempt = Attempt(
        LOGIN_STATE
            .lock()
            .map_err(|_| "state_failed".to_string())?
            .begin()?,
    );
    diagnostic(&app, attempt.0, "started");
    let validator = UpstreamValidator::new().map_err(|code| {
        diagnostic(&app, attempt.0, "validation_setup_failed");
        code
    })?;
    let window = build_login_window(
        &app,
        attempt.0,
        WebviewUrl::External(LOGIN_URL.parse().unwrap()),
    )
    .map_err(|code| {
        diagnostic(&app, attempt.0, "window_failed");
        code
    })?;
    if window.show().is_err() {
        let _ = window.close();
        diagnostic(&app, attempt.0, "window_failed");
        return Err("window_failed".into());
    }
    let _ = window.set_focus();
    let id = attempt.0;
    window.on_window_event(move |event| {
        if matches!(
            event,
            tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
        ) {
            if let Ok(mut state) = LOGIN_STATE.lock() {
                state.finish(id);
            }
        }
    });
    let host = WindowHost {
        app: app.clone(),
        window,
        id: attempt.0,
    };
    let result = login_flow::run(&host, &validator).await;
    diagnostic(
        &app,
        attempt.0,
        match &result {
            Ok(_) => "verified_and_saved",
            Err(code) => code.as_str(),
        },
    );
    if host.window.close().is_err() {
        diagnostic(&app, attempt.0, "close_failed");
    }
    result.map(|cookie_count| LoginSummary {
        cookie_count,
        has_session: true,
    })
}

/// Logout invalidates any in-flight validator before removing the saved session.
/// Old persistent WebView cookies are never reused by the new isolated login windows.
#[tauri::command]
pub async fn weibo_logout(app: AppHandle) -> Result<(), String> {
    let path = session_file(&app)?;
    let (active, result) = {
        let mut state = LOGIN_STATE.lock().map_err(|_| "state_failed".to_string())?;
        state.logout(&path)
    };
    if let Some(id) = active {
        if let Some(window) = app.get_webview_window(&label(id)) {
            if window.close().is_err() {
                diagnostic(&app, id, "close_failed");
            }
        }
    }
    diagnostic(
        &app,
        active.unwrap_or(0),
        if result.is_ok() {
            "logged_out"
        } else {
            "logout_failed"
        },
    );
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concurrent_login_is_rejected_and_old_completion_cannot_finish_new_attempt() {
        let mut state = LoginState::default();
        let first = state.begin().unwrap();
        assert_eq!(state.begin(), Err("already_running".into()));
        assert_eq!(state.cancel(), Some(first));
        let second = state.begin().unwrap();
        assert_ne!(first, second);
        state.finish(first);
        assert_eq!(state.active, Some(second));
        state.finish(second);
        assert_eq!(state.active, None);
    }

    #[test]
    fn logout_prevents_late_commit_and_new_attempt_remains_independent() {
        let directory =
            std::env::temp_dir().join(format!("weibo-logout-test-{}", std::process::id()));
        let path = directory.join("weibo-session.json");
        let mut state = LoginState::default();
        let first = state.begin().unwrap();
        state.commit(first, &path, "SUB=verified-old").unwrap();
        assert!(path.exists());
        assert_eq!(state.logout(&path), (Some(first), Ok(())));
        assert!(!path.exists());
        assert_eq!(
            state.commit(first, &path, "SUB=late"),
            Err("cancelled".into())
        );
        let second = state.begin().unwrap();
        state.finish(first);
        assert_eq!(
            state.commit(first, &path, "SUB=late"),
            Err("cancelled".into())
        );
        state.commit(second, &path, "SUB=verified-new").unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains("verified-new"));
        assert_eq!(state.logout(&path).1, Ok(()));
        assert_eq!(state.logout(&path).1, Ok(()));
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn logout_failure_still_cancels_the_pending_login_and_is_reported() {
        let directory =
            std::env::temp_dir().join(format!("weibo-logout-failure-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let mut state = LoginState::default();
        let id = state.begin().unwrap();
        assert_eq!(
            state.logout(&directory),
            (Some(id), Err("logout_failed".into()))
        );
        assert!(state.active.is_none());
        let _ = fs::remove_dir_all(directory);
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
    fn failed_replacement_preserves_the_previous_session_and_reports_failure() {
        let directory =
            std::env::temp_dir().join(format!("weibo-save-failure-{}", std::process::id()));
        let path = directory.join("weibo-session.json");
        let mut state = LoginState::default();
        let id = state.begin().unwrap();
        state.commit(id, &path, "SUB=previous").unwrap();
        fs::create_dir(directory.join("weibo-session.json.tmp")).unwrap();
        assert_eq!(
            state.commit(id, &path, "SUB=replacement"),
            Err("save_failed".into())
        );
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "{\"cookie\":\"SUB=previous\"}"
        );
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn session_file_is_written_atomically_with_tight_permissions() {
        let directory =
            std::env::temp_dir().join(format!("weibo-login-test-{}", std::process::id()));
        let path = directory.join("weibo-session.json");
        write_session(&path, "SUB=abc").expect("write should succeed");

        let body = fs::read_to_string(&path).expect("file should exist");
        assert_eq!(body, "{\"cookie\":\"SUB=abc\"}");
        assert!(!directory.join("weibo-session.json.tmp").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let _ = fs::remove_dir_all(&directory);
    }
}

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
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

/// Hosts whose cookies belong to a Weibo session. A logged-in session spans both: `SUB` / `SUBP`
/// exist under `weibo.com` *and* `sina.com.cn`, and the API host we call needs them.
const SESSION_DOMAINS: [&str; 2] = ["weibo.com", "sina.com.cn"];

/// Hosts the login window may navigate to. Anything else is refused so the window cannot be
/// steered somewhere unrelated while it holds a real login form.
const NAVIGABLE_DOMAINS: [&str; 4] = ["weibo.com", "sina.com.cn", "sina.cn", "weibo.cn"];

const LOGIN_URL: &str = "https://passport.weibo.com/sso/signin";
const LOGIN_WINDOW_LABEL: &str = "weibo-login";
const POLL_INTERVAL: Duration = Duration::from_millis(800);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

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
/// A name repeated across domains keeps the first occurrence; upstream sends the same value under
/// `weibo.com` and `sina.com.cn`, so the choice is immaterial, but it has to be deterministic.
pub fn build_cookie_header<'a, I>(cookies: I) -> String
where
    I: IntoIterator<Item = (&'a str, &'a str, &'a str)>,
{
    let mut taken: Vec<(&str, &str)> = Vec::new();
    for (name, value, domain) in cookies {
        if name.is_empty() || value.is_empty() || !matches_session_domain(domain) {
            continue;
        }
        if taken.iter().any(|(seen, _)| *seen == name) {
            continue;
        }
        taken.push((name, value));
    }
    taken
        .into_iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ")
}

/// Whether a header looks like a usable session. `SUB` is the credential Weibo checks; without a
/// non-empty one the user has loaded the login page but not finished signing in.
pub fn has_usable_session(header: &str) -> bool {
    header.split(';').any(|pair| {
        let mut parts = pair.trim().splitn(2, '=');
        matches!((parts.next(), parts.next()), (Some("SUB"), Some(value)) if !value.is_empty())
    })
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
    fs::create_dir_all(directory).map_err(|error| format!("could not create {directory:?}: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(directory, fs::Permissions::from_mode(0o700));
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

/// Opens Weibo's own sign-in page and waits for a session to appear in that window's cookie store.
///
/// `fresh` clears the WebView's browsing data first, so "log out, then log back in" really asks
/// for credentials instead of silently resuming the previous account.
#[tauri::command]
pub async fn start_weibo_login(app: AppHandle, fresh: Option<bool>) -> Result<LoginSummary, String> {
    if let Some(existing) = app.get_webview_window(LOGIN_WINDOW_LABEL) {
        let _ = existing.close();
    }

    let window = WebviewWindowBuilder::new(
        &app,
        LOGIN_WINDOW_LABEL,
        WebviewUrl::External(
            LOGIN_URL
                .parse()
                .map_err(|error| format!("invalid login url: {error}"))?,
        ),
    )
    .title("微博登录")
    .inner_size(980.0, 720.0)
    .min_inner_size(720.0, 560.0)
    // The login window is the one place this app shows a remote page, so it gets its own
    // navigation policy. It is granted no capability either, which is what keeps Weibo's page
    // away from every Tauri command (ADR-0005 §V).
    .on_navigation(|target| target.host_str().is_some_and(is_navigable_host))
    .build()
    .map_err(|error| format!("could not open the login window: {error}"))?;

    if fresh.unwrap_or(false) {
        let _ = window.clear_all_browsing_data();
    }

    let deadline = Instant::now() + LOGIN_TIMEOUT;
    loop {
        if app.get_webview_window(LOGIN_WINDOW_LABEL).is_none() {
            return Err("cancelled".to_string());
        }
        if Instant::now() > deadline {
            let _ = window.close();
            return Err("timeout".to_string());
        }

        if let Ok(cookies) = window.cookies() {
            let pairs: Vec<(String, String, String)> = cookies
                .iter()
                .map(|cookie| {
                    (
                        cookie.name().to_string(),
                        cookie.value().to_string(),
                        cookie.domain().unwrap_or_default().to_string(),
                    )
                })
                .collect();
            let header = build_cookie_header(
                pairs
                    .iter()
                    .map(|(name, value, domain)| (name.as_str(), value.as_str(), domain.as_str())),
            );
            if has_usable_session(&header) {
                write_session(&session_file(&app)?, &header)?;
                let count = header.split(';').filter(|pair| !pair.trim().is_empty()).count();
                let _ = window.close();
                return Ok(LoginSummary {
                    cookie_count: count,
                    has_session: true,
                });
            }
        }

        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

/// Drops the stored credential. Local history is deliberately left in place so the same account
/// reconnects to it on the next login (ADR-0005 §VI).
#[tauri::command]
pub fn weibo_logout(app: AppHandle) -> Result<(), String> {
    let path = session_file(&app)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("could not remove the session file: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_session_cookies_from_both_weibo_and_sina() {
        // A real logged-in store holds SUB/SUBP under both sites; dropping either half is how a
        // login ends up looking successful while every upstream call returns 401.
        let header = build_cookie_header(vec![
            ("SUB", "aaa", ".weibo.com"),
            ("SUBP", "bbb", "sina.com.cn"),
            ("SINAGLOBAL", "ccc", ".sina.com.cn"),
        ]);
        assert_eq!(header, "SUB=aaa; SUBP=bbb; SINAGLOBAL=ccc");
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
    fn a_store_without_sub_is_not_a_session() {
        // Loading the login page already sets cookies; only SUB means the user actually signed in.
        let header = build_cookie_header(vec![
            ("SINAGLOBAL", "x", ".weibo.com"),
            ("XSRF-TOKEN", "y", "weibo.com"),
        ]);
        assert!(!header.is_empty());
        assert!(!has_usable_session(&header));
    }

    #[test]
    fn a_store_with_a_non_empty_sub_is_a_session() {
        assert!(has_usable_session("SINAGLOBAL=x; SUB=abc; SUBP=def"));
        assert!(!has_usable_session("SUB=; SUBP=def"));
        assert!(!has_usable_session("SUBP=def"));
        // A name merely ending in SUB must not be mistaken for it.
        assert!(!has_usable_session("XSUB=abc"));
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
    fn session_file_is_written_atomically_with_tight_permissions() {
        let directory = std::env::temp_dir().join(format!("weibo-login-test-{}", std::process::id()));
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

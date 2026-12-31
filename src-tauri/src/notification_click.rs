//! Only a random, single-use capability crosses the OS boundary. Keep a small
//! local index so an installed client can resolve it even after a restart.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};
use uuid::Uuid;

const PREFIX: &str = "weibo-im-notification://open/";
const MAX_TARGETS: usize = 256;
const TTL: u64 = 24 * 3600;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    account_id: String,
    key: String,
    message_id: String,
}

impl Target {
    fn valid(&self) -> bool {
        fn id(s: &str) -> bool {
            !s.is_empty() && s.len() <= 32 && s.bytes().all(|b| b.is_ascii_digit())
        }
        self.account_id.strip_prefix("uid:").is_some_and(id)
            && id(&self.message_id)
            && self
                .key
                .split_once(':')
                .is_some_and(|(kind, value)| matches!(kind, "dm" | "group") && id(value))
    }
}

#[derive(Deserialize, Serialize)]
struct Entry {
    token: String,
    created: u64,
    target: Target,
}

#[derive(Default)]
pub struct Clicks {
    // Serialize index updates and the handoff to the main WebView. Only the
    // latest navigation intent matters while the page is still starting.
    pending: Mutex<Option<Target>>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn update<T>(dir: &Path, change: impl FnOnce(&mut Vec<Entry>) -> T) -> std::io::Result<T> {
    fs::create_dir_all(dir)?;
    let path = dir.join("notification-targets.json");
    let mut entries: Vec<Entry> = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(e),
    };
    let time = now();
    entries.retain(|item| {
        item.target.valid() && time.checked_sub(item.created).is_some_and(|age| age < TTL)
    });
    let result = change(&mut entries);
    if entries.len() > MAX_TARGETS {
        entries.drain(..entries.len() - MAX_TARGETS);
    }
    let file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&file, &entries)?;
    file.persist(path)?;
    Ok(result)
}

impl Clicks {
    fn save(&self, dir: &Path, target: Target) -> Option<String> {
        if !target.valid() {
            return None;
        }
        let _guard = self.pending.lock().ok()?;
        let token = Uuid::new_v4().to_string();
        update(dir, |entries| {
            entries.push(Entry {
                token: token.clone(),
                created: now(),
                target,
            })
        })
        .ok()?;
        Some(format!("{PREFIX}{token}"))
    }

    fn activate(&self, dir: &Path, url: &str) -> Option<()> {
        let token = url.strip_prefix(PREFIX)?;
        if Uuid::parse_str(token).ok()?.to_string() != token {
            return None;
        }
        let mut pending = self.pending.lock().ok()?;
        let target = update(dir, |entries| {
            let index = entries.iter().position(|item| item.token == token)?;
            Some(entries.remove(index).target)
        })
        .ok()??;
        *pending = Some(target);
        Some(())
    }

    fn take(&self) -> Option<Target> {
        self.pending.lock().ok()?.take()
    }
}

pub fn register(app: &tauri::AppHandle, target: Target) -> Option<String> {
    app.state::<Clicks>()
        .save(&app.path().app_local_data_dir().ok()?, target)
}

impl Clicks {
    fn clear_account(&self, dir: &Path, account: &str) {
        if let Ok(mut pending) = self.pending.lock() {
            if pending
                .as_ref()
                .is_some_and(|target| target.account_id == account)
            {
                *pending = None;
            }
            let _ = update(dir, |entries| {
                entries.retain(|entry| entry.target.account_id != account)
            });
        }
    }
}

pub fn clear(app: &tauri::AppHandle, account: &str) {
    if let Ok(dir) = app.path().app_local_data_dir() {
        app.state::<Clicks>().clear_account(&dir, account);
    }
}

pub fn activate(app: &tauri::AppHandle, url: &str) -> bool {
    let Ok(dir) = app.path().app_local_data_dir() else {
        return false;
    };
    if app.state::<Clicks>().activate(&dir, url).is_none() {
        return false;
    }
    #[cfg(windows)]
    crate::windows_desktop::show_main(app);
    #[cfg(target_os = "macos")]
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    wake(app);
    true
}

fn wake<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    // Event is just a wakeup. A listener installed later pulls the same slot.
    let _ = app.emit_to("main", "notification-click", ());
}

#[tauri::command]
pub fn take_notification_click(clicks: tauri::State<'_, Clicks>) -> Option<Target> {
    clicks.take()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(id: &str) -> Target {
        Target {
            account_id: "uid:12345678".into(),
            key: "group:202".into(),
            message_id: id.into(),
        }
    }

    #[test]
    fn logout_keeps_the_other_accounts_pending_and_saved_clicks() {
        let dir = tempfile::tempdir().unwrap();
        let clicks = Clicks::default();
        let first = clicks.save(dir.path(), target("1")).unwrap();
        let second = clicks.save(dir.path(), target("2")).unwrap();
        let mut other = target("3");
        other.account_id = "uid:42".into();
        let third = clicks.save(dir.path(), other).unwrap();
        clicks.activate(dir.path(), &first).unwrap();
        clicks.clear_account(dir.path(), "uid:42");
        assert_eq!(clicks.take(), Some(target("1")));
        assert!(clicks.activate(dir.path(), &third).is_none());
        clicks.activate(dir.path(), &second).unwrap();
        assert_eq!(clicks.take(), Some(target("2")));
    }

    #[test]
    fn only_main_receives_the_empty_wakeup_and_pulls_the_queued_target() {
        use tauri::{
            test::{mock_builder, mock_context, noop_assets},
            Listener,
        };
        let app = mock_builder()
            .manage(Clicks::default())
            .invoke_handler(tauri::generate_handler![take_notification_click])
            .build(mock_context(noop_assets()))
            .unwrap();
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let login = tauri::WebviewWindowBuilder::new(&app, "login", Default::default())
            .build()
            .unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        main.listen("notification-click", move |event| {
            tx.send(event.payload().to_owned()).unwrap()
        });
        login.listen("notification-click", |_| {
            panic!("login must not receive the wakeup")
        });
        let dir = tempfile::tempdir().unwrap();
        let clicks = app.state::<Clicks>();
        let url = clicks.save(dir.path(), target("123")).unwrap();
        clicks.activate(dir.path(), &url).unwrap();
        wake(app.handle());
        assert_eq!(rx.try_recv().unwrap(), "null");
        let take = || {
            tauri::test::get_ipc_response(
                &main,
                tauri::webview::InvokeRequest {
                    cmd: "take_notification_click".into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: if cfg!(windows) {
                        "http://tauri.localhost"
                    } else {
                        "tauri://localhost"
                    }
                    .parse()
                    .unwrap(),
                    body: Default::default(),
                    headers: Default::default(),
                    invoke_key: tauri::test::INVOKE_KEY.into(),
                },
            )
            .unwrap()
            .deserialize::<serde_json::Value>()
            .unwrap()
        };
        assert_eq!(
            take(),
            serde_json::json!({"accountId": "uid:12345678", "key": "group:202", "messageId": "123"})
        );
        assert_eq!(take(), serde_json::Value::Null);
    }

    #[test]
    fn earlier_toast_survives_restart_and_is_delivered_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let sender = Clicks::default();
        let first = sender.save(path, target("1001")).unwrap();
        let second = sender.save(path, target("1002")).unwrap();
        assert_ne!(first, second);
        assert!(Uuid::parse_str(first.strip_prefix(PREFIX).unwrap()).is_ok());
        let receiver = Clicks::default();
        for invalid in [
            format!("{first}?key=dm:9"),
            first.replace("open", "other"),
            format!("{PREFIX}{}", Uuid::new_v4()),
        ] {
            assert!(receiver.activate(path, &invalid).is_none());
        }
        assert_eq!(receiver.take(), None);
        receiver.activate(path, &first).unwrap();
        assert!(receiver.activate(path, &first).is_none());
        assert_eq!(receiver.take(), Some(target("1001")));
        assert_eq!(receiver.take(), None);
        receiver.activate(path, &second).unwrap();
        assert_eq!(receiver.take(), Some(target("1002")));
    }

    #[test]
    fn malformed_expired_and_superseded_targets_cannot_redirect() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let clicks = Clicks::default();
        for key in ["group:1:2", "dm:../3", "unknown:4", "dm:", "group:5\n"] {
            assert!(clicks
                .save(
                    path,
                    Target {
                        key: key.into(),
                        ..target("1")
                    }
                )
                .is_none());
        }
        let expired = clicks.save(path, target("1")).unwrap();
        update(path, |entries| entries[0].created = 0).unwrap();
        assert!(clicks.activate(path, &expired).is_none());
        for id in ["2", "3"] {
            clicks
                .activate(path, &clicks.save(path, target(id)).unwrap())
                .unwrap();
        }
        assert_eq!(clicks.take(), Some(target("3")));
    }
}

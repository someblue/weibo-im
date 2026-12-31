//! Only the main WebView can request a snapshot. No path, message text, file bytes
//! or URL are accepted from JavaScript. The service authenticates the owning shell.
use crate::{desktop_log, runtime::DesktopRuntime};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::Manager;

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Inquiry {
    account_id: String,
    conversation_key: String,
    ask_mid: String,
    session: String,
}

struct Snapshot {
    created: Instant,
    target: Inquiry,
    text: String,
}
#[derive(Default)]
pub struct Snapshots(Mutex<HashMap<String, Snapshot>>);

impl Snapshots {
    fn clear_account(&self, account: &str) {
        if let Ok(mut snapshots) = self.0.lock() {
            snapshots.retain(|_, snapshot| snapshot.target.account_id != account);
        }
    }
}

pub fn clear(app: &tauri::AppHandle, account: &str) {
    if let Some(snapshots) = app.try_state::<Snapshots>() {
        snapshots.clear_account(account);
    }
}

#[test]
fn logout_invalidates_only_the_signed_out_accounts_preview() {
    let previews = Snapshots::default();
    for account in ["uid:101", "uid:202"] {
        let target = Inquiry {
            account_id: account.into(),
            conversation_key: "group:7".into(),
            ask_mid: "8".into(),
            session: "synthetic".into(),
        };
        previews.0.lock().unwrap().insert(
            account.into(),
            Snapshot {
                created: Instant::now(),
                target,
                text: String::new(),
            },
        );
    }
    previews.clear_account("uid:202");
    let pending = previews.0.lock().unwrap();
    assert!(pending.contains_key("uid:101"));
    assert!(!pending.contains_key("uid:202"));
}

#[derive(Serialize)]
pub struct Preview {
    id: String,
    text: String,
}

#[tauri::command]
pub async fn read_desktop_log(
    app: tauri::AppHandle,
    target: Inquiry,
) -> Result<Preview, &'static str> {
    // A page at the former loopback origin might outlive the owning child.
    // Ask that child to authorize this exact question and credential epoch.
    let authorized =
        support_request(app.clone(), target.clone(), Action::Inspect, None, 0, None).await?;
    if target.session.is_empty() || authorized["session"].as_str() != Some(target.session.as_str())
    {
        return Err("unavailable");
    }
    let text = desktop_log::get(&app)?.tail()?;
    let state = app.state::<Snapshots>();
    let mut snapshots = state.0.lock().map_err(|_| "missing")?;
    snapshots.retain(|_, v| v.created.elapsed() < Duration::from_secs(300));
    if snapshots.len() >= 16 {
        if let Some(id) = snapshots
            .iter()
            .min_by_key(|(_, v)| v.created)
            .map(|(id, _)| id.clone())
        {
            snapshots.remove(&id);
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    snapshots.insert(
        id.clone(),
        Snapshot {
            created: Instant::now(),
            target,
            text: text.clone(),
        },
    );
    Ok(Preview { id, text })
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Inspect,
    Version,
    Both,
    Log,
    Confirm,
}

#[tauri::command]
pub async fn support_request(
    app: tauri::AppHandle,
    target: Inquiry,
    action: Action,
    snapshot: Option<String>,
    attempt: u32,
    retry: Option<u32>,
) -> Result<serde_json::Value, &'static str> {
    let runtime = app.try_state::<DesktopRuntime>().ok_or("unavailable")?;
    if !runtime.alive() {
        return Err("unavailable");
    }
    let text = if matches!(action, Action::Both | Action::Log) {
        let state = app.state::<Snapshots>();
        let snap = state
            .0
            .lock()
            .map_err(|_| "expired")?
            .remove(&snapshot.ok_or("expired")?)
            .ok_or("expired")?;
        if snap.created.elapsed() >= Duration::from_secs(300) || snap.target != target {
            return Err("expired");
        }
        if !desktop_log::assert_shareable(&snap.text) {
            return Err("unsafe");
        }
        Some(snap.text)
    } else {
        None
    };
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(100))
        .build()
        .map_err(|_| "unavailable")?;
    let body = serde_json::json!({"target":target,"action":action,"attempt":attempt,"retry":retry,"text":text});
    let response = client
        .post(
            runtime
                .url
                .join("api/desktop/support")
                .map_err(|_| "unavailable")?,
        )
        .header("x-im-shell", &runtime.support_key)
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|_| "unknown")?;
    if !response.status().is_success() {
        return Err("unavailable");
    }
    let bytes = response.bytes().await.map_err(|_| "unknown")?;
    if !runtime.alive() {
        return Err("unknown");
    }
    serde_json::from_slice(&bytes).map_err(|_| "unknown")
}

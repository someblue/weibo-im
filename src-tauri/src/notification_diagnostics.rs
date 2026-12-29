//! Privacy-preserving breadcrumbs for native notification delivery.
//!
//! The WebView may report only a fixed event/result pair and a short elapsed time. Notification
//! titles, bodies, account details, raw errors, and paths never cross this command boundary.

use serde::Deserialize;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_ELAPSED_MS: u64 = 60_000;

#[cfg(target_os = "macos")]
pub use crate::notification_mac::enable_foreground_notification_presentation;

#[cfg(not(target_os = "macos"))]
pub fn enable_foreground_notification_presentation() -> bool {
    true
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum NotificationDiagnosticEvent {
    NotificationDelivery,
}

impl NotificationDiagnosticEvent {
    fn as_str(self) -> &'static str {
        match self {
            Self::NotificationDelivery => "notification_delivery",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum NotificationDiagnosticResult {
    Submitted,
    BridgeTimeout,
    NotAllowed,
    NativeError,
}

impl NotificationDiagnosticResult {
    fn as_str(self) -> &'static str {
        match self {
            Self::Submitted => "submitted",
            Self::BridgeTimeout => "bridge_timeout",
            Self::NotAllowed => "not_allowed",
            Self::NativeError => "native_error",
        }
    }
}

fn append_diagnostic(
    directory: &Path,
    event: NotificationDiagnosticEvent,
    result: NotificationDiagnosticResult,
    elapsed_ms: u64,
) -> Result<(), &'static str> {
    if elapsed_ms > MAX_ELAPSED_MS {
        return Err("invalid_elapsed_ms");
    }

    fs::create_dir_all(directory).map_err(|_| "diagnostic_unavailable")?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(directory.join("desktop.log"))
        .map_err(|_| "diagnostic_unavailable")?;
    let at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    writeln!(
        file,
        "{}",
        serde_json::json!({
            "event": event.as_str(),
            "result": result.as_str(),
            "elapsed_ms": elapsed_ms,
            "at_ms": at_ms,
        })
    )
    .map_err(|_| "diagnostic_unavailable")
}

#[tauri::command(rename_all = "camelCase")]
pub fn record_notification_diagnostic(
    app: tauri::AppHandle,
    event: NotificationDiagnosticEvent,
    result: NotificationDiagnosticResult,
    elapsed_ms: u64,
) -> Result<(), &'static str> {
    let directory =
        crate::desktop_log::current_directory(&app).map_err(|_| "diagnostic_unavailable")?;
    append_diagnostic(&directory, event, result, elapsed_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_directory(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "weibo-notification-diagnostic-{}-{name}",
            std::process::id()
        ))
    }

    #[test]
    fn writes_only_fixed_notification_fields_to_desktop_log() {
        let directory = test_directory("write");
        let _ = fs::remove_dir_all(&directory);

        append_diagnostic(
            &directory,
            NotificationDiagnosticEvent::NotificationDelivery,
            NotificationDiagnosticResult::BridgeTimeout,
            5_000,
        )
        .unwrap();

        let line = fs::read_to_string(directory.join("desktop.log")).unwrap();
        let value: serde_json::Value = serde_json::from_str(line.trim()).unwrap();
        let fields = value.as_object().unwrap();
        assert_eq!(fields.len(), 4);
        assert_eq!(value["event"], "notification_delivery");
        assert_eq!(value["result"], "bridge_timeout");
        assert_eq!(value["elapsed_ms"], 5_000);
        assert!(value["at_ms"].is_u64());

        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn rejects_unbounded_elapsed_time_before_opening_the_log() {
        let directory = test_directory("bounds");
        let _ = fs::remove_dir_all(&directory);

        assert_eq!(
            append_diagnostic(
                &directory,
                NotificationDiagnosticEvent::NotificationDelivery,
                NotificationDiagnosticResult::Submitted,
                MAX_ELAPSED_MS + 1,
            ),
            Err("invalid_elapsed_ms")
        );
        assert!(!directory.exists());
    }

    #[test]
    fn rejects_arbitrary_event_and_result_strings() {
        assert!(serde_json::from_str::<NotificationDiagnosticEvent>("\"message_body\"").is_err());
        assert!(serde_json::from_str::<NotificationDiagnosticResult>("\"raw_error\"").is_err());
    }
}

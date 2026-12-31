//! Privacy-preserving breadcrumbs for native notification delivery.
//!
//! The WebView may report only a fixed event/result pair and a short elapsed time. Notification
//! titles, bodies, account details, raw errors, and paths never cross this command boundary.

use serde::Deserialize;
const MAX_ELAPSED_MS: u64 = 60_000;

#[cfg(target_os = "macos")]
pub use crate::notification_mac::enable_foreground_notification_presentation;

#[cfg(not(target_os = "macos"))]
pub fn enable_foreground_notification_presentation() -> bool {
    true
}

#[derive(Clone, Copy, Debug, serde::Serialize, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum NotificationDiagnosticEvent {
    NotificationDelivery,
}

#[derive(Clone, Copy, Debug, serde::Serialize, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum NotificationDiagnosticResult {
    Submitted,
    BridgeTimeout,
    NotAllowed,
    NativeError,
}

fn diagnostic(
    event: NotificationDiagnosticEvent,
    result: NotificationDiagnosticResult,
    elapsed_ms: u64,
) -> Result<crate::desktop_log::Event, &'static str> {
    if elapsed_ms > MAX_ELAPSED_MS {
        return Err("invalid_elapsed_ms");
    }
    match event {
        NotificationDiagnosticEvent::NotificationDelivery => {
            Ok(crate::desktop_log::Event::NotificationDelivery {
                result,
                elapsed_ms: elapsed_ms as u16,
            })
        }
    }
}

#[tauri::command(rename_all = "camelCase")]
pub fn record_notification_diagnostic(
    app: tauri::AppHandle,
    event: NotificationDiagnosticEvent,
    result: NotificationDiagnosticResult,
    elapsed_ms: u64,
) -> Result<(), &'static str> {
    crate::desktop_log::get(&app)?.record(diagnostic(event, result, elapsed_ms)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_diagnostics() {
        let make = |ms| {
            diagnostic(
                NotificationDiagnosticEvent::NotificationDelivery,
                NotificationDiagnosticResult::BridgeTimeout,
                ms,
            )
        };
        assert_eq!(make(60001).unwrap_err(), "invalid_elapsed_ms");
        let dir = tempfile::tempdir().unwrap();
        let log = crate::desktop_log::Log::open(dir.path(), "").unwrap();
        log.record(make(5000).unwrap()).unwrap();
        let value: serde_json::Value =
            serde_json::from_str(log.tail().unwrap().lines().last().unwrap()).unwrap();
        assert_eq!(
            value["entry"],
            serde_json::json!({"event":"notification_delivery","result":"bridge_timeout","elapsed_ms":5000})
        );
    }

    #[test]
    fn rejects_arbitrary_event_and_result_strings() {
        assert!(serde_json::from_str::<NotificationDiagnosticEvent>("\"message_body\"").is_err());
        assert!(serde_json::from_str::<NotificationDiagnosticResult>("\"raw_error\"").is_err());
    }
}

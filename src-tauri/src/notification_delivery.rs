//! Wait for the platform call, never for a user interaction or a visible banner.

const DELIVERY_ERROR: &str = "notification_delivery_failed";

#[tauri::command]
pub async fn send_desktop_notification(
    app: tauri::AppHandle,
    title: String,
    body: String,
) -> Result<(), &'static str> {
    let identifier = app.config().identifier.clone();
    await_delivery(move || deliver(&identifier, &title, &body)).await
}

async fn await_delivery(
    deliver: impl FnOnce() -> Result<(), &'static str> + Send + 'static,
) -> Result<(), &'static str> {
    tauri::async_runtime::spawn_blocking(deliver)
        .await
        .map_err(|_| DELIVERY_ERROR)?
}

#[cfg(target_os = "macos")]
fn deliver(identifier: &str, title: &str, body: &str) -> Result<(), &'static str> {
    // Keep the plugin's development identity and best-effort bundle lookup. The backend
    // accepts the identity only once and reports AlreadySet on subsequent calls.
    let _ = mac_notification_sys::set_application(if tauri::is_dev() {
        "com.apple.Terminal"
    } else {
        identifier
    });
    // notify-rust 4.18 sends on handle drop on macOS and discards the send error.
    mac_notification_sys::send_notification(title, None, body, None)
        .map(|_| ())
        .map_err(|_| DELIVERY_ERROR)
}

#[cfg(not(target_os = "macos"))]
fn deliver(_identifier: &str, title: &str, body: &str) -> Result<(), &'static str> {
    let mut notification = notify_rust::Notification::new();
    notification.summary(title).body(body).auto_icon();
    #[cfg(windows)]
    {
        // Match the plugin: only installed builds have a registered AppUserModelID.
        let exe = tauri::utils::platform::current_exe().map_err(|_| DELIVERY_ERROR)?;
        let directory = exe.parent().ok_or(DELIVERY_ERROR)?;
        if !directory.ends_with("target/debug") && !directory.ends_with("target/release") {
            notification.app_id(_identifier);
        }
    }
    notification.show().map(|_| ()).map_err(|_| DELIVERY_ERROR)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn waits_for_the_platform_call_and_propagates_its_result() {
        for result in [Ok(()), Err(DELIVERY_ERROR)] {
            let (started, waiting) = tokio::sync::oneshot::channel();
            let (resume, gate) = std::sync::mpsc::channel();
            let delivery = await_delivery(move || {
                started.send(()).unwrap();
                gate.recv().unwrap();
                result
            });
            tokio::pin!(delivery);
            tokio::select! {
                value = &mut delivery => panic!("returned before platform call: {value:?}"),
                ready = waiting => ready.unwrap(),
            }
            resume.send(()).unwrap();
            assert_eq!(delivery.await, result);
        }
    }
}

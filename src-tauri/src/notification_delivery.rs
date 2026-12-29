//! Wait for the platform call, never for a user interaction or a visible banner.

const DELIVERY_ERROR: &str = "notification_delivery_failed";

#[tauri::command]
pub async fn send_desktop_notification(
    app: tauri::AppHandle,
    title: String,
    body: String,
    target: Option<crate::notification_click::Target>,
) -> Result<(), &'static str> {
    let identifier = app.config().identifier.clone();
    await_delivery(move || {
        let url = target.and_then(|target| crate::notification_click::register(&app, target));
        deliver(&identifier, &title, &body, url.as_deref())
    })
    .await
}

async fn await_delivery(
    deliver: impl FnOnce() -> Result<(), &'static str> + Send + 'static,
) -> Result<(), &'static str> {
    tauri::async_runtime::spawn_blocking(deliver)
        .await
        .map_err(|_| DELIVERY_ERROR)?
}

#[cfg(target_os = "macos")]
use crate::notification_mac::deliver;

#[cfg(windows)]
fn toast(identifier: &str, title: &str, body: &str, url: &str) -> windows::core::Result<()> {
    use windows::{
        core::HSTRING,
        Data::Xml::Dom::XmlDocument,
        UI::Notifications::{ToastNotification, ToastNotificationManager},
    };
    let xml = XmlDocument::new()?;
    xml.LoadXml(&HSTRING::from(r#"<toast activationType="protocol"><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>"#))?;
    xml.DocumentElement()?
        .SetAttribute(&HSTRING::from("launch"), &HSTRING::from(url))?;
    let text = xml.GetElementsByTagName(&HSTRING::from("text"))?;
    text.Item(0)?.SetInnerText(&HSTRING::from(title))?;
    text.Item(1)?.SetInnerText(&HSTRING::from(body))?;
    let toast = ToastNotification::CreateToastNotification(&xml)?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(identifier))?.Show(&toast)
}

#[cfg(not(target_os = "macos"))]
fn deliver(
    _identifier: &str,
    title: &str,
    body: &str,
    _url: Option<&str>,
) -> Result<(), &'static str> {
    let mut notification = notify_rust::Notification::new();
    notification.summary(title).body(body).auto_icon();
    #[cfg(windows)]
    {
        // Match the plugin: only installed builds have a registered AppUserModelID.
        let exe = tauri::utils::platform::current_exe().map_err(|_| DELIVERY_ERROR)?;
        let directory = exe.parent().ok_or(DELIVERY_ERROR)?;
        if !directory.ends_with("target/debug") && !directory.ends_with("target/release") {
            if let Some(url) = _url {
                return toast(_identifier, title, body, url).map_err(|_| DELIVERY_ERROR);
            }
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

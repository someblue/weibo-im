mod agent_registry;
mod agent_settings;
mod login;
mod login_env;
mod login_flow;
mod login_validation;
mod notification_diagnostics;
mod runtime;
mod update;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

fn configured_dev_url(url: Option<tauri::Url>) -> std::io::Result<tauri::Url> {
    url.ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Tauri build.devUrl is required for a debug window",
        )
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(update::PendingUpdate::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        // The WebView has no usable Web Notification API of its own (WKWebView omits it
        // entirely), so new-message banners reach the notification centre through this plugin.
        // `capabilities/notification.json` is what lets the loopback page call it.
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            update::check_desktop_update,
            update::install_desktop_update,
            login::start_weibo_login,
            login::renew_weibo_session,
            login::weibo_logout,
            agent_settings::get_agent_settings,
            agent_settings::list_acp_registry_agents,
            agent_settings::install_acp_registry_agent,
            agent_settings::save_custom_agent,
            agent_settings::save_codex_path,
            agent_settings::remove_desktop_agent,
            notification_diagnostics::record_notification_diagnostic
        ])
        .setup(|app| {
            // The notification plugin's NSUserNotificationCenter delegate omits the optional
            // foreground-presentation callback. macOS therefore records notifications while the
            // app is frontmost but suppresses their banners. Install that one callback before the
            // main window can send anything; failure leaves the plugin's original behavior intact.
            let _ = notification_diagnostics::enable_foreground_notification_presentation();
            let (url, owner) = if cfg!(debug_assertions) {
                // The CLI can override `build.devUrl` for a parallel instance. Reading the merged
                // config here is essential: a hard-coded port can silently display an unrelated
                // local service while the intended frontend is healthy on a different port.
                (
                    configured_dev_url(app.config().build.dev_url.clone())?,
                    None,
                )
            } else {
                let service = runtime::DesktopRuntime::start(app.handle()).map_err(|error| {
                    use std::io::Write;
                    if let Ok(data) = app.path().app_data_dir() {
                        if let Ok(mut log) = std::fs::OpenOptions::new()
                            .create(true)
                            .append(true)
                            .open(data.join("desktop.log"))
                        {
                            let _ = writeln!(log, "Desktop startup failed: {error}");
                        }
                    }
                    error
                })?;
                (service.url.clone(), Some(service))
            };
            app.manage(owner);
            let allowed_origin = url.origin();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title(format!("微博私信 · {}", app.package_info().version))
                .visible(false)
                .disable_drag_drop_handler()
                .inner_size(1080.0, 720.0)
                .min_inner_size(840.0, 560.0)
                .on_navigation(move |target| target.origin() == allowed_origin)
                .build()?;
            #[cfg(target_os = "macos")]
            {
                let name = objc2_foundation::NSString::from_str("WeiboIMMain");
                // Tauri setup runs on the main thread. The WebviewWindow owns this NSWindow.
                let native: &objc2_app_kit::NSWindow = unsafe { &*window.ns_window()?.cast() };
                native.setFrameUsingName(&name);
                native.setFrameAutosaveName(&name);
                window.with_webview(|webview| {
                    // The main WKWebView owns its preferences. Enable WebKit's video fullscreen control.
                    unsafe {
                        let view = &*webview.inner().cast::<objc2_web_kit::WKWebView>();
                        view.configuration()
                            .preferences()
                            .setElementFullscreenEnabled(true);
                    }
                })?;
            }
            window.show()?;
            login::start_renewal(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Desktop startup failed; see application data directory desktop.log");
    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            if let Some(service) = app.state::<Option<runtime::DesktopRuntime>>().inner() {
                service.stop();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::configured_dev_url;

    #[test]
    fn debug_window_uses_the_configured_origin() {
        let expected: tauri::Url = "http://localhost:3108".parse().unwrap();
        assert_eq!(
            configured_dev_url(Some(expected.clone())).unwrap(),
            expected
        );
    }

    #[test]
    fn debug_window_refuses_to_guess_a_local_service() {
        assert_eq!(
            configured_dev_url(None).unwrap_err().kind(),
            std::io::ErrorKind::InvalidInput
        );
    }
}

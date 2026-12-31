mod agent_settings;
pub mod desktop_log;
mod image_clipboard;
mod login;
mod login_env;
mod login_flow;
mod login_validation;
#[cfg(target_os = "macos")]
mod message_sound;
mod notification_click;
#[cfg(target_os = "macos")]
mod notification_mac;
mod notification_delivery;
mod notification_diagnostics;
mod runtime;
mod support;
mod update;
#[cfg(windows)]
mod windows_desktop;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

// Retire sound before asynchronous cookie-store cleanup. The shared login
// implementation (also compiled by the isolation example) has no media access.
#[tauri::command]
async fn weibo_logout(
    app: tauri::AppHandle,
    target: Option<login::Target>,
    operation: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut paused = None;
    let result = login::weibo_logout(app.clone(), target, operation, |uid, current| {
        let account = format!("uid:{uid}");
        support::clear(&app, &account);
        notification_click::clear(&app, &account);
        if current {
            #[cfg(target_os = "macos")]
            if let Some(sounds) = app.try_state::<message_sound::Sounds>() {
                sounds.logout(true);
                paused = Some(sounds);
            }
        }
    }).await;
    #[cfg(target_os = "macos")]
    if let Some(sounds) = paused {
        sounds.logout(false);
    }
    result
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn message_sound_page(window: tauri::Webview) -> Option<u32> {
    if window.label() != "main" || window.window_ref().label() != "main" { return None; }
    Some(window.try_state::<message_sound::Sounds>()?.page())
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn message_sound(
    window: tauri::Webview,
    page: u32,
    slot: usize,
    serial: u32,
    play: bool,
    expires: u64,
) {
    if window.label() != "main" || window.window_ref().label() != "main" { return; }
    let Some(sounds) = window.try_state::<message_sound::Sounds>() else { return };
    let (done, mut completion) = tauri::async_runtime::channel::<()>(1);
    sounds.change(page, slot, serial, play, expires, done);
    let _ = completion.recv().await;
}

#[tauri::command]
fn reveal_desktop_log(app: tauri::AppHandle) -> Result<(), &'static str> {
    let path = desktop_log::current_path(&app)?;
    match path.symlink_metadata() {
        Ok(metadata) if metadata.is_file() => {
            #[cfg(windows)]
            {
                windows_desktop::reveal_log(&path)
            }
            #[cfg(not(windows))]
            {
                tauri_plugin_opener::reveal_item_in_dir(path).map_err(|_| "unavailable")
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Err("missing"),
        _ => Err("unavailable"),
    }
}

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
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            // The single-instance plugin transfers foreground permission before this callback.
            if let [_, url] = args.as_slice() {
                if notification_click::activate(app, url) { return; }
            }
            windows_desktop::show_main(app);
        }))
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_filter(|label| label == "main")
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        );
    let app = builder
        .manage(image_clipboard::ClipboardFile::default())
        .manage(support::Snapshots::default())
        .manage(notification_click::Clicks::default())
        .manage(update::PendingUpdate::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            update::check_desktop_update,
            reveal_desktop_log,
            support::read_desktop_log,
            support::support_request,
            image_clipboard::copy_original_image,
            update::install_desktop_update,
            login::start_weibo_login,
            login::renew_weibo_session,
            weibo_logout,
            agent_settings::get_agent_settings,
            agent_settings::save_custom_agent,
            agent_settings::remove_desktop_agent,
            #[cfg(target_os = "macos")]
            message_sound_page,
            #[cfg(target_os = "macos")]
            message_sound,
            notification_click::take_notification_click,
            notification_delivery::send_desktop_notification,
            notification_diagnostics::record_notification_diagnostic
        ])
        .setup(|app| {
            if let Err(error) = setup_desktop(app) {
                // Tauri panics if setup returns Err from the native launch callback.
                let busy = error
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == std::io::ErrorKind::AddrInUse);
                #[cfg(target_os = "macos")]
                if busy && activate_existing_instance(app) {
                    app.handle().exit(0);
                    return Ok(());
                }
                report_startup_failure(app, error.as_ref(), busy);
                app.handle().exit(1);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Desktop startup failed; see application data directory desktop.log");
    #[cfg(target_os = "macos")]
    if app.try_state::<notification_click::Clicks>().is_some() {
        notification_mac::observe_launch(app.handle().clone());
    }
    app.run(|app, event| match event {
        #[cfg(any(windows, target_os = "macos"))]
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
        } if label == "main" => {
            if let Some(window) = app.get_webview_window(&label) {
                api.prevent_close();
                if window.hide().is_err() {
                    desktop_log::record(app,desktop_log::Event::WindowFailed);
                }
            }
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => {
            if let Some(window) = app.get_webview_window("main") {
                if matches!(window.is_visible(), Ok(false)) {
                    if window.show().and_then(|()| window.set_focus()).is_err() {
                        desktop_log::record(app,desktop_log::Event::WindowFailed);
                    }
                }
            }
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::WindowEvent {
            label, event: tauri::WindowEvent::Destroyed, ..
        } if label == "main" => {
            if let Some(sounds) = app.try_state::<message_sound::Sounds>() {
                sounds.reset();
            }
        }
        tauri::RunEvent::Exit => {
            #[cfg(target_os = "macos")]
            let sounds = app.try_state::<message_sound::Sounds>();
            #[cfg(target_os = "macos")]
            if let Some(sounds) = &sounds { sounds.close(); }
            if let Some(service) = app.try_state::<runtime::DesktopRuntime>() {
                service.stop();
            }
            #[cfg(target_os = "macos")]
            if let Some(sounds) = sounds { sounds.drain(); }
        }
        _ => {}
    });
}

fn setup_desktop(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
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
        let service = runtime::DesktopRuntime::start(app.handle())?;
        (service.url.clone(), Some(service))
    };
    let desktop_key = owner.as_ref().map(|s|s.desktop_key.clone()).or_else(|| std::env::var("WEIBO_DESKTOP_KEY").ok());
    if let Some(key) = owner.as_ref().map(|s|s.support_key.clone()).or_else(|| std::env::var("WEIBO_SHELL_KEY").ok()) {
        app.manage(login::Channel {
            url: url.join("api/desktop/credentials")?,
            key,
            owner_alive: |app, channel| {
                if let Some(runtime) = app.try_state::<runtime::DesktopRuntime>() {
                    runtime.alive() && runtime.support_key == channel.key
                        && runtime.url.origin() == channel.url.origin()
                } else {
                    cfg!(debug_assertions)
                        && std::env::var("WEIBO_SHELL_KEY").is_ok_and(|key| key == channel.key)
                }
            },
        });
    }
    if let Some(service) = owner {
        app.manage(service);
    }
    let allowed_origin = url.origin();
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url));
    let builder = if let Some(key) = desktop_key {
        builder.initialization_script(format!(
            "if (window === window.top && location.origin === '{}') document.cookie = 'im_desktop_' + location.port + '={}; SameSite=Strict; Path=/api';",
            allowed_origin.ascii_serialization(), uuid::Uuid::parse_str(&key)?
        ))
    } else { builder };
    #[cfg(target_os = "macos")]
    let builder = if !cfg!(debug_assertions) && app.config().identifier == "com.someblue.weibo-im" {
        if let Ok(resources) = app.path().resource_dir() {
            app.manage(message_sound::Sounds::new(resources));
        }
        builder
            .initialization_script("Object.defineProperty(window,'__IM_MAC_TONE__',{value:true})")
            .on_page_load(|window, load| {
                if matches!(load.event(), tauri::webview::PageLoadEvent::Started) {
                    if let Some(sounds) = window.try_state::<message_sound::Sounds>() {
                        sounds.reset();
                    }
                }
            })
    } else {
        builder
    };
    let window = builder
        .title("微博私信")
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
    #[cfg(windows)]
    windows_desktop::install(app)?;
    window.show()?;
    #[cfg(windows)]
    if let [_, url] = std::env::args().collect::<Vec<_>>().as_slice() {
        notification_click::activate(app.handle(), url);
    }
    login::start_renewal(app.handle().clone());
    Ok(())
}

#[cfg(target_os = "macos")]
fn activate_existing_instance(app: &tauri::App) -> bool {
    use objc2_app_kit::NSRunningApplication;
    use objc2_foundation::NSString;

    let id = NSString::from_str(&app.config().identifier);
    for other in NSRunningApplication::runningApplicationsWithBundleIdentifier(&id).iter() {
        if other.processIdentifier() == std::process::id() as i32 || other.isTerminated() {
            continue;
        }
        if let Some(path) = other.bundleURL().and_then(|url| url.to_file_path()) {
            // Ask LaunchServices to reopen the exact running copy (it may be installed elsewhere).
            // This restores its window even when the duplicate has no active window of its own.
            if std::process::Command::new("/usr/bin/open")
                .arg("-a")
                .arg(path)
                .status()
                .is_ok_and(|s| s.success())
            {
                return true;
            }
        }
    }
    false
}

fn report_startup_failure(app: &tauri::App, _error: &dyn std::error::Error, busy: bool) {
    if app.try_state::<runtime::DesktopRuntime>().is_some() {
        desktop_log::record(app.handle(),desktop_log::Event::StartupFailed);
    }
    let message = if busy {
        format!(
            "另一个客户端正在启动，或本地端口 {} 已被占用。请稍后重试。",
            runtime::PORT
        )
    } else {
        "无法启动微博 IM。请重新打开应用，仍然失败时请反馈启动日志。".to_owned()
    };
    #[cfg(target_os = "macos")]
    if let Some(main) = objc2_foundation::MainThreadMarker::new() {
        let alert = objc2_app_kit::NSAlert::new(main);
        alert.setMessageText(&objc2_foundation::NSString::from_str("Weibo IM 无法启动"));
        alert.setInformativeText(&objc2_foundation::NSString::from_str(&message));
        alert.runModal();
    }
    #[cfg(windows)]
    windows_desktop::show_startup_error(&message);
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = message;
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

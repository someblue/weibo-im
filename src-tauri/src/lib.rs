mod login;
mod login_env;
mod runtime;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            login::start_weibo_login,
            login::weibo_logout
        ])
        .setup(|app| {
            let (url, owner) = if cfg!(debug_assertions) {
                ("http://localhost:3000".parse()?, None)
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
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("微博私信 · 0.2.0")
                .inner_size(1080.0, 720.0)
                .min_inner_size(840.0, 560.0)
                .on_navigation(move |target| target.origin() == allowed_origin)
                .build()?;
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

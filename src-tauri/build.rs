fn main() {
    let mut attrs = tauri_build::Attributes::new();
    // Tauri embeds its manifest only in bin targets. Library unit tests and examples
    // also import TaskDialogIndirect, so let MSVC embed Common Controls v6 once for all.
    if std::env::var("TARGET").is_ok_and(|target| target.ends_with("windows-msvc")) {
        attrs =
            attrs.windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!(
            r#"cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"#
        );
    }
    // Declaring the app's own commands is what generates their `allow-*` permissions. Without it
    // the capability cannot name them, and Tauri rejects every call from the main window — which
    // is a *remote* origin (the loopback Next server), and therefore always ACL-checked.
    tauri_build::try_build(
        attrs.app_manifest(tauri_build::AppManifest::new().commands(&[
            "check_desktop_update",
            "reveal_desktop_log",
            "read_desktop_log",
            "support_request",
            "copy_original_image",
            "install_desktop_update",
            "start_weibo_login",
            "renew_weibo_session",
            "weibo_logout",
            "get_agent_settings",
            "save_custom_agent",
            "remove_desktop_agent",
        ])),
    )
    .expect("failed to run tauri-build");
}

fn main() {
    // Declaring the app's own commands is what generates their `allow-*` permissions. Without it
    // the capability cannot name them, and Tauri rejects every call from the main window — which
    // is a *remote* origin (the loopback Next server), and therefore always ACL-checked.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "check_desktop_update",
            "install_desktop_update",
            "start_weibo_login",
            "renew_weibo_session",
            "weibo_logout",
            "get_agent_settings",
            "list_acp_registry_agents",
            "install_acp_registry_agent",
            "save_custom_agent",
            "save_codex_path",
            "remove_desktop_agent",
        ]),
    ))
    .expect("failed to run tauri-build");
}

//! Native macOS regression: uses the production login-window factory, synthetic cookies only.
//! Run: cargo run --manifest-path src-tauri/Cargo.toml --example login-isolation
#![allow(dead_code)]
#[path = "../src/login.rs"]
mod login;
#[path = "../src/login_flow.rs"]
mod login_flow;
#[path = "../src/login_validation.rs"]
mod login_validation;

use std::time::Duration;
use tauri::{webview::Cookie, AppHandle, Manager, WebviewUrl, WebviewWindow};

fn open(app: &AppHandle, id: u64) -> Result<WebviewWindow, String> {
    // No remote request or account data is needed to exercise the native cookie store.
    login::build_login_window(
        app,
        id,
        WebviewUrl::External("about:blank".parse().unwrap()),
    )
}

async fn assert_cookie(window: &WebviewWindow, expected: Option<&str>) -> Result<(), String> {
    for _ in 0..20 {
        let cookies = window
            .cookies()
            .map_err(|_| "cookie_read_failed".to_string())?;
        let value = cookies
            .iter()
            .find(|cookie| cookie.name() == "SUB")
            .map(|cookie| cookie.value());
        if value == expected {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err("cookie isolation assertion failed".into())
}

async fn probe(app: &AppHandle) -> Result<(), String> {
    let first = open(app, 1001)?;
    first
        .set_cookie(
            Cookie::build(("SUB", "synthetic-expired"))
                .domain(".weibo.com")
                .path("/")
                .secure(true)
                .http_only(true)
                .build(),
        )
        .map_err(|_| "cookie_seed_failed".to_string())?;
    assert_cookie(&first, Some("synthetic-expired")).await?;
    let second = open(app, 1002)?;
    assert_cookie(&second, None).await?;
    second
        .set_cookie(
            Cookie::build(("SUB", "synthetic-new-account"))
                .domain(".weibo.com")
                .path("/")
                .secure(true)
                .http_only(true)
                .build(),
        )
        .map_err(|_| "cookie_seed_failed".to_string())?;
    assert_cookie(&second, Some("synthetic-new-account")).await?;
    assert_cookie(&first, Some("synthetic-expired")).await?;
    first.close().map_err(|_| "close_failed".to_string())?;
    second.close().map_err(|_| "close_failed".to_string())?;
    let third = open(app, 1003)?;
    assert_cookie(&third, None).await?;
    third.close().map_err(|_| "close_failed".to_string())?;
    println!("PASS: production login windows isolate simultaneous accounts and reopen without old SUB cookies");
    Ok(())
}

fn main() {
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "com.someblue.weibo-im.login-regression".into();
    let app = tauri::Builder::default()
        .setup(|app| {
            let app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let result = tokio::time::timeout(Duration::from_secs(20), probe(&app)).await;
                let success = matches!(result, Ok(Ok(())));
                if !success {
                    eprintln!("Native login isolation failed: {result:?}");
                }
                // Every window belongs to this isolated process; never touch the installed app.
                for (_, window) in app.webview_windows() {
                    let _ = window.close();
                }
                app.exit(if success { 0 } else { 1 });
            });
            Ok(())
        })
        .build(context)
        .expect("build native regression app");
    app.run(|_, event| {
        if let tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } = event
        {
            api.prevent_exit();
        }
    });
}

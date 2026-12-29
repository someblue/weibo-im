use serde::Serialize;
use std::sync::{
    atomic::{AtomicU16, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Error, Update, UpdaterBuilder, UpdaterExt};

#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Update>>);

#[derive(Serialize)]
pub struct Release {
    version: String,
    notes: Option<String>,
}

// GitHub redirects release assets to a different host. Observe every hop of
// this one client without retaining the URI or enabling any retries.
struct AnyHost;
impl PartialEq<&str> for AnyHost {
    fn eq(&self, _: &&str) -> bool {
        true
    }
}

#[derive(Debug, Serialize)]
struct Failure {
    last_completed: &'static str,
    failed_stage: &'static str,
    category: &'static str,
    http_status: Option<u16>,
}

impl Failure {
    fn new(
        last_completed: &'static str,
        failed_stage: &'static str,
        category: &'static str,
        http_status: Option<u16>,
    ) -> Self {
        Self {
            last_completed,
            failed_stage,
            category,
            http_status,
        }
    }

    fn classify(status: Option<u16>, error: Option<&Error>) -> Self {
        use std::error::Error as _;
        let category = match error {
            None => "outer_timeout",
            Some(Error::Reqwest(e)) if e.is_timeout() => "client_timeout",
            Some(Error::Reqwest(e)) if e.is_builder() => {
                return Self::new("configured", "build_request", "configuration", status)
            }
            // The plugin uses Response::json. Both a truncated transfer and
            // malformed JSON are decode errors, but only the latter reached serde.
            Some(Error::Reqwest(e))
                if e.source()
                    .is_some_and(|cause| cause.is::<serde_json::Error>()) =>
            {
                return Self::new("body", "parse_manifest", "json", status)
            }
            Some(Error::Serialization(_)) => {
                return Self::new("json", "parse_manifest", "schema", status)
            }
            Some(Error::TargetsNotFound(_) | Error::TargetNotFound(_)) => {
                return Self::new("manifest", "select_target", "platform", status)
            }
            Some(Error::ReleaseNotFound) => {
                return Self::new("headers", "check_status", "http_status", status)
            }
            Some(Error::Reqwest(_) | Error::Network(_)) => "network",
            Some(_) => "plugin",
        };
        match status {
            Some(200..=299) => Self::new("headers", "read_body", category, status),
            Some(300..=399) => Self::new("redirect", "wait_response", category, status),
            _ => Self::new("configured", "wait_response", category, status),
        }
    }

    fn record(&self, directory: &std::path::Path, elapsed: Duration) -> std::io::Result<()> {
        use std::io::Write;
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(directory.join("desktop.log"))?;
        let mut line = serde_json::json!({
            "event": "update_check_failed",
            "at_ms": SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis(),
            "elapsed_ms": elapsed.as_millis(),
            "failure": self,
        })
        .to_string();
        line.push('\n');
        file.write_all(line.as_bytes())
    }
}

async fn check(builder: UpdaterBuilder, limit: Duration) -> Result<Option<Update>, Failure> {
    let status = Arc::new(AtomicU16::new(0));
    let observer = Arc::downgrade(&status);
    let updater = builder
        .configure_client(move |client| {
            // The plugin reuses this callback for package downloads after check returns.
            let Some(status) = observer.upgrade() else {
                return client;
            };
            // The plugin discards unsuccessful status codes. This hook sees
            // headers before body collection. Always return success to avoid
            // replaying the request (including reqwest's protocol NACK retries).
            client.retry(
                updater_http::retry::for_host(AnyHost).classify_fn(move |reply| {
                    if let Some(code) = reply.status() {
                        status.store(code.as_u16(), Ordering::Relaxed);
                    }
                    reply.success()
                }),
            )
        })
        .build()
        .map_err(|_| Failure::new("started", "configure", "configuration", None))?;
    let result = tokio::time::timeout(limit, updater.check()).await;
    let status = std::num::NonZeroU16::new(status.load(Ordering::Relaxed)).map(|v| v.get());
    match result {
        Ok(Ok(update)) => Ok(update),
        Ok(Err(error)) => Err(Failure::classify(status, Some(&error))),
        Err(_) => Err(Failure::classify(status, None)),
    }
}

#[tauri::command]
pub async fn check_desktop_update(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
) -> Result<Option<Release>, String> {
    let started = Instant::now();
    let update = check(app.updater_builder(), Duration::from_secs(25))
        .await
        .map_err(|failure| {
            if let Ok(directory) = crate::desktop_log::current_directory(&app) {
                let _ = failure.record(&directory, started.elapsed());
            }
            match failure.category {
                "outer_timeout" | "client_timeout" => "check_timeout",
                "configuration" => "check_configuration",
                _ => "check_failed",
            }
        })?;
    let release = update.as_ref().map(|item| Release {
        version: item.version.clone(),
        notes: item.body.clone(),
    });
    *pending.0.lock().map_err(|_| "请重新检查更新")? = update;
    Ok(release)
}

#[tauri::command]
pub async fn install_desktop_update(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
    version: String,
) -> Result<(), String> {
    let update = {
        let mut slot = pending.0.lock().map_err(|_| "请重新检查更新")?;
        if slot.as_ref().map(|item| &item.version) != Some(&version) {
            return Err("请重新检查更新".into());
        }
        slot.take().ok_or("请重新检查更新")?
    };
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|_| "下载、签名校验或安装失败，请重新检查更新")?;
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        if let Some(sounds) = app.try_state::<crate::message_sound::Sounds>() {
            sounds.close();
            let handle = app.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                handle.state::<crate::message_sound::Sounds>().drain();
            })
            .await;
        }
    }
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::test::{mock_builder, mock_context, noop_assets};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    const MANIFEST: &str =
        r#"{"version":"0.0.0","url":"https://example.invalid/private","signature":"secret"}"#;

    async fn probe(
        status: u16,
        body: &str,
        missing: usize,
        stall: bool,
    ) -> Result<Option<Update>, Failure> {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut context = mock_context(noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            serde_json::json!({
                "pubkey": "test",
                "dangerousInsecureTransportProtocol": true,
                "endpoints": [format!("http://{}/?token=secret", listener.local_addr().unwrap())],
            }),
        );
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        async fn receive(listener: &TcpListener) -> tokio::net::TcpStream {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(stream.read_u8().await.unwrap());
            }
            stream
        }
        let server = async {
            let mut stream = receive(&listener).await;
            if !stall {
                stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: /asset\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
                drop(stream);
                stream = receive(&listener).await;
            }
            if status != 0 {
                let reply = format!(
                    "HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nX-Test: secret\r\nConnection: close\r\n\r\n{body}",
                    body.len() + missing
                );
                stream.write_all(reply.as_bytes()).await.unwrap();
            }
            if !stall {
                drop(stream);
            }
            std::future::pending::<()>().await;
        };
        let limit = if stall {
            Duration::from_millis(500)
        } else {
            Duration::from_secs(5)
        };
        tokio::select! {
            () = server => unreachable!(),
            result = check(app.updater_builder().no_proxy(), limit) => result,
        }
    }

    #[tokio::test]
    async fn same_manifest_preserves_status_and_distinguishes_body_from_json() {
        assert!(matches!(probe(200, MANIFEST, 0, false).await, Ok(None)));
        let truncated = &MANIFEST[..MANIFEST.len() - 1];
        for (status, body, missing, last, stage, category) in [
            (503, MANIFEST, 0, "headers", "check_status", "http_status"),
            (200, truncated, 1, "headers", "read_body", "network"),
            (200, truncated, 0, "body", "parse_manifest", "json"),
            (
                200,
                r#"{"version":"secret"}"#,
                0,
                "json",
                "parse_manifest",
                "schema",
            ),
        ] {
            let failure = probe(status, body, missing, false).await.err().unwrap();
            assert_eq!(failure.http_status, Some(status));
            assert_eq!(
                (
                    failure.last_completed,
                    failure.failed_stage,
                    failure.category
                ),
                (last, stage, category)
            );
        }
    }

    #[tokio::test]
    async fn deadline_before_headers_and_before_last_byte() {
        let before = probe(0, "", 0, true).await.err().unwrap();
        assert_eq!(
            (before.http_status, before.failed_stage, before.category),
            (None, "wait_response", "outer_timeout")
        );
        let after = probe(200, &MANIFEST[..MANIFEST.len() - 1], 1, true)
            .await
            .err()
            .unwrap();
        assert_eq!(
            (after.http_status, after.failed_stage, after.category),
            (Some(200), "read_body", "outer_timeout")
        );
    }

    #[tokio::test]
    async fn one_sanitized_record_without_url_headers_body_or_raw_error() {
        let failure = probe(200, "secret", 0, false).await.err().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("desktop.log");
        std::fs::File::create(&path).unwrap();
        failure
            .record(dir.path(), Duration::from_millis(42))
            .unwrap();
        let line = std::fs::read_to_string(path).unwrap();
        assert_eq!(line.lines().count(), 1);
        let log: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert!(log["at_ms"].is_u64());
        assert_eq!(
            log,
            serde_json::json!({
                "event":"update_check_failed","at_ms":log["at_ms"],"elapsed_ms":42,
                "failure":{"last_completed":"body","failed_stage":"parse_manifest","category":"json","http_status":200}
            })
        );
    }
}

use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::Manager;

use crate::login_env;

pub const PORT: u16 = 43183;

fn lock_startup(data: &Path) -> std::io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(data.join("startup.lock"))?;
    fs2::FileExt::try_lock_exclusive(&file).map_err(|error| {
        if error.raw_os_error() == fs2::lock_contended_error().raw_os_error() {
            std::io::Error::new(
                std::io::ErrorKind::AddrInUse,
                "another desktop instance is starting",
            )
        } else {
            error
        }
    })?;
    Ok(file)
}

pub struct DesktopRuntime {
    child: Mutex<Child>,
    drained: Mutex<std::sync::mpsc::Receiver<()>>,
    pub desktop_key: String,
    pub support_key: String,
    pub url: tauri::Url,
}

impl DesktopRuntime {
    pub fn start(app: &tauri::AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        let data = app.path().app_data_dir()?;
        fs::create_dir_all(&data)?;
        // A relocated profile is valid. Only the startup lock and application
        // data are required here. Optional diagnostics start after reservation.
        // Serialize the gap between releasing the port reservation and Node taking it.
        // Keep the lock file in place so all launches lock the same inode.
        let _startup_lock = lock_startup(&data)?;
        let address = format!("127.0.0.1:{PORT}");
        // A duplicate or port conflict must not rotate the running owner's log.
        let reservation = TcpListener::bind(&address)?;
        let result = Self::launch(app, &data, reservation, &address);
        if result.is_err() {
            crate::desktop_log::record(app, crate::desktop_log::Event::StartupFailed);
        }
        result
    }

    fn launch(
        app: &tauri::AppHandle,
        data: &Path,
        reservation: TcpListener,
        address: &str,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let runtime = app.path().resource_dir()?.join("runtime");
        let manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(runtime.join("manifest.json"))?)?;
        let log =
            crate::desktop_log::Log::open(data, manifest["revision"].as_str().unwrap_or("")).ok();
        if let Some(writer) = &log {
            app.manage(writer.clone());
        }
        #[cfg(unix)]
        let captured = login_env::capture(&login_env::login_shell(), login_env::CAPTURE_TIMEOUT);
        #[cfg(windows)]
        let captured = login_env::CapturedEnvironment {
            variables: Default::default(),
            source: "Windows process environment".into(),
        };
        if captured.source.starts_with("fixed PATH") {
            crate::desktop_log::record(app, crate::desktop_log::Event::EnvironmentFallback);
        }
        drop(reservation);
        let mut command =
            Command::new(runtime.join(if cfg!(windows) { "node.exe" } else { "node" }));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        command.arg(runtime.join("launcher.cjs")).current_dir(data);
        login_env::apply(
            &mut command,
            &captured.variables,
            &[
                ("NODE_ENV", OsString::from("production")),
                ("HOSTNAME", OsString::from("127.0.0.1")),
                (
                    "WEIBO_APP_VERSION",
                    OsString::from(app.package_info().version.to_string()),
                ),
                ("PORT", OsString::from(PORT.to_string())),
                (
                    "WEIBO_SESSION_FILE",
                    data.join("weibo-session.json").into_os_string(),
                ),
                (
                    "WEIBO_DESKTOP_PARENT_PID",
                    OsString::from(std::process::id().to_string()),
                ),
                ("WEIBO_IM_DATA_DIR", data.as_os_str().to_owned()),
            ],
        );
        #[cfg(windows)]
        command.env(
            "WEIBO_NATIVE_ARCH",
            crate::windows_desktop::native_architecture(),
        );
        if let Ok(downloads) = app.path().download_dir() {
            command.env("WEIBO_DESKTOP_DOWNLOAD_DIR", downloads);
        }
        let desktop_key = uuid::Uuid::new_v4().to_string();
        command.env("WEIBO_DESKTOP_KEY", &desktop_key);
        let support_key = uuid::Uuid::new_v4().to_string();
        command.env("WEIBO_SHELL_KEY", &support_key);
        let mut child = command
            .env("WEIBO_DESKTOP_CONTROL_PIPE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let (tx, rx) = std::sync::mpsc::channel();
        let streams: [Box<dyn Read + Send>; 2] = [
            Box::new(child.stdout.take().unwrap()),
            Box::new(child.stderr.take().unwrap()),
        ];
        for stream in streams {
            let writer = log.clone();
            let done = tx.clone();
            thread::spawn(move || {
                crate::desktop_log::drain(stream, writer);
                let _ = done.send(());
            });
        }
        drop(tx);
        let service = Self {
            desktop_key,
            support_key,
            child: Mutex::new(child),
            drained: Mutex::new(rx),
            url: format!("http://{address}/").parse()?,
        };
        let deadline = Instant::now() + Duration::from_secs(30);
        while Instant::now() < deadline {
            if service.child.lock().unwrap().try_wait()?.is_some() {
                return Err("Desktop server exited before readiness; check desktop.log".into());
            }
            if let Ok(mut stream) =
                TcpStream::connect_timeout(&address.parse()?, Duration::from_millis(200))
            {
                stream.set_read_timeout(Some(Duration::from_millis(500)))?;
                stream.set_write_timeout(Some(Duration::from_millis(500)))?;
                let request = format!("GET /api/desktop/health HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n");
                let mut response = String::new();
                if stream.write_all(request.as_bytes()).is_ok()
                    && stream.read_to_string(&mut response).is_ok()
                    && response.starts_with("HTTP/1.1 200")
                    && response.contains(manifest["buildId"].as_str().ok_or("Missing build ID")?)
                {
                    fs::write(
                        data.join("runtime.json"),
                        serde_json::to_vec_pretty(&serde_json::json!({
                          "port": PORT, "parentPid": std::process::id(),
                          "serverPid": service.child.lock().unwrap().id(), "buildId": manifest["buildId"],
                          "revision": manifest["revision"]
                        }))?,
                    )?;
                    crate::desktop_log::record(app, crate::desktop_log::Event::ServiceReady);
                    return Ok(service);
                }
            }
            thread::sleep(Duration::from_millis(100));
        }
        Err("Desktop server readiness timed out; check desktop.log".into())
    }

    pub fn alive(&self) -> bool {
        self.child
            .lock()
            .is_ok_and(|mut child| matches!(child.try_wait(), Ok(None)))
    }

    pub fn stop(&self) {
        if let Ok(mut child) = self.child.lock() {
            // Windows kill() bypasses Node exit hooks. EOF asks the private child to close
            // SQLite first. Keep a bounded fallback for a stalled server or failed startup.
            if let Some(input) = child.stdin.take() {
                drop(input);
                let deadline = Instant::now() + Duration::from_secs(2);
                while Instant::now() < deadline && matches!(child.try_wait(), Ok(None)) {
                    thread::sleep(Duration::from_millis(20));
                }
            }
            if !matches!(child.try_wait(), Ok(Some(_))) {
                let _ = child.kill();
                let _ = child.wait();
            }
            if let Ok(rx) = self.drained.lock() {
                for _ in 0..2 {
                    if rx.recv_timeout(Duration::from_millis(150)).is_err() {
                        break;
                    }
                }
            }
        }
    }
}

impl Drop for DesktopRuntime {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concurrent_startup_is_rejected_until_the_first_launch_finishes() {
        let dir = tempfile::tempdir().unwrap();
        let first = lock_startup(dir.path()).unwrap();
        assert_eq!(
            lock_startup(dir.path()).unwrap_err().kind(),
            std::io::ErrorKind::AddrInUse
        );
        drop(first);
        assert!(lock_startup(dir.path()).is_ok());
    }
}

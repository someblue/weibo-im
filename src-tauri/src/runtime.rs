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

fn open_desktop_log(data: &Path) -> std::io::Result<File> {
    let path = data.join("desktop.log");
    OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(&path)?;
    OpenOptions::new().create(true).append(true).open(path)
}

pub struct DesktopRuntime {
    child: Mutex<Child>,
    pub url: tauri::Url,
}

impl DesktopRuntime {
    pub fn start(app: &tauri::AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        let data = app.path().app_data_dir()?;
        fs::create_dir_all(&data)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&data, fs::Permissions::from_mode(0o700))?;
        }
        // Serialize the gap between releasing the port reservation and Node taking it.
        // Keep the lock file in place so all launches lock the same inode.
        let _startup_lock = lock_startup(&data)?;
        let address = format!("127.0.0.1:{PORT}");
        let reservation = TcpListener::bind(&address)?;
        let runtime = app.path().resource_dir()?.join("runtime");
        let mut log = open_desktop_log(&data)?;
        let manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(runtime.join("manifest.json"))?)?;
        #[cfg(unix)]
        let captured = login_env::capture(&login_env::login_shell(), login_env::CAPTURE_TIMEOUT);
        #[cfg(windows)]
        let captured = login_env::CapturedEnvironment {
            variables: Default::default(),
            source: "Windows process environment".into(),
        };
        // Only the provenance and the count are logged; the variables themselves stay private.
        writeln!(
            log,
            "Login environment: {} ({} variables)",
            captured.source,
            captured.variables.len()
        )?;
        drop(reservation);
        let mut command =
            Command::new(runtime.join(if cfg!(windows) { "node.exe" } else { "node" }));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        command.arg(runtime.join("launcher.cjs")).current_dir(&data);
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
                ("WEIBO_IM_DATA_DIR", data.clone().into_os_string()),
            ],
        );
        let child = command
            .stdin(Stdio::null())
            .stdout(log.try_clone()?)
            .stderr(log)
            .spawn()?;
        let service = Self {
            child: Mutex::new(child),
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
                    return Ok(service);
                }
            }
            thread::sleep(Duration::from_millis(100));
        }
        Err("Desktop server readiness timed out; check desktop.log".into())
    }

    pub fn stop(&self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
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

    #[test]
    fn desktop_log_truncates_previous_run_and_preserves_interleaved_writes() {
        let directory = std::env::temp_dir().join(format!(
            "weibo-runtime-log-interleaved-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("desktop.log"), "previous run\n").unwrap();

        let mut runtime_writer = open_desktop_log(&directory).unwrap();
        writeln!(runtime_writer, "startup").unwrap();
        runtime_writer.flush().unwrap();

        let mut diagnostic_writer = OpenOptions::new()
            .create(true)
            .append(true)
            .open(directory.join("desktop.log"))
            .unwrap();
        writeln!(diagnostic_writer, "diagnostic").unwrap();
        diagnostic_writer.flush().unwrap();

        writeln!(runtime_writer, "runtime").unwrap();
        runtime_writer.flush().unwrap();

        assert_eq!(
            fs::read_to_string(directory.join("desktop.log")).unwrap(),
            "startup\ndiagnostic\nruntime\n"
        );

        let _ = fs::remove_dir_all(directory);
    }
}

use std::{
  fs::{self, OpenOptions},
  io::{Read, Write},
  net::{TcpListener, TcpStream},
  process::{Child, Command, Stdio},
  sync::Mutex,
  thread,
  time::{Duration, Instant},
};
use tauri::Manager;

pub struct DesktopRuntime {
  child: Mutex<Child>,
  pub url: tauri::Url,
}

impl DesktopRuntime {
  pub fn start(app: &tauri::AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
    let runtime = app.path().resource_dir()?.join("runtime");
    let data = app.path().app_data_dir()?;
    fs::create_dir_all(&data)?;
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      fs::set_permissions(&data, fs::Permissions::from_mode(0o700))?;
    }
    let log = OpenOptions::new().create(true).truncate(true).write(true).open(data.join("desktop.log"))?;
    let port = 43183;
    let address = format!("127.0.0.1:{port}");
    let reservation = TcpListener::bind(&address)?;
    let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    let manifest: serde_json::Value = serde_json::from_slice(&fs::read(runtime.join("manifest.json"))?)?;
    drop(reservation);
    let child = Command::new(runtime.join("node"))
      .arg(runtime.join("launcher.cjs"))
      .current_dir(&data)
      .env_clear()
      .env("HOME", std::env::var("HOME")?)
      .env("TMPDIR", std::env::temp_dir())
      .env("WEIBO_DESKTOP_TOKEN", &token)
      .env("WEIBO_DESKTOP_PARENT_PID", std::process::id().to_string())
      .env("WEIBO_SESSION_FILE", data.join("weibo-session.json"))
      .stdin(Stdio::null())
      .stdout(log.try_clone()?)
      .stderr(log)
      .spawn()?;
    let service = Self {
      child: Mutex::new(child),
      url: format!("http://{address}/desktop-start?token={token}").parse()?,
    };
    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
      if service.child.lock().unwrap().try_wait()?.is_some() {
        return Err("Desktop server exited before readiness; check desktop.log".into());
      }
      if let Ok(mut stream) = TcpStream::connect_timeout(&address.parse()?, Duration::from_millis(200)) {
        stream.set_read_timeout(Some(Duration::from_millis(500)))?;
        stream.set_write_timeout(Some(Duration::from_millis(500)))?;
        let request = format!("GET /api/desktop/health HTTP/1.1\r\nHost: {address}\r\nx-weibo-desktop-token: {token}\r\nConnection: close\r\n\r\n");
        let mut response = String::new();
        if stream.write_all(request.as_bytes()).is_ok() && stream.read_to_string(&mut response).is_ok()
          && response.starts_with("HTTP/1.1 200")
          && response.contains(manifest["buildId"].as_str().ok_or("Missing build ID")?) {
          fs::write(data.join("runtime.json"), serde_json::to_vec_pretty(&serde_json::json!({
            "port": port, "parentPid": std::process::id(),
            "serverPid": service.child.lock().unwrap().id(), "buildId": manifest["buildId"],
            "revision": manifest["revision"]
          }))?)?;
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

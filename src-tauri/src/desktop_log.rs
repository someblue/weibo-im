//! The only owner of the desktop log. Child output is untrusted, even on stdout.
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

const CURRENT: &str = "desktop.log";
const PREVIOUS: &str = "desktop.previous.log";
const MAX_FILE: u64 = 2 * 1024 * 1024;
const MAX_LINE: usize = 1024;
const MAX_INPUT: usize = 8192;
const MAX_TAIL: usize = 32768;
const MAX_LINES: usize = 200;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "event", deny_unknown_fields)]
pub enum Event {
    Startup {
        version: String,
        os: String,
        arch: String,
        build: String,
    },
    StartupFailed,
    WindowFailed,
    EnvironmentFallback,
    ServiceReady,
    OutputSuppressed {
        count: u16,
    },
    WeiboLogin {
        interactive: bool,
        phase: LoginPhase,
    },
    NotificationDelivery {
        result: crate::notification_diagnostics::NotificationDiagnosticResult,
        elapsed_ms: u16,
    },
    UpdateCheckFailed {
        elapsed_ms: u32,
        failure: crate::update::Failure,
    },
    Server {
        diagnostic: ServerEvent,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoginPhase {
    Rejected,
    Unavailable,
    VerifiedAndSaved,
    LoggedOut,
    LogoutFailed,
    Timeout,
    Cancelled,
    LoginRequired,
    SaveFailed,
    CloseFailed,
    Failed,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "event", deny_unknown_fields)]
pub enum ServerEvent {
    AgentExited {},
    TemplateMissing {},
    EnvironmentFallback {},
    QuoteSaveFailed {},
    BackupFailed {
        exporting: bool,
        code: BackupCode,
    },
    UpstreamDown {
        kind: Channel,
        code: FailureCode,
    },
    UpstreamUp {
        kind: Channel,
        #[serde(rename = "failedAttempts")]
        attempts: u16,
        #[serde(rename = "downForSeconds")]
        seconds: u32,
    },
    UpstreamStillDown {
        kind: Channel,
        code: FailureCode,
        #[serde(rename = "failedAttempts")]
        attempts: u16,
        #[serde(rename = "downForSeconds")]
        seconds: u32,
    },
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Channel {
    Messages,
    Contacts,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum FailureCode {
    SessionExpired,
    SessionMissing,
    Network,
    Timeout,
    Protocol,
    Other,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BackupCode {
    InvalidField,
    Full,
    Denied,
    Failed,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    format: u8,
    at_ms: u64,
    entry: Event,
}

fn sensitive(text: &str) -> bool {
    static CHECK: OnceLock<Regex> = OnceLock::new();
    CHECK.get_or_init(|| Regex::new(r"(?i)cookie|authorization|bearer|\bsubp?\b|xsrf|token|password|secret|api[_-]?key|private key|sk-|gh[pousr]_|eyJ[A-Za-z0-9_-]+\.|[?&]|%[a-f0-9]{2}|[/\\]").unwrap()).is_match(text)
}

fn valid(record: &Record) -> bool {
    if record.format != 1 || record.at_ms > 9_999_999_999_999 {
        return false;
    }
    match &record.entry {
        Event::Startup {
            version,
            os,
            arch,
            build,
        } => {
            version == env!("CARGO_PKG_VERSION")
                && os == std::env::consts::OS
                && arch == std::env::consts::ARCH
                && (build == "dev"
                    || build.len() == 7 && build.bytes().all(|c| c.is_ascii_hexdigit()))
        }
        Event::NotificationDelivery { elapsed_ms, .. } => *elapsed_ms <= 60000,
        Event::UpdateCheckFailed { failure, .. } => failure.valid(),
        Event::Server {
            diagnostic:
                ServerEvent::UpstreamUp { seconds, .. } | ServerEvent::UpstreamStillDown { seconds, .. },
        } => *seconds <= 31_536_000,
        _ => true,
    }
}

fn clean(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    !text.is_empty()
        && text.ends_with('\n')
        && !sensitive(text)
        && text.split_terminator('\n').all(|line| {
            if line.len() >= MAX_LINE {
                return false;
            }
            let Ok(record) = serde_json::from_str::<Record>(line) else {
                return false;
            };
            valid(&record) && serde_json::to_string(&record).as_deref().ok() == Some(line)
        })
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid diagnostic file")
}

#[cfg(windows)]
fn file_id(file: &File) -> io::Result<(u32, u32, u32)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.nNumberOfLinks != 1 || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(invalid());
    }
    Ok((
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

#[cfg(windows)]
fn path_file_id(path: &Path) -> io::Result<(u32, u32, u32)> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
    };
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    file_id(&file)
}

fn checked(path: &Path, directory: bool) -> io::Result<fs::Metadata> {
    let meta = path.symlink_metadata()?;
    if !(if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    }) {
        return Err(invalid());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if !directory && meta.nlink() != 1 {
            return Err(invalid());
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(invalid());
        }
        if !directory {
            path_file_id(path)?;
        }
    }
    Ok(meta)
}

#[cfg(unix)]
fn private(path: &Path, directory: bool) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(
        path,
        fs::Permissions::from_mode(if directory { 0o700 } else { 0o600 }),
    )
}

#[cfg(windows)]
fn private(path: &Path, _directory: bool) -> io::Result<()> {
    windows_acl(path, "D:P(A;;FA;;;OW)")
}

#[cfg(windows)]
fn windows_acl(path: &Path, sddl: &str) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::{
            Authorization::{
                ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
            },
            SetFileSecurityW, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION,
        },
    };
    let name: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    // Protected DACL, full control only for the owner. Apply before the first byte.
    let acl: Vec<_> = sddl.encode_utf16().chain([0]).collect();
    let mut descriptor = std::ptr::null_mut();
    unsafe {
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            acl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            std::ptr::null_mut(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let ok = SetFileSecurityW(
            name.as_ptr(),
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            descriptor,
        );
        let result = if ok == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        };
        LocalFree(descriptor);
        result
    }
}

fn quarantine(dir: &Path, path: &Path) -> io::Result<()> {
    let legacy = dir.join("legacy-logs");
    if !legacy.try_exists()? {
        fs::create_dir(&legacy)?
    }
    checked(&legacy, true)?;
    private(&legacy, true)?;
    private(path, false)?;
    fs::rename(path, legacy.join(uuid::Uuid::new_v4().to_string()))
}

fn prepare_directory(dir: &Path) -> io::Result<()> {
    checked(dir, true)?;
    // Preserve the host's existing Windows profile DACL. A writable profile
    // need not grant WRITE_DAC. Only the log files and legacy directory get a DACL.
    #[cfg(unix)]
    private(dir, true)?;
    Ok(())
}

fn rotate(dir: &Path) -> io::Result<File> {
    prepare_directory(dir)?;
    // Never follow links below the profile, even for an existing quarantine.
    let legacy = dir.join("legacy-logs");
    match checked(&legacy, true) {
        Ok(_) => {
            for entry in fs::read_dir(&legacy)? {
                checked(&entry?.path(), false)?;
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    for name in [PREVIOUS, CURRENT] {
        let path = dir.join(name);
        let meta = match checked(&path, false) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            other => other?,
        };
        private(&path, false)?;
        if meta.len() > MAX_FILE || !clean(&fs::read(&path)?) {
            quarantine(dir, &path)?;
        } else if name == CURRENT {
            fs::rename(path, dir.join(PREVIOUS))?;
        }
    }
    let path = dir.join(CURRENT);
    let mut opts = OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let file = opts.read(true).append(true).create_new(true).open(&path)?;
    private(&path, false)?;
    Ok(file)
}

struct Writer {
    dir: PathBuf,
    file: Option<File>,
    size: u64,
    build: String,
}
impl Writer {
    fn header(&mut self) -> io::Result<()> {
        self.append(Event::Startup {
            version: env!("CARGO_PKG_VERSION").into(),
            os: std::env::consts::OS.into(),
            arch: std::env::consts::ARCH.into(),
            build: self.build.clone(),
        })
    }

    fn verify(&self) -> io::Result<()> {
        checked(&self.dir, true)?;
        let path = self.dir.join(CURRENT);
        let file = self.file.as_ref().ok_or_else(invalid)?;
        #[cfg(windows)]
        if path_file_id(&path)? != file_id(file)? {
            return Err(invalid());
        }
        #[cfg(windows)]
        let meta = path.symlink_metadata()?;
        #[cfg(unix)]
        let meta = checked(&path, false)?;
        let opened = file.metadata()?;
        if meta.len() != self.size || opened.len() != self.size {
            return Err(invalid());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if (meta.dev(), meta.ino()) != (opened.dev(), opened.ino()) {
                return Err(invalid());
            }
        }
        Ok(())
    }

    fn append(&mut self, entry: Event) -> io::Result<()> {
        let record = Record {
            format: 1,
            at_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            entry,
        };
        let mut line = serde_json::to_string(&record)?;
        line.push('\n');
        if !valid(&record) || line.len() > MAX_LINE || sensitive(&line) {
            // Bad input cannot invalidate an otherwise clean file.
            return Ok(());
        }
        self.verify()?;
        if self.size + line.len() as u64 > MAX_FILE {
            self.file.take();
            self.file = Some(rotate(&self.dir)?);
            self.size = 0;
            self.header()?;
        }
        self.file
            .as_mut()
            .ok_or_else(invalid)?
            .write_all(line.as_bytes())?;
        self.size += line.len() as u64;
        Ok(())
    }

    fn tail(&mut self) -> io::Result<String> {
        self.verify()?;
        let file = self.file.as_mut().ok_or_else(invalid)?;
        file.flush()?;
        let n = (self.size as usize).min(MAX_TAIL + 1);
        file.seek(SeekFrom::End(-(n as i64)))?;
        let mut bytes = vec![0; n];
        file.read_exact(&mut bytes)?;
        let mut start = if n > MAX_TAIL {
            bytes.iter().position(|&b| b == b'\n').ok_or_else(invalid)? + 1
        } else {
            0
        };
        if let Some((i, _)) = bytes
            .iter()
            .enumerate()
            .rev()
            .filter(|(_, b)| **b == b'\n')
            .nth(MAX_LINES)
        {
            start = start.max(i + 1)
        }
        let tail = &bytes[start..];
        if !clean(tail) {
            return Err(invalid());
        }
        String::from_utf8(tail.to_vec()).map_err(|_| invalid())
    }
}

#[derive(Clone)]
pub struct Log(Arc<Mutex<Writer>>);
impl Log {
    pub fn open(dir: &Path, revision: &str) -> io::Result<Self> {
        let build = if revision.len() == 40 && revision.bytes().all(|c| c.is_ascii_hexdigit()) {
            &revision[..7]
        } else {
            "dev"
        };
        // Resolve only the user-selected profile root. Pin the destination
        // for rotation, tail reads and reveal, never canonicalize a log entry.
        let dir = dir.canonicalize()?;
        let mut writer = Writer {
            file: Some(rotate(&dir)?),
            dir,
            size: 0,
            build: build.into(),
        };
        writer.header()?;
        Ok(Self(Arc::new(Mutex::new(writer))))
    }

    fn access<T>(&self, f: impl FnOnce(&mut Writer) -> io::Result<T>) -> Result<T, &'static str> {
        let mut w = self.0.lock().map_err(|_| "missing")?;
        if w.file.is_none() {
            return Err("missing");
        }
        f(&mut w).map_err(|_| {
            w.file.take();
            let path = w.dir.join(CURRENT);
            if checked(&w.dir, true).is_ok() && checked(&path, false).is_ok() {
                let _ = quarantine(&w.dir, &path);
            }
            "missing"
        })
    }
    pub fn record(&self, event: Event) -> Result<(), &'static str> {
        self.access(|w| w.append(event))
    }
    pub fn tail(&self) -> Result<String, &'static str> {
        self.access(Writer::tail)
    }
}
pub fn get(app: &tauri::AppHandle) -> Result<Log, &'static str> {
    app.try_state::<Log>()
        .map(|state| state.inner().clone())
        .ok_or("missing")
}
pub fn current_path(app: &tauri::AppHandle) -> Result<PathBuf, &'static str> {
    get(app)?.access(|w| {
        w.verify()?;
        Ok(w.dir.join(CURRENT))
    })
}
pub fn record(app: &tauri::AppHandle, event: Event) {
    if let Ok(log) = get(app) {
        let _ = log.record(event);
    }
}

pub fn assert_shareable(text: &str) -> bool {
    text.len() <= MAX_TAIL && text.lines().count() <= MAX_LINES && clean(text.as_bytes())
}

// Never retain an overlong prefix or interpret its suffix as another record.
pub fn drain(mut stream: impl Read, log: Option<Log>) {
    let mut chunk = [0; 4096];
    let mut line = Vec::with_capacity(MAX_INPUT);
    let mut oversized = false;
    let mut dropped = 0u16;
    loop {
        let n = match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        let Some(log) = &log else { continue };
        for &byte in &chunk[..n] {
            if byte != b'\n' {
                if line.len() < MAX_INPUT {
                    line.push(byte)
                } else {
                    oversized = true
                }
                continue;
            }
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            let event = if oversized {
                None
            } else {
                line.strip_prefix(b"IM1 ")
                    .and_then(|raw| serde_json::from_slice::<ServerEvent>(raw).ok())
            };
            if let Some(diagnostic) = event {
                let _ = log.record(Event::Server { diagnostic });
            } else {
                dropped = dropped.saturating_add(1);
                if dropped.is_power_of_two() {
                    let _ = log.record(Event::OutputSuppressed { count: dropped });
                }
            }
            line.clear();
            oversized = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn rejected_events_do_not_disable_the_writer() {
        let dir = tempfile::tempdir().unwrap();
        let log = Log::open(dir.path(), "").unwrap();
        drain(
            Cursor::new(concat!(
                r#"IM1 {"event":"upstream_up","kind":"messages","failedAttempts":1,"downForSeconds":4294967295}"#,
                "\n",
                r#"IM1 {"event":"agent_exited","body":"private"}"#,
                "\n",
                r#"IM1 {"event":"template_missing"}"#,
                "\n"
            )),
            Some(log.clone()),
        );
        let tail = log.tail().unwrap();
        assert!(tail.contains("startup") && tail.contains("template_missing"));
        assert!(!tail.contains("upstream_up") && !tail.contains("agent_exited"));
        assert!(!dir.path().join("legacy-logs").exists());
    }

    #[test]
    fn both_pipes_are_untrusted_and_old_logs_are_isolated() {
        let dir = tempfile::tempdir().unwrap();
        for name in [CURRENT, PREVIOUS] {
            fs::write(dir.path().join(name), "legacy secret").unwrap();
        }
        let log = Log::open(dir.path(), "").unwrap();
        assert_eq!(
            fs::read_dir(dir.path().join("legacy-logs"))
                .unwrap()
                .count(),
            2
        );
        let input=format!("{}Cookie: SUB=secret; SUBP=secret\r\nNext GET /?token=secret\n/Users/name/中文私信\nC:\\Users\\name\\Agent\nAuthorization: Bearer secret\nIM1 {{\"event\":\"upstream_down\",\"kind\":\"contacts\",\"code\":\"secret\"}}\nIM1 {{\"event\":\"backup_failed\",\"exporting\":true,\"code\":\"failed\",\"uid\":123456}}\nIM1 {{\"event\":\"upstream_down\",\"kind\":\"messages\",\"code\":\"TIMEOUT\"}}\r\n{}IM1 {{\"event\":\"agent_exited\"}}\nIM1 {{\"event\":\"template_missing\"}}", " ".repeat(4093),"a".repeat(MAX_INPUT+1));
        std::thread::scope(|scope| {
            for _ in 0..2 {
                scope.spawn(|| drain(Cursor::new(input.as_bytes()), Some(log.clone())));
            }
        });
        assert_eq!(log.tail().unwrap().matches("upstream_down").count(), 2);
        drop(log);
        let writer = Log::open(dir.path(), "").unwrap();
        assert!(!writer.tail().unwrap().contains("upstream_down"));
        for name in [CURRENT, PREVIOUS] {
            let text = fs::read_to_string(dir.path().join(name)).unwrap();
            assert!(clean(text.as_bytes()));
            for forbidden in [
                "secret",
                "Users",
                "name",
                "123456",
                "中文",
                "agent_exited",
                "template_missing",
                "backup_failed",
            ] {
                assert!(!text.contains(forbidden));
            }
        }
    }

    #[test]
    fn bounded_complete_tail_matches_exact_file_suffix_and_rotates() {
        let dir = tempfile::tempdir().unwrap();
        let log = Log::open(dir.path(), "").unwrap();
        for _ in 0..211 {
            log.record(Event::WindowFailed).unwrap();
        }
        let tail = log.tail().unwrap();
        assert_eq!(tail.lines().count(), MAX_LINES);
        for _ in 0..13500 {
            log.record(Event::Server {
                diagnostic: ServerEvent::UpstreamStillDown {
                    kind: Channel::Messages,
                    code: FailureCode::SessionExpired,
                    attempts: 65535,
                    seconds: 31536000,
                },
            })
            .unwrap();
        }
        for name in [CURRENT, PREVIOUS] {
            assert!(fs::metadata(dir.path().join(name)).unwrap().len() <= MAX_FILE);
        }
        let text = fs::read_to_string(dir.path().join(CURRENT)).unwrap();
        let tail = log.tail().unwrap();
        assert!(text.ends_with(&tail) && assert_shareable(&tail));
        assert!(tail.len() > MAX_TAIL - MAX_LINE && tail.lines().count() < MAX_LINES);
        assert!(!assert_shareable(&(tail + "Cookie: SUB=value\n")));
    }

    #[cfg(windows)]
    #[test]
    fn parent_without_write_dac_still_allows_startup_and_logging() {
        let dir = tempfile::tempdir().unwrap();
        windows_acl(dir.path(), "D:P(D;;WD;;;OW)(A;;FA;;;OW)").unwrap();
        assert!(private(dir.path(), true).is_err());
        prepare_directory(dir.path()).unwrap();
        let log = Log::open(dir.path(), "").unwrap();
        assert!(log.tail().unwrap().contains("startup"));
    }

    #[test]
    fn rejects_hard_links_and_same_length_file_substitution() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("unrelated");
        let current = dir.path().join(CURRENT);
        fs::write(&source, "data").unwrap();
        fs::hard_link(&source, &current).unwrap();
        assert!(Log::open(dir.path(), "").is_err());
        assert_eq!(fs::read_to_string(source).unwrap(), "data");
        fs::remove_file(&current).unwrap();
        let log = Log::open(dir.path(), "").unwrap();
        fs::rename(&current, dir.path().join("moved")).unwrap();
        fs::copy(dir.path().join("moved"), &current).unwrap();
        assert!(log.tail().is_err());
    }

    #[test]
    fn tampering_disables_snapshot_and_quarantines() {
        let dir = tempfile::tempdir().unwrap();
        let log = Log::open(dir.path(), "").unwrap();
        fs::write(dir.path().join(CURRENT), "中文私信").unwrap();
        assert!(log.tail().is_err());
        assert!(!dir.path().join(CURRENT).exists());
    }

    fn link_directory(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .unwrap()
            .status
            .success());
    }

    #[test]
    fn relocated_profile_is_resolved_once_and_rotates_inside_its_target() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("real profile");
        let profile = root.path().join("relocated");
        fs::create_dir(&target).unwrap();
        link_directory(&target, &profile);
        for name in [CURRENT, PREVIOUS] {
            fs::write(target.join(name), "old log").unwrap();
        }
        let log = Log::open(&profile, "").unwrap();
        log.record(Event::ServiceReady).unwrap();
        let tail = log.tail().unwrap();
        assert!(tail.contains("service_ready") && !tail.contains("old log"));
        assert_eq!(fs::read_dir(target.join("legacy-logs")).unwrap().count(), 2);
        assert_eq!(log.0.lock().unwrap().dir, target.canonicalize().unwrap());
        drop(log);
        let reopened = Log::open(&profile, "").unwrap();
        assert_eq!(fs::read_to_string(target.join(PREVIOUS)).unwrap(), tail);
        assert!(!reopened.tail().unwrap().contains("service_ready"));
    }

    #[test]
    fn inner_links_disable_only_diagnostics_without_touching_the_target() {
        for name in [CURRENT, PREVIOUS, "legacy-logs"] {
            let root = tempfile::tempdir().unwrap();
            let target = root.path().join("sibling");
            fs::create_dir(&target).unwrap();
            fs::write(target.join("untouched"), "private").unwrap();
            link_directory(&target, &root.path().join(name));
            let log = Log::open(root.path(), "").ok();
            assert!(log.is_none());
            drain(Cursor::new(b"raw private output\n"), log);
            assert_eq!(fs::read_dir(&target).unwrap().count(), 1);
            assert_eq!(
                fs::read_to_string(target.join("untouched")).unwrap(),
                "private"
            );
        }
    }

    #[test]
    fn quarantined_hard_links_disable_logging_without_changing_linked_data() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("unrelated");
        fs::write(&target, "private").unwrap();
        let legacy = root.path().join("legacy-logs");
        fs::create_dir(&legacy).unwrap();
        fs::hard_link(&target, legacy.join("old")).unwrap();
        assert!(Log::open(root.path(), "").is_err());
        assert_eq!(fs::read_to_string(target).unwrap(), "private");
    }

    #[cfg(unix)]
    #[test]
    fn rejects_link_without_modifying_target() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("untouched");
        fs::write(&path, "private").unwrap();
        std::os::unix::fs::symlink(&path, dir.path().join(CURRENT)).unwrap();
        assert!(Log::open(dir.path(), "").is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "private");
    }
}

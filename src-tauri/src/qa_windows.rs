// Compiled only into the disposable Windows QA host. No policy or ACL changes.
use std::{
    env, fs, io,
    mem::{size_of, size_of_val},
    path::{Component, Path, PathBuf},
    ptr::{addr_of, addr_of_mut, null, null_mut},
    thread,
    time::{Duration, Instant},
};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::*,
        Security::{Authorization::*, *},
        Storage::FileSystem::*,
        System::{
            JobObjects::*,
            Registry::*,
            RemoteDesktop::{ProcessIdToSessionId, WTSGetActiveConsoleSessionId},
            StationsAndDesktops::*,
            SystemInformation::*,
            Threading::*,
        },
        UI::{
            Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
            Shell::{SHGetFolderPathW, CSIDL_FLAG_DONT_VERIFY, CSIDL_LOCAL_APPDATA, CSIDL_PROFILE},
        },
    },
};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

// Only the failed startup check leaves the process, never its inputs or OS error.
#[repr(i32)]
pub enum Stage {
    Other = 2,
    Build = 10,
    Profile = 11,
    LocalAppData = 12,
    Executable = 13,
    WorkingDirectory = 14,
    Arguments = 15,
    SystemRoot = 16,
    Token = 17,
    KnownProfile = 18,
    KnownLocalAppData = 19,
    Volume = 20,
    Architecture = 21,
    Session = 22,
    CreationTime = 23,
    WebViewPolicy = 24,
    Desktop = 25,
    SlotPath = 26,
    SlotAcl = 27,
    SlotContents = 28,
    TmpVariable = 29,
    TempVariable = 30,
    SystemTemp = 31,
    TempPath = 32,
    TempAcl = 33,
    TempSlot = 34,
    ImageOpen = 35,
    ImageMetadata = 36,
    ImageAcl = 37,
    JobQuery = 40,
    JobCreate = 42,
    JobAssign = 43,
    JobAccounting = 44,
    JobEmpty = 45,
    NestedJobAssign = 46,
    ImageRead = 50,
    Bind = 51,
    Address = 52,
    Nonblocking = 53,
    Environment = 54,
    CreateState = 55,
}

pub fn require(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err("QA guard".into())
    }
}

// Only real handles returned by Win32, never pseudo-handles or PID lookups on exit.
pub struct Handle(usize);
impl Handle {
    fn new(raw: HANDLE) -> Result<Self> {
        require(!raw.is_null() && raw != INVALID_HANDLE_VALUE)?;
        Ok(Self(raw as usize))
    }
    fn raw(&self) -> HANDLE {
        self.0 as HANDLE
    }
    pub fn running(&self) -> bool {
        unsafe { WaitForSingleObject(self.raw(), 0) == WAIT_TIMEOUT }
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.raw());
        }
    }
}
struct Local(HLOCAL);
impl Drop for Local {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0);
        }
    }
}

// Windows alone decides whether nesting under existing management is valid.
// No parent handle, breakaway, kill-on-close or assignment of another process.
pub struct Job(Handle);
impl Job {
    pub fn start(stage: &mut Stage) -> Result<Self> {
        unsafe {
            let mut member = 0;
            *stage = Stage::JobQuery;
            require(IsProcessInJob(GetCurrentProcess(), null_mut(), &mut member) != 0)?;
            *stage = Stage::JobCreate;
            let job = Self(Handle::new(CreateJobObjectW(null(), null()))?);
            *stage = Stage::JobEmpty;
            require(!job.contains(GetCurrentProcess())? && job.counts()? == (0, 0))?;
            if member != 0 {
                *stage = Stage::NestedJobAssign;
            } else {
                *stage = Stage::JobAssign;
            }
            require(AssignProcessToJobObject(job.0.raw(), GetCurrentProcess()) != 0)?;
            *stage = Stage::JobAccounting;
            require(job.contains(GetCurrentProcess())? && job.counts()? == (1, 1))?;
            Ok(job)
        }
    }

    fn contains(&self, process: HANDLE) -> Result<bool> {
        let mut member = 0;
        unsafe {
            require(IsProcessInJob(process, self.0.raw(), &mut member) != 0)?;
        }
        Ok(member != 0)
    }

    fn counts(&self) -> Result<(u32, u32)> {
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        let size = size_of_val(&info) as u32;
        let mut returned = 0;
        unsafe {
            require(
                QueryInformationJobObject(
                    self.0.raw(),
                    JobObjectBasicAccountingInformation,
                    addr_of_mut!(info).cast(),
                    size,
                    &mut returned,
                ) != 0 && returned == size,
            )?;
        }
        require(info.TotalTerminatedProcesses == 0 && info.ActiveProcesses <= info.TotalProcesses)?;
        Ok((info.TotalProcesses, info.ActiveProcesses))
    }

    // Called only after a browser has joined. Both lifetime entries must remain.
    pub fn active(&self) -> Result<u32> {
        require(self.contains(unsafe { GetCurrentProcess() })?)?;
        let (total, active) = self.counts()?;
        require(total >= 2 && active > 0)?;
        Ok(active)
    }

    pub fn live_browser(&self, child: &Handle) -> Result<()> {
        require(self.contains(child.raw())? && self.active()? >= 2 && child.running())
    }

    pub fn browser(&self, pid: u32, session: u32) -> Result<Handle> {
        unsafe {
            require(pid > 0 && pid != GetCurrentProcessId())?;
            let child = Handle::new(OpenProcess(
                PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
                0,
                pid,
            ))?;
            self.live_browser(&child)?;
            let mut child_session = 0;
            require(ProcessIdToSessionId(pid, &mut child_session) != 0 && child_session == session)?;
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            require(QueryFullProcessImageNameW(child.raw(), 0, buf.as_mut_ptr(), &mut len) != 0)?;
            require(
                String::from_utf16(&buf[..len as usize])?
                    .to_ascii_lowercase()
                    .ends_with(r"\msedgewebview2.exe"),
            )?;
            require(child.running())?;
            Ok(child)
        }
    }

    pub fn drained(&self, browser: Handle) -> Result<()> {
        unsafe {
            require(WaitForSingleObject(browser.raw(), 5000) == WAIT_OBJECT_0)?;
            let mut status = 0;
            require(GetExitCodeProcess(browser.raw(), &mut status) != 0 && status == 0)?;
        }
        // An outstanding reference to an exited process can delay accounting.
        drop(browser);
        let start = Instant::now();
        while self.active()? != 1 {
            require(start.elapsed() < Duration::from_secs(10))?;
            thread::sleep(Duration::from_millis(100));
        }
        Ok(())
    }
}

// Poll the current session only. No input injection, foreground activation or window enumeration.
pub fn desktop(session: u32) -> Result<u32> {
    unsafe {
        require(session != 0 && session != u32::MAX && WTSGetActiveConsoleSessionId() == session)?;
        let desk = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        require(!desk.is_null())?;
        let mut name = [0u16; 64];
        let ok = GetUserObjectInformationW(
            desk,
            UOI_NAME,
            name.as_mut_ptr().cast(),
            size_of_val(&name) as u32,
            null_mut(),
        );
        CloseDesktop(desk);
        require(ok != 0)?;
        require(
            String::from_utf16(&name[..name.iter().position(|&c| c == 0).ok_or("desktop")?])?
                .eq_ignore_ascii_case("Default"),
        )?;
        let mut input = LASTINPUTINFO {
            cbSize: size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        require(GetLastInputInfo(&mut input) != 0)?;
        Ok(input.dwTime)
    }
}

fn ordinary_account() -> Result<[usize; 16]> {
    unsafe {
        let mut raw = null_mut();
        require(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) != 0)?;
        let token = Handle::new(raw)?;
        let mut elevated = TOKEN_ELEVATION::default();
        let mut len = 0;
        require(
            GetTokenInformation(
                token.raw(),
                TokenElevation,
                addr_of_mut!(elevated).cast(),
                size_of_val(&elevated) as u32,
                &mut len,
            ) != 0
                && elevated.TokenIsElevated == 0,
        )?;
        let mut admin = [0usize; 10];
        let mut size = size_of_val(&admin) as u32;
        let mut member = 0;
        require(
            CreateWellKnownSid(
                WinBuiltinAdministratorsSid,
                null_mut(),
                admin.as_mut_ptr().cast(),
                &mut size,
            ) != 0,
        )?;
        require(
            CheckTokenMembership(null_mut(), admin.as_mut_ptr().cast(), &mut member) != 0 && member == 0,
        )?;
        let mut user = [0usize; 16];
        require(
            GetTokenInformation(
                token.raw(),
                TokenUser,
                user.as_mut_ptr().cast(),
                size_of_val(&user) as u32,
                &mut len,
            ) != 0,
        )?;
        // Copy the SID itself: TOKEN_USER contains a pointer into the caller's buffer.
        let mut sid = [0usize; 16];
        require(
            CopySid(
                size_of_val(&sid) as u32,
                sid.as_mut_ptr().cast(),
                (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid,
            ) != 0,
        )?;
        Ok(sid)
    }
}

fn wide(path: &Path) -> Result<Vec<u16>> {
    let s = path.to_str().ok_or("unicode path")?;
    require(!s.contains('\0'))?;
    Ok(s.encode_utf16().chain([0]).collect())
}

fn folder(id: u32, expected: &Path) -> Result<()> {
    let mut buf = [0u16; MAX_PATH as usize];
    unsafe {
        require(
            SHGetFolderPathW(
                null_mut(),
                (id | CSIDL_FLAG_DONT_VERIFY) as i32,
                null_mut(),
                0,
                buf.as_mut_ptr(),
            ) == 0,
        )?;
    }
    require(buf.starts_with(&wide(expected)?))
}

fn acl(path: &Path, mine: PSID, private: bool) -> Result<()> {
    unsafe {
        let (mut owner, mut dacl, mut desc) = (null_mut(), null_mut(), null_mut());
        require(
            GetNamedSecurityInfoW(
                wide(path)?.as_ptr(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &mut owner,
                null_mut(),
                &mut dacl,
                null_mut(),
                &mut desc,
            ) == 0,
        )?;
        let _memory = Local(desc);
        require(!owner.is_null() && !dacl.is_null() && IsValidAcl(dacl) != 0 && (*dacl).AceCount > 0)?;
        let mut raw = null_mut();
        require(
            ConvertStringSidToSidW(
                w!("S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"),
                &mut raw,
            ) != 0,
        )?;
        let installer = Local(raw);
        let trusted = |sid| {
            EqualSid(mine, sid) != 0
                || EqualSid(installer.0, sid) != 0
                || IsWellKnownSid(sid, WinLocalSystemSid) != 0
                || IsWellKnownSid(sid, WinBuiltinAdministratorsSid) != 0
        };
        require(if private {
            EqualSid(mine, owner) != 0
        } else {
            trusted(owner)
        })?;
        for index in 0..(*dacl).AceCount {
            let mut entry = null_mut();
            require(GetAce(dacl, index.into(), &mut entry) != 0 && !entry.is_null())?;
            let head = &*entry.cast::<ACE_HEADER>();
            if head.AceType == 1 {
                continue;
            } // ACCESS_DENIED_ACE
            require(head.AceType == 0 && head.AceSize >= 16)?; // simple ACCESS_ALLOWED_ACE only
            let grant = &*entry.cast::<ACCESS_ALLOWED_ACE>();
            let sid = addr_of!(grant.SidStart).cast_mut().cast();
            require(IsValidSid(sid) != 0)?;
            // Unknown principals cannot read private objects or replace an ancestor.
            let inherit_only = u32::from(head.AceFlags) & INHERIT_ONLY_ACE != 0;
            require(trusted(sid) || (!private && (inherit_only || grant.Mask & 0x500d0150 == 0)))?;
        }
        Ok(())
    }
}

pub struct Boundary {
    pub root: PathBuf,
    pub session: u32,
    pub input: u32,
    pub created: String,
    user: [usize; 16],
    _image: Option<Handle>,
}

impl Boundary {
    pub fn directory(&self, path: &Path) -> Result<()> {
        self.check_directory(path, || {})
    }

    fn check_directory(&self, path: &Path, mut acl_failed: impl FnMut()) -> Result<()> {
        require(path.is_absolute() && !path.components().any(|p| matches!(p, Component::ParentDir)))?;
        let mut private = false;
        for part in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
            let full = wide(part)?;
            if let Some(name) = part.file_name() {
                let name = name.to_str().ok_or("name")?;
                require(
                    !name.contains(['~', ':', '*', '?', '"', '<', '>', '|']) && !name.ends_with([' ', '.']),
                )?;
                let mut info = WIN32_FIND_DATAW::default();
                unsafe {
                    let search = FindFirstFileW(full.as_ptr(), &mut info);
                    require(search != INVALID_HANDLE_VALUE)?;
                    FindClose(search);
                }
                require(info.cFileName.starts_with(&wide(Path::new(name))?))?;
            }
            let attr = unsafe { GetFileAttributesW(full.as_ptr()) };
            require(
                attr & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY) == FILE_ATTRIBUTE_DIRECTORY,
            )?;
            private |= part == self.root.parent().ok_or("local")?;
            acl(
                part,
                self.user.as_ptr().cast_mut().cast(),
                private || part == path,
            )
            .inspect_err(|_| acl_failed())?;
        }
        Ok(())
    }

    pub fn open(slot: &str, binary: &str, stage: &mut Stage) -> Result<Self> {
        *stage = Stage::Profile;
        let profile = PathBuf::from(env::var("USERPROFILE")?);
        let local = profile.join(r"AppData\Local");
        let root = local.join(slot);
        let image = root.join(binary);
        require(profile.parent() == Some(Path::new(r"C:\Users")) && profile.file_name().is_some())?;
        *stage = Stage::LocalAppData;
        require(env::var_os("LOCALAPPDATA").as_deref() == Some(local.as_os_str()))?;
        *stage = Stage::Executable;
        require(env::current_exe()? == image)?;
        *stage = Stage::WorkingDirectory;
        require(env::current_dir()? == root)?;
        *stage = Stage::Arguments;
        require(env::args_os().count() == 1)?;
        *stage = Stage::SystemRoot;
        require(env::var("SystemRoot")?.eq_ignore_ascii_case(r"C:\Windows"))?;
        *stage = Stage::Token;
        let user = ordinary_account()?;
        *stage = Stage::KnownProfile;
        folder(CSIDL_PROFILE, &profile)?;
        *stage = Stage::KnownLocalAppData;
        folder(CSIDL_LOCAL_APPDATA, &local)?;
        let mut session = 0;
        let mut created = FILETIME::default();
        unsafe {
            let mut fs_name = [0u16; 32];
            let drive = w!("C:\\");
            *stage = Stage::Volume;
            require(
                GetDriveTypeW(drive) == 3
                    && GetVolumeInformationW(
                        drive,
                        null_mut(),
                        0,
                        null_mut(),
                        null_mut(),
                        null_mut(),
                        fs_name.as_mut_ptr(),
                        fs_name.len() as u32,
                    ) != 0
                    && fs_name.starts_with(&[78, 84, 70, 83, 0]),
            )?; // NTFS
            let (mut emulated, mut machine) = (0, 0);
            *stage = Stage::Architecture;
            require(
                IsWow64Process2(GetCurrentProcess(), &mut emulated, &mut machine) != 0
                    && emulated == 0
                    && ((cfg!(target_arch = "aarch64") && machine == IMAGE_FILE_MACHINE_ARM64)
                        || (cfg!(target_arch = "x86_64") && machine == IMAGE_FILE_MACHINE_AMD64)),
            )?;
            *stage = Stage::Session;
            require(ProcessIdToSessionId(GetCurrentProcessId(), &mut session) != 0 && session != 0)?;
            *stage = Stage::CreationTime;
            require(
                GetProcessTimes(
                    GetCurrentProcess(),
                    &mut created,
                    &mut FILETIME::default(),
                    &mut FILETIME::default(),
                    &mut FILETIME::default(),
                ) != 0,
            )?;
            *stage = Stage::WebViewPolicy;
            for hive in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
                for view in [KEY_WOW64_32KEY, KEY_WOW64_64KEY] {
                    let mut key = null_mut();
                    let status = RegOpenKeyExW(
                        hive,
                        w!("SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2"),
                        0,
                        KEY_READ | view,
                        &mut key,
                    );
                    if status == 0 {
                        RegCloseKey(key);
                    }
                    require(status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND)?;
                }
            }
        }
        *stage = Stage::Desktop;
        let input = desktop(session)?;
        // Validate ancestors before opening the executable by name.
        let created = format!("{:08x}{:08x}", created.dwHighDateTime, created.dwLowDateTime);
        let mut guard = Self {
            root,
            user,
            input,
            session,
            created,
            _image: None,
        };
        *stage = Stage::SlotPath;
        guard.check_directory(&guard.root, || *stage = Stage::SlotAcl)?;
        *stage = Stage::SlotContents;
        let mut paths = fs::read_dir(&guard.root)?;
        require(paths.next().ok_or("missing image")??.file_name() == binary && paths.next().is_none())?;
        let temp = local.join("Temp");
        *stage = Stage::TmpVariable;
        require(env::var_os("TMP").as_deref() == Some(temp.as_os_str()))?;
        *stage = Stage::TempVariable;
        require(env::var_os("TEMP").as_deref() == Some(temp.as_os_str()))?;
        *stage = Stage::SystemTemp;
        require(env::temp_dir() == temp)?;
        *stage = Stage::TempPath;
        guard.check_directory(&temp, || *stage = Stage::TempAcl)?;
        *stage = Stage::TempSlot;
        require(
            matches!(fs::symlink_metadata(temp.join(slot)), Err(e) if e.kind() == io::ErrorKind::NotFound),
        )?;
        unsafe {
            *stage = Stage::ImageOpen;
            let file = Handle::new(CreateFileW(
                wide(&image)?.as_ptr(),
                FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ,
                null(),
                OPEN_EXISTING,
                FILE_FLAG_OPEN_REPARSE_POINT,
                null_mut(),
            ))?;
            *stage = Stage::ImageMetadata;
            let mut info = BY_HANDLE_FILE_INFORMATION::default();
            require(
                GetFileInformationByHandle(file.raw(), &mut info) != 0
                    && info.nNumberOfLinks == 1
                    && info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT) == 0,
            )?;
            guard._image = Some(file);
        }
        *stage = Stage::ImageAcl;
        acl(&image, guard.user.as_ptr().cast_mut().cast(), true)?;
        Ok(guard)
    }
}

use crate::{
    agent_settings::{executable, is_identifier, valid_args, valid_env, AgentProfile},
    login_env,
};
use bzip2::read::BzDecoder;
use flate2::read::GzDecoder;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    env,
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    time::Duration,
};

// Profiles are approved independently of a catalog. A new trusted catalog can use this
// reader and the same install pipeline without mutating the user's enabled profiles.
const OFFICIAL_INDEX: &str = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const MAX_INDEX_BYTES: usize = 2 * 1024 * 1024;
const MAX_ARCHIVE_BYTES: u64 = 320 * 1024 * 1024;
const MAX_EXTRACT_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES: usize = 8192;
const INSTALL_ERROR: &str = "无法安装 Agent。软件包格式无效、超出大小限制或无法写入。";

#[derive(Deserialize)]
struct Index {
    version: String,
    agents: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
struct Entry {
    id: String,
    name: String,
    version: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    distribution: Distribution,
}

#[derive(Default, Deserialize)]
struct Distribution {
    #[serde(default)]
    binary: BTreeMap<String, BinaryRelease>,
    npx: Option<PackageRelease>,
    uvx: Option<PackageRelease>,
}

#[derive(Deserialize)]
struct BinaryRelease {
    archive: String,
    sha256: Option<String>,
    cmd: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct PackageRelease {
    package: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistryAgentView {
    id: String,
    name: String,
    version: String,
    description: String,
    installable: bool,
    install_hint: String,
}

#[derive(Clone, Copy)]
enum ArchiveFormat {
    Zip,
    Tar,
    Gzip,
    Bzip2,
    Raw,
}

enum InstallPlan {
    Binary {
        url: Url,
        checksum: Option<String>,
        format: ArchiveFormat,
        command: PathBuf,
        args: Vec<String>,
        env: BTreeMap<String, String>,
    },
    Runner {
        path: PathBuf,
        args: Vec<String>,
        env: BTreeMap<String, String>,
        name: &'static str,
    },
}

#[derive(Default)]
struct Runners {
    npx: Option<PathBuf>,
    uvx: Option<PathBuf>,
}

impl Runners {
    fn detect() -> Self {
        let inherited = env::var_os("PATH");
        let inherited = inherited
            .as_deref()
            .unwrap_or(OsStr::new(login_env::FALLBACK_PATH));
        let current = Self::on_path(inherited);
        if current.npx.is_some() && current.uvx.is_some() {
            return current;
        }
        // Finder may not inherit user-installed Node or uv locations. Use the same shell
        // discovery already used when starting the packaged Node service.
        let captured = login_env::capture(&login_env::login_shell(), login_env::CAPTURE_TIMEOUT);
        let user = Self::on_path(
            captured
                .variables
                .get(OsStr::new("PATH"))
                .map_or(inherited, |value| value.as_os_str()),
        );
        Self {
            npx: user.npx.or(current.npx),
            uvx: user.uvx.or(current.uvx),
        }
    }

    fn on_path(path: &OsStr) -> Self {
        fn find(path: &OsStr, filename: &str) -> Option<PathBuf> {
            env::split_paths(path)
                .filter(|directory| directory.is_absolute())
                .map(|directory| directory.join(filename))
                .find(|candidate| executable(candidate))
        }
        Self {
            npx: find(path, "npx"),
            uvx: find(path, "uvx"),
        }
    }
}

fn client() -> Result<Client, String> {
    Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(120))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|_| "无法初始化 ACP Registry 网络连接。".into())
}

fn parse_index(data: &[u8]) -> Result<Vec<Entry>, String> {
    let index: Index = serde_json::from_slice(data).map_err(|_| "无法解析 ACP Registry。")?;
    if index.version.split('.').next() != Some("1") {
        return Err("当前 App 无法读取这个版本的 ACP Registry。".into());
    }
    let mut seen = HashSet::new();
    Ok(index
        .agents
        .into_iter()
        .filter_map(|item| serde_json::from_value::<Entry>(item).ok())
        .filter(|entry| {
            is_identifier(&entry.id)
                && entry.id.len() <= 71
                && !entry.name.trim().is_empty()
                && entry.name.len() <= 160
                && !entry.name.chars().any(char::is_control)
                && exact_release(&entry.version)
                && seen.insert(entry.id.clone())
        })
        .collect())
}

async fn fetch_index(client: &Client, source: &str) -> Result<Vec<Entry>, String> {
    let mut response = client
        .get(source)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| "暂时无法访问 ACP Registry，请稍后重试。")?;
    if response
        .content_length()
        .is_some_and(|length| length > MAX_INDEX_BYTES as u64)
    {
        return Err("ACP Registry 的目录超出大小限制。".into());
    }
    let mut data = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "无法下载 ACP Registry 目录。")?
    {
        if data.len() + chunk.len() > MAX_INDEX_BYTES {
            return Err("ACP Registry 的目录超出大小限制。".into());
        }
        data.extend_from_slice(&chunk);
    }
    parse_index(&data)
}

fn exact_release(version: &str) -> bool {
    version.len() <= 64
        && version.split('.').count() == 3
        && version
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
}

fn pinned_package(spec: &str, version: &str, npm: bool) -> Option<String> {
    let separator = if npm { "@" } else { "==" };
    let parts = (if npm {
        spec.rsplit_once('@')
    } else {
        spec.rsplit_once("==").or_else(|| spec.rsplit_once('@'))
    })
    .filter(|(name, _)| !name.is_empty());
    let (name, pin) = parts.unwrap_or((spec, version));
    let valid_name = if npm {
        match name.strip_prefix('@') {
            Some(scoped) => scoped
                .split_once('/')
                .is_some_and(|(scope, name)| is_identifier(scope) && is_identifier(name)),
            None => is_identifier(name),
        }
    } else {
        is_identifier(name)
    };
    if !valid_name || name.len() > 214 || pin != version || !exact_release(pin) {
        return None;
    }
    Some(format!("{name}{separator}{pin}"))
}

fn clean_relative(path: &Path) -> io::Result<PathBuf> {
    let mut relative = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::Normal(name) => relative.push(name),
            _ => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "unsafe archive path",
                ))
            }
        }
    }
    Ok(relative)
}

impl ArchiveFormat {
    fn for_url(url: &Url) -> Option<Self> {
        let path = url.path().to_ascii_lowercase();
        if path.ends_with(".zip") {
            Some(Self::Zip)
        } else if path.ends_with(".tar") {
            Some(Self::Tar)
        } else if path.ends_with(".tar.gz") || path.ends_with(".tgz") {
            Some(Self::Gzip)
        } else if path.ends_with(".tar.bz2") || path.ends_with(".tbz2") {
            Some(Self::Bzip2)
        } else if [".dmg", ".pkg", ".deb", ".rpm", ".msi", ".appimage"]
            .iter()
            .any(|suffix| path.ends_with(suffix))
        {
            None
        } else {
            // Verify the raw binary's file signature after downloading.
            Some(Self::Raw)
        }
    }
}

fn binary_plan(release: &BinaryRelease) -> Option<InstallPlan> {
    let url = Url::parse(&release.archive).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let format = ArchiveFormat::for_url(&url)?;
    let command = clean_relative(Path::new(&release.cmd)).ok()?;
    if command.as_os_str().is_empty() || !valid_args(&release.args) || !valid_env(&release.env) {
        return None;
    }
    let checksum = match &release.sha256 {
        Some(value) if value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()) => {
            Some(value.to_ascii_lowercase())
        }
        Some(_) => return None,
        None => None,
    };
    Some(InstallPlan::Binary {
        url,
        checksum,
        format,
        command,
        args: release.args.clone(),
        env: release.env.clone(),
    })
}

fn runner_plan(
    release: &PackageRelease,
    version: &str,
    path: &Path,
    npm: bool,
) -> Option<InstallPlan> {
    if !valid_args(&release.args) || !valid_env(&release.env) {
        return None;
    }
    let spec = pinned_package(&release.package, version, npm)?;
    let mut args = Vec::new();
    let name = if npm {
        args.push("--yes".to_owned());
        "npx"
    } else {
        "uvx"
    };
    args.push("--".to_owned());
    args.push(spec);
    args.extend(release.args.iter().cloned());
    Some(InstallPlan::Runner {
        path: path.to_owned(),
        args,
        env: release.env.clone(),
        name,
    })
}

fn local_target() -> String {
    format!("darwin-{}", env::consts::ARCH)
}

fn plan_for(entry: &Entry, target: &str, runners: &Runners) -> Option<InstallPlan> {
    let dist = &entry.distribution;
    let binary = dist.binary.get(target).and_then(binary_plan);
    if matches!(
        &binary,
        Some(InstallPlan::Binary {
            checksum: Some(_),
            ..
        })
    ) {
        return binary;
    }
    dist.npx
        .as_ref()
        .zip(runners.npx.as_deref())
        .and_then(|(release, runner)| runner_plan(release, &entry.version, runner, true))
        .or_else(|| {
            dist.uvx
                .as_ref()
                .zip(runners.uvx.as_deref())
                .and_then(|(release, runner)| runner_plan(release, &entry.version, runner, false))
        })
        .or(binary)
}

fn install_hint(entry: &Entry, plan: Option<&InstallPlan>) -> String {
    match plan {
        Some(InstallPlan::Binary {
            checksum: Some(_), ..
        }) => "下载并校验 macOS 软件包".to_owned(),
        Some(InstallPlan::Binary { checksum: None, .. }) => {
            "下载 macOS 软件包（目录未提供校验和）".to_owned()
        }
        Some(InstallPlan::Runner { name, .. }) => format!("首次连接通过 {name} 下载指定版本"),
        None if entry.distribution.npx.is_some() || entry.distribution.uvx.is_some() => {
            "没有可用的版本固定运行方式，请检查 npx 或 uvx 是否已安装。".to_owned()
        }
        None => "此条目没有兼容的软件包。".to_owned(),
    }
}

pub async fn list_official() -> Result<Vec<RegistryAgentView>, String> {
    let client = client()?;
    let runners = tauri::async_runtime::spawn_blocking(Runners::detect);
    let entries = fetch_index(&client, OFFICIAL_INDEX).await?;
    let runners = runners.await.map_err(|_| "无法检查本机 Agent 运行环境。")?;
    let target = local_target();
    Ok(entries
        .into_iter()
        .map(|entry| {
            let plan = plan_for(&entry, &target, &runners);
            let install_hint = install_hint(&entry, plan.as_ref());
            RegistryAgentView {
                id: entry.id,
                name: entry.name,
                version: entry.version,
                description: entry.description.chars().take(800).collect(),
                installable: plan.is_some(),
                install_hint,
            }
        })
        .collect())
}

pub async fn prepare_official(
    directory: &Path,
    id: &str,
    version: &str,
) -> Result<AgentProfile, String> {
    let client = client()?;
    let runners = tauri::async_runtime::spawn_blocking(Runners::detect);
    let entry = fetch_index(&client, OFFICIAL_INDEX)
        .await?
        .into_iter()
        .find(|entry| entry.id == id && entry.version == version)
        .ok_or("该条目的版本已变化，请刷新目录后重试。")?;
    let runners = runners.await.map_err(|_| "无法检查本机 Agent 运行环境。")?;
    let plan =
        plan_for(&entry, &local_target(), &runners).ok_or_else(|| install_hint(&entry, None))?;
    let (command, args, env) = match plan {
        InstallPlan::Binary {
            url,
            checksum,
            format,
            command,
            args,
            env,
        } => {
            let parent = directory.join("acp-agents").join(&entry.id);
            fs::create_dir_all(&parent).map_err(|_| INSTALL_ERROR)?;
            let (archive, digest) = download(&client, url, &parent, checksum.as_deref()).await?;
            // A package's content address keeps selected versions stable across registry changes.
            let target = parent.join(format!("{}-{digest}", entry.version));
            let path = tauri::async_runtime::spawn_blocking(move || {
                extract_package(archive, format, &parent, &target, &command)
            })
            .await
            .map_err(|_| INSTALL_ERROR)?
            .map_err(|_| INSTALL_ERROR)?;
            (path, args, env)
        }
        InstallPlan::Runner {
            path, args, env, ..
        } => (path, args, env),
    };
    Ok(AgentProfile {
        id: format!("registry-{}", entry.id),
        name: entry.name,
        version: Some(entry.version),
        command: command
            .into_os_string()
            .into_string()
            .map_err(|_| "Agent 路径不是有效文本。")?,
        args,
        env,
    })
}

async fn download(
    client: &Client,
    url: Url,
    directory: &Path,
    checksum: Option<&str>,
) -> Result<(tempfile::NamedTempFile, String), String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| "无法下载 Agent 软件包。")?;
    if response
        .content_length()
        .is_some_and(|length| length > MAX_ARCHIVE_BYTES)
    {
        return Err("Agent 软件包超出大小限制。".into());
    }
    let mut archive = tempfile::NamedTempFile::new_in(directory).map_err(|_| INSTALL_ERROR)?;
    let mut hasher = Sha256::new();
    let mut size = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Agent 软件包下载中断。")?
    {
        size += chunk.len() as u64;
        if size > MAX_ARCHIVE_BYTES {
            return Err("Agent 软件包超出大小限制。".into());
        }
        hasher.update(&chunk);
        archive.write_all(&chunk).map_err(|_| INSTALL_ERROR)?;
    }
    let digest = format!("{:x}", hasher.finalize());
    if checksum.is_some_and(|expected| expected != digest) {
        return Err("Agent 软件包校验失败，未注册该版本。".into());
    }
    Ok((archive, digest))
}

fn extract_package(
    archive: tempfile::NamedTempFile,
    format: ArchiveFormat,
    parent: &Path,
    target: &Path,
    command: &Path,
) -> io::Result<PathBuf> {
    let entrypoint = target.join(command);
    if executable(&entrypoint) {
        return Ok(entrypoint);
    }
    let directory = tempfile::tempdir_in(parent)?;
    let file = archive.reopen()?;
    let mut remaining = MAX_EXTRACT_BYTES;
    match format {
        ArchiveFormat::Zip => extract_zip(file, directory.path(), &mut remaining)?,
        ArchiveFormat::Tar => extract_tar(file, directory.path(), &mut remaining)?,
        ArchiveFormat::Gzip => extract_tar(GzDecoder::new(file), directory.path(), &mut remaining)?,
        ArchiveFormat::Bzip2 => {
            extract_tar(BzDecoder::new(file), directory.path(), &mut remaining)?
        }
        ArchiveFormat::Raw => {
            let mut signature = [0u8; 4];
            file.take(4).read_exact(&mut signature)?;
            if !matches!(
                u32::from_be_bytes(signature),
                0xfeedface
                    | 0xcefaedfe
                    | 0xfeedfacf
                    | 0xcffaedfe
                    | 0xcafebabe
                    | 0xbebafeca
                    | 0xcafebabf
                    | 0xbfbafeca
            ) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "unrecognized executable",
                ));
            }
            write_file(
                archive.reopen()?,
                &directory.path().join(command),
                0o700,
                &mut remaining,
            )?;
        }
    }
    let staged_entrypoint = directory.path().join(command);
    if !staged_entrypoint.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "entrypoint missing",
        ));
    }
    set_mode(&staged_entrypoint, 0o700)?;
    // A concurrent install may already have promoted the identical, verified package.
    match fs::rename(directory.path(), target) {
        Ok(()) => Ok(entrypoint),
        Err(_) if executable(&entrypoint) => Ok(entrypoint),
        Err(error) => Err(error),
    }
}

fn extract_tar(reader: impl Read, root: &Path, remaining: &mut u64) -> io::Result<()> {
    let mut archive = tar::Archive::new(reader);
    for (index, item) in archive.entries()?.enumerate() {
        check_entry_count(index)?;
        let item = item?;
        let path = clean_relative(&item.path()?)?;
        let output = root.join(path);
        let kind = item.header().entry_type();
        if kind.is_dir() {
            fs::create_dir_all(output)?;
        } else if kind.is_file() && output != root {
            let mode = item.header().mode()?;
            write_file(item, &output, mode, remaining)?;
        } else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "unsupported tar entry",
            ));
        }
    }
    Ok(())
}

fn extract_zip(file: File, root: &Path, remaining: &mut u64) -> io::Result<()> {
    let mut archive = zip::ZipArchive::new(file)?;
    for index in 0..archive.len() {
        check_entry_count(index)?;
        let item = archive.by_index(index)?;
        let relative = clean_relative(Path::new(item.name()))?;
        let output = root.join(relative);
        let mode = item.unix_mode().unwrap_or(0);
        let file_type = mode & 0o170000;
        if item.is_dir() && matches!(file_type, 0 | 0o040000) {
            fs::create_dir_all(output)?;
        } else if !item.is_dir() && matches!(file_type, 0 | 0o100000) && output != root {
            write_file(item, &output, mode, remaining)?;
        } else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "unsupported zip entry",
            ));
        }
    }
    Ok(())
}

fn check_entry_count(index: usize) -> io::Result<()> {
    if index >= MAX_ARCHIVE_ENTRIES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "too many archive entries",
        ));
    }
    Ok(())
}

fn write_file(source: impl Read, output: &Path, mode: u32, remaining: &mut u64) -> io::Result<()> {
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output)?;
    let size = io::copy(&mut source.take(*remaining + 1), &mut file)?;
    *remaining = remaining
        .checked_sub(size)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "archive size limit exceeded"))?;
    set_mode(output, 0o600 | (mode & 0o100))
}

fn set_mode(path: &Path, mode: u32) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode))
    }
    #[cfg(not(unix))]
    {
        let _ = (path, mode);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_uses_the_selected_exact_package_version() {
        assert_eq!(
            pinned_package("@scope/agent@1.2.3", "1.2.3", true).as_deref(),
            Some("@scope/agent@1.2.3")
        );
        assert_eq!(
            pinned_package("agent@1.2.3", "1.2.3", false).as_deref(),
            Some("agent==1.2.3")
        );
        assert!(pinned_package("@scope/agent@latest", "1.2.3", true).is_none());
        assert!(pinned_package("@scope/agent@1.2.4", "1.2.3", true).is_none());
        assert!(pinned_package("https://example.com/pkg", "1.2.3", true).is_none());
        assert!(pinned_package("--help", "1.2.3", false).is_none());
    }

    #[test]
    fn derives_a_launch_plan_from_an_independent_catalog() {
        let index = br#"{"version":"1.0.0","agents":[{"id":"sample","name":"Sample","version":"1.0.0","distribution":{"npx":{"package":"sample-acp@1.0.0","args":["--acp"]}}}]}"#;
        let mut entries = parse_index(index).unwrap();
        let entry = entries.pop().unwrap();
        let runners = Runners {
            npx: Some(PathBuf::from("/example/npx")),
            uvx: None,
        };
        let plan = plan_for(&entry, "darwin-aarch64", &runners).unwrap();
        assert!(
            matches!(plan, InstallPlan::Runner { args, .. } if args == ["--yes", "--", "sample-acp@1.0.0", "--acp"])
        );
        assert!(parse_index(br#"{"version":"2.0.0","agents":[]}"#).is_err());
    }

    #[test]
    fn keeps_extracted_entries_inside_the_staging_directory() {
        assert_eq!(
            clean_relative(Path::new("./bin/helper")).unwrap(),
            Path::new("bin/helper")
        );
        assert!(clean_relative(Path::new("bin/../outside")).is_err());
        assert!(clean_relative(Path::new("/absolute")).is_err());
    }

    #[test]
    fn installs_a_zip_into_an_immutable_version_directory() {
        let directory = tempfile::tempdir().unwrap();
        let archive = tempfile::NamedTempFile::new_in(directory.path()).unwrap();
        let mut zip = zip::ZipWriter::new(archive.reopen().unwrap());
        zip.start_file("bin/example", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"agent entrypoint").unwrap();
        zip.finish().unwrap();
        let target = directory.path().join("1.0.0-digest");
        let command = extract_package(
            archive,
            ArchiveFormat::Zip,
            directory.path(),
            &target,
            Path::new("bin/example"),
        )
        .unwrap();
        assert_eq!(command, target.join("bin/example"));
        assert!(executable(&command));
        assert_eq!(fs::read(command).unwrap(), b"agent entrypoint");
    }

    #[test]
    fn rejects_archive_links_and_over_budget_entries() {
        let directory = tempfile::tempdir().unwrap();
        let mut zip = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        zip.add_symlink("outside", "../", zip::write::SimpleFileOptions::default())
            .unwrap();
        let zip = zip.finish().unwrap().into_inner();
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(&zip).unwrap();
        assert!(extract_zip(file.reopen().unwrap(), directory.path(), &mut 100).is_err());
        assert!(!directory.path().join("outside").exists());

        let mut remaining = 3;
        assert!(write_file(
            &b"oversized"[..],
            &directory.path().join("large"),
            0o700,
            &mut remaining,
        )
        .is_err());
    }
}

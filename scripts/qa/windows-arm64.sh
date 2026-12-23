#!/bin/bash
# Local Parallels only. Never resume a VM, start an app, or send desktop input.
set -euo pipefail
umask 077
vm='Windows 11'
here=$(cd "$(dirname "$0")" && pwd)
action=${1:-probe}
asset=Weibo-IM-Windows-arm64.exe
digest=3c77de05ff7e9824181abeb31b0375849ed6ecbe62de7d6e89d25d0fa5792799

# Stay in the original directory through transfer and cleanup. Never cd back
# through a share name or delete a partial extraction from an EXIT trap.
stop_stage() { echo 'STOP unexpected Mac stage' >&2; exit 1; }

open_stage() {
  [[ $(cd -P -- "$1" && pwd -P) == "$1" ]] || stop_stage
  stage=$(mktemp -d "$1/weibo-qa.XXXXXXXX")
  stage_id=$(stat -f '%d:%i' "$stage")
  [[ ! -L $stage && ${stage##*/} =~ ^weibo-qa[.][a-zA-Z0-9]+$ ]] || stop_stage
  cd -P -- "$stage"
  [[ $PWD == "$stage" && ! -L $stage && . -ef $stage && $(stat -f '%d:%i' .) == "$stage_id" ]] || stop_stage
}

# Seal the v0.4.2 paths (1,921 files and 358 directories) before sharing. A second
# pass must match in full before unlinking any name, relative to its own dirfd.
check_stage() {
  python3 -I -S - "$stage" "$stage_id" "$asset" "$1" <<'PY'
import hashlib, os, stat, sys

root, identity, asset, seal = sys.argv[1:]
def require(ok):
    if not ok:
        sys.exit('STOP unexpected Mac stage')

def check_root():
    st = os.stat('.')
    require(os.getcwd() == root and os.path.samestat(st, os.lstat(root))
            and f'{st.st_dev}:{st.st_ino}' == identity)

def failed(error):
    raise error

def entries():
    for parent, dirs, files, fd in os.fwalk('.', topdown=False, onerror=failed):
        check_root()
        for name in files + dirs:
            st = os.stat(name, dir_fd=fd, follow_symlinks=False)
            directory = stat.S_ISDIR(st.st_mode)
            require('\n' not in name and (directory or (stat.S_ISREG(st.st_mode) and st.st_nlink == 1)))
            key = st.st_dev, st.st_ino, st.st_mode
            if not directory:
                key += st.st_size, st.st_mtime_ns, st.st_ctime_ns
            yield os.path.join(parent, name), key, fd, name

check_root()
items = {path: key for path, key, _, _ in entries()}
require({p for p in items if p.count('/') == 1} == {'./' + asset, './payload', './payload.tar'})
require(all(stat.S_ISREG(items['./' + n][2]) for n in (asset, 'payload.tar')))
paths = {path[len('./payload'):]: key for path, key in items.items() if path.startswith('./payload/')}
files = sorted('.' + p for p, key in paths.items() if stat.S_ISREG(key[2]))
dirs = sorted(('.' + p for p, key in paths.items() if stat.S_ISDIR(key[2])), reverse=True)
require(files and files[-1] == './weibo-im.exe')
names = '\n'.join(files + dirs) + '\n'
require(hashlib.sha256(names.encode()).hexdigest() == '69d4ed51f971a46611c9e8a5a2fd147bb55c8762f5954c5e14da07e063f535c0')
current = hashlib.sha256(repr(sorted(items.items())).encode()).hexdigest()
if seal == 'seal':
    print(current)
else:
    require(current == seal)
    for path, key, fd, name in entries():
        require(items.pop(path, None) == key)
        (os.rmdir if stat.S_ISDIR(key[2]) else os.unlink)(name, dir_fd=fd)
    check_root()
    require(not items)
    parent = os.open('..', os.O_DIRECTORY | os.O_NOFOLLOW)
    name = os.path.basename(root)
    require(os.path.samestat(os.stat('.'), os.stat(name, dir_fd=parent, follow_symlinks=False)))
    os.rmdir(name, dir_fd=parent)
PY
}

prepare_payload() {
  local source payload_id asset_id
  source=$(cd -P -- "$1" && pwd -P)
  open_stage "$HOME/Downloads"
  (set -C; cat "$source/$asset" > "$asset")
  asset_id=$(stat -f '%d:%i' "$asset")
  printf '%s  %s\n' "$digest" "$asset" | shasum -a 256 -c -
  mkdir payload
  payload_id=$(stat -f '%d:%i' payload)
  7zz x -opayload "$asset" weibo-im.exe runtime >/dev/null
  (
    set -C
    [[ ! -L payload && -d payload && $(stat -f '%d:%i' payload) == "$payload_id" ]] || stop_stage
    (cd -P payload && COPYFILE_DISABLE=1 tar -cf - weibo-im.exe runtime) > payload.tar
  )
  archive_hash=$(shasum -a 256 payload.tar | cut -d' ' -f1)
  [[ $archive_hash =~ ^[a-f0-9]{64}$ && $(stat -f '%d:%i' "$asset") == "$asset_id" ]] || stop_stage
  stage_seal=$(check_stage seal)
  [[ $stage_seal =~ ^[a-f0-9]{64}$ ]] || stop_stage
}

# A single command block on stdin avoids Parallels' argument length limit.
# Use ASCII on the wire, even on guests with a non-UTF-8 console code page.
guest() {
  prlctl status "$vm" | grep -Eq ' running$' || { echo 'Expected running VM' >&2; return 1; }
  {
    printf "& {\n\$mode = '%s'\n" "$1"
    if [[ $1 == prepare ]]; then
      printf "\$share = '%s'\n\$digest = '%s'\n" "${stage##*/}" "$archive_hash"
    fi
    if [[ $1 == check-save ]]; then
      printf "\$expectedSize = %s\n\$expectedHash = '%s'\n" "$2" "$3"
    fi
    cat "$here/windows-arm64-paths.ps1"
    if [[ $1 == selftest ]]; then
      cat "$here/windows-arm64-selftest.ps1"
    fi
    cat <<'POWERSHELL'
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
& {
$step = 'device'
try {
  $sid = (Get-Process -Id $PID).SessionId
  $os = Get-CimInstance Win32_OperatingSystem
  $cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Architecture
  $edge = Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\*' |
    Where-Object name -Match 'WebView2' | Select-Object -First 1
  $disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'"
  $admin = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if ($mode -eq 'selftest') {
    $step = 'synthetic-fixture'
    if ($admin -or $disk.DriveType -ne 3 -or $disk.FileSystem -ne 'NTFS') { throw }
    Test-Preparation
    return
  }
  $step = 'local-paths'
  $homeDir = [Environment]::GetFolderPath('UserProfile')
  $localDir = [Environment]::GetFolderPath('LocalApplicationData')
  $roamingDir = [Environment]::GetFolderPath('ApplicationData')
  if ($disk.DriveType -ne 3 -or $disk.FileSystem -ne 'NTFS' -or
      $homeDir -notmatch '^C:\\Users\\[^\\]+$' -or $homeDir -ne $env:USERPROFILE -or
      $localDir -ne "$homeDir\AppData\Local" -or $localDir -ne $env:LOCALAPPDATA -or
      $roamingDir -ne "$homeDir\AppData\Roaming" -or $roamingDir -ne $env:APPDATA) { throw }
  Assert-PrivateDirectory $localDir
  Assert-PrivateDirectory $roamingDir
  $root = Join-Path $localDir 'WeiboIM-QA-042-Arm64'
  $temps = @($env:TEMP,$env:TMP,[IO.Path]::GetTempPath())
  if (!$env:TEMP -or !$env:TMP) { throw }
  if (Test-Entry "$localDir\Temp") { $temps += "$localDir\Temp" }
  $legacy = Test-LegacyRoot $root $temps
  $boundary = Get-OutputBoundary $homeDir
  $boundary | ConvertTo-Json -Compress
  if ($mode -in 'files','backup','check-save') {
    $step = 'output-boundary'
    if ($admin -or !$sid) { throw }
    $target = if ($mode -eq 'backup') { "$homeDir\Downloads" } else { "$localDir\WeiboIM-QA-Output" }
    if (Test-LegacyRoot $target $temps) { throw }
    Assert-FileBoundary $boundary $target
    if ($mode -eq 'check-save') {
      $step = 'saved-file'
      Assert-Sample $target $expectedSize $expectedHash
    } else {
      Assert-EmptyDirectory $target
    }
    return
  }
  $exists = Test-Entry $root
  $id = 'com.someblue.weibo-im'
  $links = [ordered]@{
    roaming = Join-Path $roamingDir $id
    local = Join-Path $localDir $id
  }
  $apps = @(Get-Process | Where-Object ProcessName -eq 'weibo-im')
  $ports = @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
    Where-Object Port -eq 43183)
  $overrides = @(Get-ChildItem Env: | Where-Object Name -Match '^(WEIBO_|WEBVIEW2_|NODE_OPTIONS$|NODE_PATH$)')
  $occupied = @($links.Values | Where-Object { Test-Entry $_ })
  $step = 'installed-apps'
  $installed = @(Get-Installations)
  $desktop = @(Get-Process explorer | Where-Object SessionId -eq $sid).Count -gt 0
  [pscustomobject]@{
    windows=$os.Version; cpu=$cpu; shell=$env:PROCESSOR_ARCHITECTURE; session=$sid
    explorer=$desktop; elevated=$admin; webview=$edge.pv; freeGiB=[math]::Round($disk.FreeSpace/1GB,1)
    apps=$apps.Count; listeners=$ports.Count; installed=$installed.Count; appData=$occupied.Count
    persistentExists=$exists; legacyTempExists=$legacy; overrides=$overrides.Count
  } | ConvertTo-Json -Compress
  if ($mode -eq 'probe') { return }
  if ($cpu -ne 12 -or $env:PROCESSOR_ARCHITECTURE -ne 'ARM64' -or [int]$os.BuildNumber -lt 22000 -or
      $os.ProductType -ne 1 -or !$sid -or !$desktop -or $admin -or !$edge.pv -or $overrides.Count) { throw }
  $step = 'legacy-temp-present'
  if ($legacy) { throw }
  if ($mode -in 'preflight','prepare','prelaunch') {
    $step = 'fresh-guest-required'
    if ($apps.Count -or $ports.Count -or $installed.Count -or $disk.FreeSpace -lt 1GB) { throw }
    if ($mode -ne 'prelaunch') {
      Assert-Available $root $links
      if ($mode -eq 'preflight') { return }
      $step = 'prepare'
      Install-Payload $root $links "\\Mac\Home\Downloads\$share\payload.tar" $digest { param($dir) Assert-Release $dir }
      return
    }
  }
  $step = 'junctions'
  Assert-Prepared $root $links ($mode -eq 'prelaunch')
  $step = 'binary-identity'
  Assert-Release $root
  if ($mode -eq 'prelaunch') {
    $step = 'prelaunch'
    Assert-Prepared $root $links $true
    if ((Get-Process | Where-Object ProcessName -eq 'weibo-im') -or
        ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
          Where-Object Port -eq 43183)) { throw }
    return
  }
  $exe = Join-Path $root 'weibo-im.exe'
  $node = Join-Path $root 'runtime\node.exe'
  $step = 'process-chain'
  if ($apps.Count -ne 1 -or $apps[0].Path -ne $exe -or $apps[0].SessionId -ne $sid -or
      $ports.Count -ne 1 -or $ports[0].Address.ToString() -ne '127.0.0.1') { throw }
  $app = $apps[0]
  $owner = (Get-NetTCPConnection -LocalPort 43183 -State Listen).OwningProcess
  $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app.Id)"
  $browser = $children | Where-Object Name -eq 'msedgewebview2.exe' | Select-Object -First 1
  if (!$browser -or !($children | Where-Object { $_.ProcessId -eq $owner -and $_.ExecutablePath -eq $node })) { throw }
  $step = 'logged-out-only'
  if (Test-Path -LiteralPath "$root\roaming\weibo-session.json") { throw }
  $step = 'health'
  $health = Invoke-RestMethod 'http://127.0.0.1:43183/api/desktop/health' -MaximumRedirection 0 -TimeoutSec 4
  if ($health.service -ne 'weibo-im-desktop' -or $health.version -ne '0.4.2' -or
      $health.revision -ne 'd378eebaec0e0a524afdbb6d7f0276570d064bb5' -or
      $health.buildId -cne 'GCXQ3kT9VfIB2G9n-4Par' -or $health.architecture -ne 'arm64' -or
      $health.system -ne "Windows NT $($os.Version)") { throw }
  $step = 'logged-out-window'
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
  $element = [Windows.Automation.AutomationElement]
  $window = $element::FromHandle($app.MainWindowHandle)
  if ($window.Current.ProcessId -ne $app.Id -or $window.Current.Name -ne [regex]::Unescape('\u5fae\u535a\u79c1\u4fe1')) { throw }
  function Find-Label($label, $type) {
    $match = [Windows.Automation.PropertyCondition]::new($element::NameProperty,[regex]::Unescape($label))
    $item = $window.FindFirst([Windows.Automation.TreeScope]::Descendants,$match)
    return ($item -and $item.Current.ControlType.ProgrammaticName -eq "ControlType.$type" -and
      $item.Current.IsEnabled -and !$item.Current.IsOffscreen)
  }
  $evidence = [pscustomobject]@{
    health=$health.version; architecture=$health.architecture; system=$health.system
    webviewChild=(Get-Item -LiteralPath $browser.ExecutablePath).VersionInfo.ProductVersion
    startupLog=((Get-Item -LiteralPath "$root\roaming\desktop.log").Length -gt 0)
    loggedOut=(Find-Label '\u5c1a\u672a\u767b\u5f55\u5fae\u535a' Text)
    loginButton=(Find-Label '\u767b\u5f55\u5fae\u535a' Button)
    settingsButton=(Find-Label '\u901a\u77e5\u4e0e\u7cfb\u7edf\u504f\u597d\u8bbe\u7f6e' Button)
  }
  $evidence | ConvertTo-Json -Compress
  if (!$evidence.loggedOut -or !$evidence.loginButton -or !$evidence.settingsButton -or !$evidence.startupLog) { throw }
} catch {
  Write-Output "STOP $step"
  exit 1
}
}
Write-Output 'QA_OK'
}

POWERSHELL
  } | prlctl exec "$vm" --current-user powershell.exe -NoProfile -NonInteractive -Command - |
    awk '
      { sub(/\r+$/, "") }
      $1 == "STOP" { failed = 1 }
      $1 == "QA_OK" { seen++; next }
      { print }
      END { exit (failed || seen != 1 || $0 != "QA_OK") }
    '
}

case "$action:$#" in
  probe:0|probe:1|inspect:1|selftest:1|prelaunch:1) guest "$action" ;;
  files:2|backup:2)
    [[ $2 == --dedicated ]] || exit 2
    guest "$action"
    ;;
  check-save:3)
    [[ $2 =~ ^[1-9][0-9]{0,8}$ && $3 =~ ^[a-fA-F0-9]{64}$ ]] || exit 2
    guest "$action" "$2" "$3"
    ;;
  verify:2) prepare_payload "$2"; check_stage "$stage_seal" ;;
  prepare:2)
    guest preflight
    prepare_payload "$2"
    guest prepare
    check_stage "$stage_seal"
    ;;
  *) echo "Usage: $0 [probe|selftest|prelaunch|inspect|verify RELEASE_DIR|prepare RELEASE_DIR|files --dedicated|backup --dedicated|check-save BYTES SHA256]" >&2; exit 2 ;;
esac
# Publish success only after every guest call and any Mac cleanup succeeded.
if [[ $action != verify ]]; then echo QA_OK; fi

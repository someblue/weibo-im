# Loaded in the current Windows PowerShell process. No policy changes or external scripts.
$ownerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trustedOwners = @($ownerSid,'S-1-5-18','S-1-5-32-544',
  'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464') # TrustedInstaller

function Assert-DirectoryAcl($acl, [bool]$private) {
  $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  if ($owner -notin $trustedOwners -or ($private -and $owner -ne $ownerSid)) { throw 'owner' }
  $rules = $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
  if (!$rules.Count) { throw 'empty ACL' }
  foreach ($rule in $rules) {
    if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -in $trustedOwners) { continue }
    # Inherit-only grants do not let a principal replace an existing ancestor.
    $applies = !($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)
    # Delete, delete-child, write ACL/owner/attributes, generic write/all.
    if ($private -or ($applies -and ([int]$rule.FileSystemRights -band 0x500D0150))) { throw 'access' }
  }
}

function Assert-PrivateDirectory([string]$path) {
  if ($path -notmatch '^C:\\[^:*?"/<>|]+$' -or $path -ne [IO.Path]::GetFullPath($path)) { throw 'path' }
  $dir = Get-Item -LiteralPath 'C:\' -Force
  # Enumerate one exact name at a time. Never follow a junction to find its children.
  foreach ($part in $path.Substring(3).Split('\')) {
    Assert-DirectoryAcl (Get-Acl -LiteralPath $dir.FullName) $false
    if (!$part -or $part -match '[. ]$|~[0-9]+(\.|$)') { throw 'alias' }
    $entries = $dir.GetFileSystemInfos($part)
    if ($entries.Length -ne 1 -or $entries[0].Name -ne $part -or
        $entries[0] -isnot [IO.DirectoryInfo] -or
        ($entries[0].Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'alias' }
    $dir = $entries[0]
  }
  Assert-DirectoryAcl (Get-Acl -LiteralPath $dir.FullName) $true
}

function Test-Entry([string]$path) {
  $parent = [IO.Path]::GetDirectoryName($path)
  return [IO.Directory]::GetFileSystemEntries($parent,[IO.Path]::GetFileName($path)).Length -gt 0
}

function Test-LegacyRoot($root, $temps) {
  $found = $false
  foreach ($temp in ($temps | Select-Object -Unique)) {
    if (!$temp) { throw 'missing TEMP' }
    $temp = $temp.TrimEnd('\')
    Assert-PrivateDirectory $temp
    if (("$root\").StartsWith("$temp\",[StringComparison]::OrdinalIgnoreCase) -or
        ("$temp\").StartsWith("$root\",[StringComparison]::OrdinalIgnoreCase)) { throw 'temporary root' }
    if (Test-Entry (Join-Path $temp ([IO.Path]::GetFileName($root)))) { $found = $true }
  }
  return $found
}

function Get-FolderStatus([string]$path, [string]$expected) {
  if (!$path) { return 'unknown' }
  if ($path -like '\\*' -or $path -like 'C:\Mac\*') { return 'shared' }
  if ($path -ne $expected) { return 'redirected' }
  try { Assert-PrivateDirectory $path } catch { return 'unsafe' }
  return 'local-private'
}

function Get-OutputBoundary($homeDir) {
  # DONT_VERIFY avoids opening redirected user folders or creating missing folders.
  Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices;
    public static class KnownQA {
      [DllImport("shell32.dll")] static extern int SHGetKnownFolderPath(
        ref Guid id, uint flags, IntPtr token, out IntPtr path);
      public static string Read(string key) {
        var id = new Guid(key); IntPtr path = IntPtr.Zero;
        try { return SHGetKnownFolderPath(ref id, 0x4000, IntPtr.Zero, out path) == 0
          ? Marshal.PtrToStringUni(path) : null; }
        finally { Marshal.FreeCoTaskMem(path); }
      }
    }'
  $downloads = [KnownQA]::Read('374DE290-123F-4565-9164-39C4925E467B')
  $documents = [KnownQA]::Read('FDD39AD0-238F-46AF-ADB4-6C85480369C7')
  $dl = Get-FolderStatus $downloads "$homeDir\Downloads"
  $docs = Get-FolderStatus $documents "$homeDir\Documents"
  $backup = if ($env:WEIBO_IM_DOWNLOAD_DIR -or $env:WEIBO_DESKTOP_DOWNLOAD_DIR) { 'override' } else { $dl }
  return [pscustomobject]@{ downloads=$dl; documents=$docs; backup=$backup }
}

function Assert-FileBoundary($status, $target) {
  if ($status.downloads -ne 'local-private' -or $status.documents -ne 'local-private' -or
      $status.backup -ne 'local-private') { throw 'output boundary' }
  Assert-PrivateDirectory $target
}

function Assert-EmptyDirectory($target) {
  if ([IO.Directory]::GetFileSystemEntries($target).Length) { throw 'occupied' }
}

function Assert-Sample($target, $size, $digest) {
  Assert-PrivateDirectory $target
  $files = (Get-Item -LiteralPath $target -Force).GetFileSystemInfos()
  if ($files.Length -ne 1 -or $files[0].Name -cne 'qa-sample.txt' -or
      $files[0] -isnot [IO.FileInfo] -or ($files[0].Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      (Get-Item -LiteralPath $files[0].FullName -Force).LinkType -or
      $files[0].Length -ne $size -or (Get-FileHash -LiteralPath $files[0].FullName).Hash -ne $digest) {
    throw 'unexpected output'
  }
}

function Get-Installations {
  $uninstall = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'
  foreach ($scope in @('LocalMachine','CurrentUser')) {
    foreach ($view in @('Registry64','Registry32')) {
      $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($scope,$view)
      try {
        $key = $base.OpenSubKey($uninstall)
        if (!$key) { continue }
        try {
          foreach ($name in $key.GetSubKeyNames()) {
            $entry = $key.OpenSubKey($name)
            if (!$entry) { throw 'unreadable entry' }
            try {
              if ($entry.GetValue('DisplayName') -match 'Weibo IM') { Write-Output 1 }
            } finally { $entry.Dispose() }
          }
        } finally { $key.Dispose() }
      } finally { $base.Dispose() }
    }
  }
}

function Assert-Release($root) {
  Assert-PrivateDirectory $root
  $runtime = Join-Path $root 'runtime'
  Assert-PrivateDirectory $runtime
  $exe = Join-Path $root 'weibo-im.exe'
  $node = Join-Path $runtime 'node.exe'
  $manifest = Join-Path $runtime 'manifest.json'
  foreach ($path in @($exe,$node,$manifest)) {
    if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'alias' }
  }
  if ((Get-FileHash -LiteralPath $exe).Hash -ne 'b1eaf0b8b718cbda3ec4f0be6c4e88b134d6650e58aa5b05d5901cfaafcaa077' -or
      (Get-FileHash -LiteralPath $node).Hash -ne 'd195496fd982b3eb399836039a4e94a110c887aa500d33ac3e4c0a4f347de096' -or
      (Get-FileHash -LiteralPath $manifest).Hash -ne '5471d51290afcbe7002a045398091d62ce1d8bb7e3264118ff94598dcb0eeef0') {
    throw 'release identity'
  }
  $files = (Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json).files
  $entries = @($files.PSObject.Properties)
  if ($entries.Count -ne 1919) { throw 'manifest size' }
  Assert-RuntimeFiles $runtime $entries
}

function Assert-RuntimeFiles($runtime, $entries) {
  $checked = @{}
  foreach ($entry in $entries) {
    $path = $runtime
    foreach ($part in $entry.Name.Split('/')) {
      if (!$part -or $part -in @('.','..') -or $part -match '[\\:]') { throw 'manifest path' }
      $path = Join-Path $path $part
      if (!$checked.ContainsKey($path)) {
        if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'alias' }
        $checked[$path] = $true
      }
    }
    if ((Get-FileHash -LiteralPath $path).Hash -ne $entry.Value) { throw 'runtime content' }
  }
}

function Assert-Junction($path, $target) {
  Assert-PrivateDirectory (Split-Path -LiteralPath $path)
  Assert-PrivateDirectory $target
  $entry = Get-Item -LiteralPath $path -Force
  if ($entry.LinkType -ne 'Junction' -or @($entry.Target).Count -ne 1 -or
      $entry.Target[0] -ne $target) { throw 'junction' }
}

function Assert-Prepared($root, $links, [bool]$empty) {
  Assert-PrivateDirectory $root
  foreach ($name in $links.Keys) {
    $target = Join-Path $root $name
    Assert-Junction $links[$name] $target
    if ($empty) { Assert-EmptyDirectory $target }
  }
}

function Assert-Available($root, $links) {
  foreach ($path in @($root) + @($links.Values)) {
    Assert-PrivateDirectory (Split-Path -LiteralPath $path)
    if (Test-Entry $path) { throw 'occupied' }
  }
}

function Remove-EmptyJunction($path, $target) {
  Assert-Junction $path $target
  Assert-EmptyDirectory $target
  [IO.Directory]::Delete($path, $false)
}

function Install-Payload($root, $links, $archive, $digest, [scriptblock]$verify) {
  Assert-Available $root $links
  New-Item -ItemType Directory -Path $root | Out-Null
  Assert-PrivateDirectory $root
  $copy = Join-Path $root 'payload.tar'
  [IO.File]::Copy($archive, $copy, $false)
  if ((Get-FileHash -LiteralPath $copy).Hash -ne $digest) { throw 'transfer' }
  & "$env:SystemRoot\System32\tar.exe" -xf $copy -C $root
  if ($LASTEXITCODE) { throw 'archive' }
  Remove-Item -LiteralPath $copy
  & $verify $root
  $created = @()
  try {
    foreach ($name in $links.Keys) {
      $target = Join-Path $root $name
      New-Item -ItemType Directory -Path $target | Out-Null
      Assert-PrivateDirectory $target
      Assert-PrivateDirectory (Split-Path -LiteralPath $links[$name])
      if (Test-Entry $links[$name]) { throw 'occupied' }
      New-Item -ItemType Junction -Path $links[$name] -Target $target | Out-Null
      $created += $name
    }
    Assert-Prepared $root $links $true
  } catch {
    # Never recursively delete the root or touch a link we did not create.
    foreach ($name in $created) {
      Remove-EmptyJunction $links[$name] (Join-Path $root $name)
    }
    throw
  }
}

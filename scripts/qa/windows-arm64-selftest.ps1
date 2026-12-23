# Only synthetic payloads, names and links, strictly below this invocation's fixture.
function Expect-Rejection([string]$name, [string]$reason, [scriptblock]$check) {
  try { & $check } catch {
    if ($_.Exception.Message -ne $reason) { throw }
    Write-Output "REJECT $name"
    return
  }
  throw 'unexpected acceptance'
}

function Test-Preparation {
  $temp = [IO.Path]::GetTempPath().TrimEnd('\')
  Assert-PrivateDirectory $temp
  # These descriptors exist only in memory. Never modify a directory's permissions.
  $descriptor = [Security.AccessControl.DirectorySecurity]::new()
  $descriptor.SetSecurityDescriptorSddlForm("O:${ownerSid}D:(A;;FR;;;WD)")
  Expect-Rejection 'public-parent' 'access' { Assert-DirectoryAcl $descriptor $true }
  $descriptor.SetSecurityDescriptorSddlForm("O:${ownerSid}D:(A;;0x40;;;WD)")
  Expect-Rejection 'replaceable-ancestor' 'access' { Assert-DirectoryAcl $descriptor $false }
  $descriptor.SetSecurityDescriptorSddlForm("O:SYD:(A;;FA;;;SY)")
  Expect-Rejection 'wrong-owner' 'owner' { Assert-DirectoryAcl $descriptor $true }
  $fixture = Join-Path $temp ('im-path-test-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $fixture | Out-Null
  Assert-PrivateDirectory $fixture
  $left = Join-Path $fixture 'left'
  $right = Join-Path $fixture 'right'
  $root = Join-Path $fixture 'mock-package'
  $links = [ordered]@{ one = "$left\first"; two = "$right\second" }
  $source = Join-Path $fixture 'source'
  $archive = Join-Path $fixture 'test.tar'
  $file = 'qa-sample.txt'
  $known = @($left,$right,$source)
  foreach ($dir in $known) { New-Item -ItemType Directory -Path $dir | Out-Null }
  $sample = Join-Path $source $file
  [IO.File]::WriteAllText($sample, 'sample')
  $hash = (Get-FileHash -LiteralPath $sample).Hash
  & "$env:SystemRoot\System32\tar.exe" -cf $archive -C $source $file
  if ($LASTEXITCODE) { throw 'fixture archive' }
  $digest = (Get-FileHash -LiteralPath $archive).Hash
  $verify = { param($dir) Assert-Sample $dir 6 $hash }
  $local = [pscustomobject]@{downloads='local-private';documents='local-private';backup='local-private'}
  Assert-FileBoundary $local $source
  Expect-Rejection 'shared-output' 'output boundary' {
    Assert-FileBoundary ([pscustomobject]@{downloads='shared';documents='local-private';backup='shared'}) $source
  }
  Expect-Rejection 'shared-documents' 'output boundary' {
    Assert-FileBoundary ([pscustomobject]@{downloads='local-private';documents='shared';backup='local-private'}) $source
  }
  Expect-Rejection 'wrong-bytes' 'unexpected output' { Assert-Sample $source 6 ('0' * 64) }
  Expect-Rejection 'temp-parent' 'temporary root' { Test-LegacyRoot $root @($fixture) }
  Expect-Rejection 'short-name' 'alias' { Assert-PrivateDirectory "$fixture\IMPATH~1" }
  $files = [pscustomobject]@{ 'source/qa-sample.txt'=$hash }
  Assert-RuntimeFiles $fixture @($files.PSObject.Properties)
  $files.'source/qa-sample.txt' = '0' * 64
  Expect-Rejection 'bad-runtime' 'runtime content' { Assert-RuntimeFiles $fixture @($files.PSObject.Properties) }
  Install-Payload $root $links $archive $digest $verify
  Assert-Prepared $root $links $true
  if (!(Test-LegacyRoot (Join-Path $temp 'mock-package') @($right,$fixture))) { throw 'custom TEMP' }
  Write-Output 'PASS unpack-and-recheck'
  Expect-Rejection 'existing-root' 'occupied' { Install-Payload $root $links $archive $digest $verify }
  Expect-Rejection 'existing-link' 'occupied' { Install-Payload "$fixture\other" $links $archive $digest $verify }
  Expect-Rejection 'temp-junction' 'alias' { Test-LegacyRoot "$fixture\other" @($links.one) }
  Expect-Rejection 'changed-target' 'junction' { Remove-EmptyJunction $links.one "$root\two" }
  $marker = "$root\one\marker"
  [IO.File]::WriteAllText($marker, 'sample')
  Expect-Rejection 'nonempty-launch' 'occupied' { Assert-Prepared $root $links $true }
  Expect-Rejection 'nonempty-cleanup' 'occupied' { Remove-EmptyJunction $links.one "$root\one" }
  Assert-Prepared $root $links $false
  if ((Get-FileHash -LiteralPath $marker).Hash -ne $hash) { throw 'changed marker' }
  [IO.File]::Delete($marker)
  foreach ($key in $links.Keys) { Remove-EmptyJunction $links[$key] "$root\$key" }
  $failRoot = "$fixture\interrupted"
  # Simulate an unrelated entry appearing after extraction and before link #2.
  Expect-Rejection 'second-link-collision' 'occupied' {
    Install-Payload $failRoot $links $archive $digest {
      param($dir)
      Assert-Sample $dir 6 $hash
      [IO.File]::WriteAllText($links.two, 'sample')
    }
  }
  if ((Test-Entry $links.one) -or !(Test-Entry "$failRoot\two") -or
      (Get-FileHash -LiteralPath $links.two).Hash -ne $hash) { throw 'rollback' }
  Write-Output 'PASS rollback-and-preserve'
  [IO.File]::Delete($links.two)
  foreach ($dir in @($root,$failRoot)) {
    foreach ($child in @('one','two')) {
      Assert-PrivateDirectory "$dir\$child"
      [IO.Directory]::Delete("$dir\$child",$false)
    }
  }
  foreach ($dir in @($root,$failRoot,$source)) {
    Assert-PrivateDirectory $dir
    Assert-Sample $dir 6 $hash
    [IO.File]::Delete("$dir\$file")
  }
  if ((Get-FileHash -LiteralPath $archive).Hash -ne $digest) { throw 'changed archive' }
  [IO.File]::Delete($archive)
  foreach ($dir in @($root,$failRoot,$source,$left,$right,$fixture)) {
    Assert-PrivateDirectory $dir
    [IO.Directory]::Delete($dir,$false)
  }
  if (Test-Entry $fixture) { throw 'cleanup' }
  Write-Output 'PASS fixture-removed'
}

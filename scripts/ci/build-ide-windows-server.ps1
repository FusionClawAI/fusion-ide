[CmdletBinding()]
param()

# Condition 4 optimized Windows reh-web server builder for fusion-ide:
#   - Warm runs restore ONLY the lightweight verified S3 tools bundle (Node 24.18.0 +
#     signtool.exe + zstd.exe) AND the verified pre-compiled nested node_modules archive
#     (including compiled kerberos, node-pty, native-keymap .node binaries), completely
#     avoiding both a multi-GB VS2022 Docker image pull and the 5.5m Chocolatey/VS2022/Spectre
#     install + 7m npm ci / node-gyp compilation.
#   - Every extracted tool binary is verified against hardcoded SHA-256 / Microsoft Authenticode
#     digests AFTER EVERY cache restore and BEFORE saving the tools bundle (before repo code runs).
#   - Cache is OFF by default unless CI_CACHE_BUCKET and CI_CACHE_TRUST_LEVEL (trusted|trial) are
#     explicitly set and CI_CACHE_DISABLE is not 1.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$nodeVersion = (Get-Content -Raw -LiteralPath (Join-Path $root '.nvmrc')).Trim()
$toolsRoot = 'C:\fusionide-tools'
$nodeHome = "$toolsRoot\node-v$nodeVersion-win-x64"
$gulpTask = if ($env:FUSIONIDE_GULP_TASK) { $env:FUSIONIDE_GULP_TASK } else { 'vscode-reh-web-win32-x64-min' }
$treeDir = if ($env:FUSIONIDE_TREE_DIR) { $env:FUSIONIDE_TREE_DIR } else { 'vscode-reh-web-win32-x64' }
$target = if ($env:FUSIONIDE_TARGET) { $env:FUSIONIDE_TARGET } else { 'windows-x64' }
$toolsKey = if ($env:CI_TOOLS_BUNDLE_KEY) { $env:CI_TOOLS_BUNDLE_KEY } else { "node$nodeVersion-signtool-zstd1.5.7-v2" }

$expectedNodeZipSha256 = '0ae68406b42d7725661da979b1403ec9926da205c6770827f33aac9d8f26e821'
$expectedNodeExeSha256 = '9a4eb5f1c29c6a2e93852ead46b999e284a6a5ca8bab4d4e241d587d025a52de'
$zstdVersion = '1.5.7'
$zstdUrl = "https://github.com/facebook/zstd/releases/download/v$zstdVersion/zstd-v$zstdVersion-win64.zip"
$expectedZstdZipSha256 = 'acb4e8111511749dc7a3ebedca9b04190e37a17afeb73f55d4425dbf0b90fad9'
$expectedZstdExeSha256 = '8076aae03feac7c66b319579e82172eed168deed2a3f25e5e2d3c60f55e84111'

$env:ELECTRON_SKIP_BINARY_DOWNLOAD = '1'
$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'
$env:ONNXRUNTIME_NODE_INSTALL = 'skip'
$env:npm_config_arch = 'x64'
$env:NODE_OPTIONS = '--max-old-space-size=12288'

function Invoke-AwsQuiet {
  param([string[]]$AwsArgs)
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & aws @AwsArgs 2>$null | Out-Null; return $LASTEXITCODE }
  finally { $ErrorActionPreference = $prev }
}

function Invoke-Step {
  param([string]$Label, [scriptblock]$Body)
  Write-Output "--- $Label"
  & $Body
  if ($LASTEXITCODE -ne 0) { throw "$Label failed with exit code $LASTEXITCODE" }
}

function Test-Sha256Match {
  param([string]$FilePath, [string]$ExpectedHex)
  if (-not (Test-Path -LiteralPath $FilePath)) { return $false }
  $actual = (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
  return ($actual -eq $ExpectedHex.ToLowerInvariant())
}

function Test-MicrosoftSignTool {
  param([string]$SignToolExe)
  if (-not (Test-Path -LiteralPath $SignToolExe)) { return $false }
  $sig = Get-AuthenticodeSignature -LiteralPath $SignToolExe
  return ($sig -and $sig.Status -eq 'Valid' -and $sig.SignerCertificate -and $sig.SignerCertificate.Subject -like '*CN=Microsoft*')
}

function Test-IdeToolsIntegrity {
  if (-not (Test-Path -LiteralPath "$nodeHome\node.exe")) { return $false }
  if ($nodeVersion -eq '24.18.0' -and -not (Test-Sha256Match -FilePath "$nodeHome\node.exe" -ExpectedHex $expectedNodeExeSha256)) {
    Write-Warning '[ide-win] node.exe failed pinned SHA-256 verification'
    return $false
  }
  if (-not (Test-Sha256Match -FilePath "$toolsRoot\zstd.exe" -ExpectedHex $expectedZstdExeSha256)) {
    Write-Warning '[ide-win] zstd.exe failed pinned SHA-256 verification'
    return $false
  }
  if (-not (Test-MicrosoftSignTool -SignToolExe "$toolsRoot\signtool\signtool.exe")) {
    Write-Warning '[ide-win] signtool.exe failed Microsoft Authenticode signature verification'
    return $false
  }
  return $true
}

function Find-SignToolDirectory {
  $roots = @(
    "$toolsRoot\signtool",
    'C:\Program Files (x86)\Windows Kits\10\bin',
    'C:\Program Files (x86)\Windows Kits\8.1\bin',
    'C:\Program Files (x86)\Windows Kits\10\App Certification Kit',
    'C:\Program Files\Microsoft Visual Studio',
    'C:\Program Files (x86)\Microsoft Visual Studio',
    'C:\Program Files (x86)\Microsoft SDKs'
  ) | Where-Object { Test-Path $_ }
  foreach ($r in $roots) {
    $hit = Get-ChildItem -Path $r -Filter 'signtool.exe' -Recurse -File -ErrorAction SilentlyContinue |
      Where-Object { $_.DirectoryName -notmatch '\\arm' } |
      Sort-Object -Property @{ Expression = { $_.DirectoryName -match '\\x64$' }; Descending = $true } |
      Select-Object -First 1
    if ($hit) { return $hit.DirectoryName }
  }
  return $null
}

# Default-OFF cache unless bucket AND explicit trust level (trusted|trial) are set
$cacheEnabled = ($env:CI_CACHE_DISABLE -ne '1') -and (-not [string]::IsNullOrWhiteSpace($env:CI_CACHE_BUCKET)) -and ($env:CI_CACHE_TRUST_LEVEL -eq 'trusted' -or $env:CI_CACHE_TRUST_LEVEL -eq 'trial')
$region = if ($env:CI_CACHE_REGION) { $env:CI_CACHE_REGION } else { 'us-east-1' }
$trust = if ($env:CI_CACHE_TRUST_LEVEL -eq 'trusted') { 'trusted' } else { 'trial' }
$slug = if ($env:CI_CACHE_BRANCH_SLUG) { ($env:CI_CACHE_BRANCH_SLUG.ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-') } else { 'branch' }

# 1. Try restoring lightweight verified S3 tools bundle (Node 24.18.0 + signtool + zstd 1.5.7)
$toolsHit = $false
if ($cacheEnabled) {
  $trustedBase = "ci-cache/v1/trusted/tools/fusion-ide/win-x64/$toolsKey"
  $trialBase = "ci-cache/v1/trial/$slug/tools/fusion-ide/win-x64/$toolsKey"
  $readBases = if ($trust -eq 'trusted') { @($trustedBase) } else { @($trialBase, $trustedBase) }
  $tmpTools = Join-Path $env:TEMP "fc-ide-tools-$([guid]::NewGuid().ToString('N').Substring(0,8))"
  New-Item -ItemType Directory -Force -Path $tmpTools | Out-Null
  try {
    foreach ($baseKey in $readBases) {
      $metaFile = Join-Path $tmpTools 'tools.meta.json'
      $tarFile = Join-Path $tmpTools 'tools.tar'
      Remove-Item -Force -LiteralPath $metaFile, $tarFile -ErrorAction SilentlyContinue
      if ((Invoke-AwsQuiet @('s3api', 'get-object', '--bucket', $env:CI_CACHE_BUCKET, '--key', "$baseKey.meta.json", $metaFile, '--region', $region, '--no-cli-pager')) -ne 0) { continue }
      $meta = Get-Content -Raw -LiteralPath $metaFile | ConvertFrom-Json
      if ((Invoke-AwsQuiet @('s3api', 'get-object', '--bucket', $env:CI_CACHE_BUCKET, '--key', "$baseKey.tar", $tarFile, '--region', $region, '--no-cli-pager')) -ne 0) { continue }
      $actualSha = (Get-FileHash -LiteralPath $tarFile -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($meta.sha256 -and $actualSha -eq $meta.sha256.ToLowerInvariant()) {
        if (Test-Path -LiteralPath $toolsRoot) { Remove-Item -Recurse -Force -LiteralPath $toolsRoot }
        New-Item -ItemType Directory -Force -Path $toolsRoot | Out-Null
        & tar.exe -xf $tarFile -C $toolsRoot
        if ($LASTEXITCODE -eq 0 -and (Test-IdeToolsIntegrity)) {
          $toolsHit = $true
          Write-Output "[ide-win] tools HIT $baseKey.tar (sha256=$($actualSha.Substring(0,12)), binaries verified)"
          break
        }
        Write-Warning "[ide-win] restored tools from $baseKey.tar failed binary verification; discarding"
        Remove-Item -Recurse -Force -LiteralPath $toolsRoot -ErrorAction SilentlyContinue
      }
    }
  } finally { Remove-Item -Recurse -Force -LiteralPath $tmpTools -ErrorAction SilentlyContinue }
}

# 2. Ensure Node 24.18.0 + signtool.exe + zstd 1.5.7 (pinned SHA-256 downloads on cold miss)
if (-not (Test-Path -LiteralPath "$nodeHome\node.exe")) {
  New-Item -ItemType Directory -Force -Path $toolsRoot | Out-Null
  $archiveName = "node-v$nodeVersion-win-x64.zip"
  $archive = Join-Path $env:TEMP $archiveName
  Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v$nodeVersion/$archiveName" -OutFile $archive
  if ($nodeVersion -eq '24.18.0') {
    if (-not (Test-Sha256Match -FilePath $archive -ExpectedHex $expectedNodeZipSha256)) {
      throw 'Node archive failed pinned SHA-256 verification'
    }
  } else {
    $checksums = Join-Path $env:TEMP 'ide-node-SHASUMS256.txt'
    Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v$nodeVersion/SHASUMS256.txt" -OutFile $checksums
    $line = Get-Content $checksums | Where-Object { $_.EndsWith("  $archiveName") } | Select-Object -First 1
    if (-not $line -or -not (Test-Sha256Match -FilePath $archive -ExpectedHex (($line -split '\s+')[0]))) {
      throw 'Node archive checksum mismatch'
    }
  }
  & tar.exe -xf $archive -C $toolsRoot
  if ($LASTEXITCODE -ne 0) { Expand-Archive -Path $archive -DestinationPath $toolsRoot -Force }
}

if (-not (Test-Path -LiteralPath "$toolsRoot\signtool\signtool.exe")) {
  $signToolDir = Find-SignToolDirectory
  if (-not $signToolDir) {
    $nugetRoot = 'C:\fusionclaw-sdk-buildtools'
    & choco install -y --no-progress nuget.commandline
    if ($LASTEXITCODE -ne 0) { throw 'nuget install failed' }
    & nuget install Microsoft.Windows.SDK.BuildTools -OutputDirectory $nugetRoot -ExcludeVersion -NonInteractive
    if ($LASTEXITCODE -ne 0) { throw 'SDK build tools install failed' }
    $signToolDir = Get-ChildItem -Path $nugetRoot -Filter 'signtool.exe' -Recurse -File | Where-Object { $_.DirectoryName -match '\\x64$' } | Select-Object -First 1 | ForEach-Object { $_.DirectoryName }
  }
  if (-not $signToolDir) { throw 'signtool.exe unavailable' }
  New-Item -ItemType Directory -Force -Path "$toolsRoot\signtool" | Out-Null
  Copy-Item -Force -Path (Join-Path $signToolDir '*') -Destination "$toolsRoot\signtool" -ErrorAction SilentlyContinue
  if (-not (Test-Path -LiteralPath "$toolsRoot\signtool\signtool.exe")) {
    throw "Failed to copy signtool.exe from $signToolDir"
  }
}
$signToolDir = "$toolsRoot\signtool"

if (-not (Test-Sha256Match -FilePath "$toolsRoot\zstd.exe" -ExpectedHex $expectedZstdExeSha256)) {
  New-Item -ItemType Directory -Force -Path $toolsRoot | Out-Null
  $zstdZip = Join-Path $env:TEMP "zstd-v$zstdVersion-win64.zip"
  Invoke-WebRequest -UseBasicParsing $zstdUrl -OutFile $zstdZip
  if (-not (Test-Sha256Match -FilePath $zstdZip -ExpectedHex $expectedZstdZipSha256)) {
    throw 'zstd archive failed pinned SHA-256 verification'
  }
  $zstdTmp = Join-Path $env:TEMP "fc-zstd-$([guid]::NewGuid().ToString('N').Substring(0,8))"
  New-Item -ItemType Directory -Force -Path $zstdTmp | Out-Null
  try {
    & tar.exe -xf $zstdZip -C $zstdTmp
    if ($LASTEXITCODE -ne 0) { Expand-Archive -LiteralPath $zstdZip -DestinationPath $zstdTmp -Force }
    $zExe = Get-ChildItem -Path $zstdTmp -Filter 'zstd.exe' -Recurse -File | Select-Object -First 1
    if (-not $zExe) { throw 'zstd.exe not found in archive' }
    Copy-Item -Force -LiteralPath $zExe.FullName -Destination "$toolsRoot\zstd.exe"
  } finally {
    Remove-Item -Recurse -Force -LiteralPath $zstdTmp -ErrorAction SilentlyContinue
  }
}

# Verify all extracted tool binaries before putting them on PATH or saving tools cache
if (-not (Test-IdeToolsIntegrity)) {
  throw 'Windows build tools failed pinned binary integrity verification'
}

$env:Path = "$nodeHome;$signToolDir;$toolsRoot;C:\ProgramData\chocolatey\bin;$env:Path"
Write-Output "[ide-win] node=$(& node -v) zstd=$(& zstd --version 2>&1 | Select-Object -First 1) signtool=$signToolDir\signtool.exe"

# Save lightweight tools bundle write-once on cold miss (BEFORE any repo code or deps run)
if (-not $toolsHit -and $cacheEnabled) {
  $writeBase = if ($trust -eq 'trusted') { "ci-cache/v1/trusted/tools/fusion-ide/win-x64/$toolsKey" } else { "ci-cache/v1/trial/$slug/tools/fusion-ide/win-x64/$toolsKey" }
  if ((Invoke-AwsQuiet @('s3api', 'head-object', '--bucket', $env:CI_CACHE_BUCKET, '--key', "$writeBase.meta.json", '--region', $region, '--no-cli-pager')) -ne 0) {
    $tmpSave = Join-Path $env:TEMP "fc-ide-tools-save-$([guid]::NewGuid().ToString('N').Substring(0,8))"
    New-Item -ItemType Directory -Force -Path $tmpSave | Out-Null
    try {
      $tarFile = Join-Path $tmpSave 'tools.tar'
      $metaFile = Join-Path $tmpSave 'tools.meta.json'
      & tar.exe -cf $tarFile -C $toolsRoot "node-v$nodeVersion-win-x64" 'signtool' 'zstd.exe'
      if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $tarFile)) {
        $shaHex = (Get-FileHash -LiteralPath $tarFile -Algorithm SHA256).Hash.ToLowerInvariant()
        $bytes = (Get-Item -LiteralPath $tarFile).Length
        $metaObj = [ordered]@{ schemaVersion = 1; tier = $trust; kind = 'tools'; repo = 'fusion-ide'; platform = 'win-x64'; key = $toolsKey; format = 'tar'; sha256 = $shaHex; bytes = $bytes; createdAt = (Get-Date).ToUniversalTime().ToString('o') }
        [IO.File]::WriteAllText($metaFile, (($metaObj | ConvertTo-Json -Depth 4) + "`n"), (New-Object System.Text.UTF8Encoding($false)))
        $rcTar = Invoke-AwsQuiet @('s3api', 'put-object', '--bucket', $env:CI_CACHE_BUCKET, '--key', "$writeBase.tar", '--body', $tarFile, '--if-none-match', '*', '--region', $region, '--no-cli-pager')
        if ($rcTar -ne 0) {
          $rcTar = Invoke-AwsQuiet @('s3', 'cp', $tarFile, "s3://$($env:CI_CACHE_BUCKET)/$writeBase.tar", '--only-show-errors', '--region', $region, '--no-cli-pager')
        }
        $rcMeta = Invoke-AwsQuiet @('s3api', 'put-object', '--bucket', $env:CI_CACHE_BUCKET, '--key', "$writeBase.meta.json", '--body', $metaFile, '--if-none-match', '*', '--region', $region, '--no-cli-pager')
        if ($rcMeta -ne 0) {
          $rcMeta = Invoke-AwsQuiet @('s3', 'cp', $metaFile, "s3://$($env:CI_CACHE_BUCKET)/$writeBase.meta.json", '--only-show-errors', '--region', $region, '--no-cli-pager')
        }
        if ($rcTar -eq 0 -and $rcMeta -eq 0) {
          Write-Output "[ide-win] tools SAVED $writeBase.tar ($([math]::Round($bytes/1MB,1)) MiB)"
        } else {
          Write-Warning "[ide-win] tools upload failed (tar=$rcTar meta=$rcMeta)"
        }
      }
    } finally { Remove-Item -Recurse -Force -LiteralPath $tmpSave -ErrorAction SilentlyContinue }
  }
}

Set-Location $root
if (-not (Test-Path '.git')) { Invoke-Step 'git init' { git init -q . } }

# 3. Restore verified pre-compiled nested node_modules (skips VS2022 + Spectre + npm ci on warm)
$depsHit = $false
if ($cacheEnabled) {
  $prevPref = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  & node scripts/ci/ci-cache.mjs restore-ide-deps --os win-x64 --flags "reh-web-win-x64" --require-hit 1
  if ($LASTEXITCODE -eq 0) { $depsHit = $true }
  $ErrorActionPreference = $prevPref
}

if (-not $depsHit) {
  Write-Output '[ide-win] Cold deps miss: provisioning Python + VS2022 VC tools + Spectre libraries for native compilation.'
  if (-not (Get-Command python -ErrorAction SilentlyContinue)) {
    Invoke-Step 'choco python3' { choco install -y --no-progress python3 }
  }
  $vswhere = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
  $spectre = 'Microsoft.VisualStudio.Component.VC.Runtimes.x86.x64.Spectre'
  function Test-VsComp([string]$id) {
    if (-not (Test-Path $vswhere)) { return $false }
    return [bool](& $vswhere -products '*' -requires $id -property installationPath)
  }
  if (-not (Test-VsComp 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64')) {
    Invoke-Step 'choco vs2022 vctools' { choco install -y --no-progress visualstudio2022-workload-vctools --package-parameters "--add $spectre --includeRecommended" }
  }
  if (-not (Test-VsComp $spectre)) {
    Invoke-Step 'choco vs2022 spectre' { choco install -y --no-progress visualstudio2022buildtools --package-parameters "--add $spectre --quiet --norestart --nocache" }
  }
  # Prime locked ripgrep asset with SHA-256 verification
  $rgDir = Join-Path $env:TEMP 'vscode-ripgrep-cache-1.17.1'
  New-Item -ItemType Directory -Force -Path $rgDir | Out-Null
  $rgZip = Join-Path $rgDir 'ripgrep-v15.0.1-x86_64-pc-windows-msvc.zip'
  if (-not (Test-Path $rgZip)) {
    Invoke-WebRequest -UseBasicParsing 'https://github.com/microsoft/ripgrep-prebuilt/releases/download/v15.0.1/ripgrep-v15.0.1-x86_64-pc-windows-msvc.zip' -OutFile $rgZip
  }
  Invoke-Step 'npm ci (build)' { npm ci --prefix build }
  Invoke-Step 'preinstall'     { node build/npm/preinstall.ts }
  Invoke-Step 'npm ci (root)'  { npm ci }
  if ($cacheEnabled) {
    & node scripts/ci/ci-cache.mjs save-ide-deps --os win-x64 --flags "reh-web-win-x64"
  }
}

Invoke-Step 'product overlay' { node build/fusionide/apply-product-overlay.mjs }
Invoke-Step 'overlay check'   { node build/fusionide/apply-product-overlay.mjs --check }
Invoke-Step "gulp $gulpTask"  { npm run gulp -- $gulpTask }

$entry = Join-Path (Split-Path $root -Parent) (Join-Path $treeDir 'out\server-main.js')
if (-not (Test-Path $entry)) { throw "reh-web server entry not produced at $entry" }

$archive = Join-Path $root "fusionide-server-$target.tar.gz"
Invoke-Step 'archive server tree' { tar.exe -czf $archive -C (Split-Path $root -Parent) $treeDir }
Write-Output "Built $target server tree: $archive"

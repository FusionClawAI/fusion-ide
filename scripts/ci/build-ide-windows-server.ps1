[CmdletBinding()]
param()

# Condition 4 optimized Windows reh-web server builder for fusion-ide:
#   - Caches ONLY the two official SHA-256-pinned upstream zip archives (Node 24.18.0 + zstd 1.5.7)
#     in S3 (never unpacked directories), verifying every byte against hardcoded digests before
#     extracting into a clean tools directory, and verifies local/SDK signtool.exe via Microsoft
#     Authenticode.
#   - Warm runs restore the verified pre-compiled nested node_modules .tar.zst archive (55 dirs,
#     ~1.8 GiB), avoiding the 6m Python/VS2022/Spectre install + 9.5m npm ci / node-gyp compilation.
#   - Cache is OFF by default unless CI_CACHE_BUCKET and explicit CI_CACHE_TRUST_LEVEL
#     ('trusted' | 'main' | 'trial') are set and CI_CACHE_DISABLE is not 1.
#   - Tier separation (report5c-recheck #1): trusted (release) reads trusted/ ONLY (never main/ or trial/).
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

function Find-SignToolDirectory {
  $roots = @(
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

# Default-OFF cache unless bucket AND explicit trust level ('trusted' | 'main' | 'trial') are set
$cacheEnabled = ($env:CI_CACHE_DISABLE -ne '1') -and (-not [string]::IsNullOrWhiteSpace($env:CI_CACHE_BUCKET)) -and ($env:CI_CACHE_TRUST_LEVEL -eq 'trusted' -or $env:CI_CACHE_TRUST_LEVEL -eq 'main' -or $env:CI_CACHE_TRUST_LEVEL -eq 'trial')
$region = if ($env:CI_CACHE_REGION) { $env:CI_CACHE_REGION } else { 'us-east-1' }
$trust = if ($env:CI_CACHE_TRUST_LEVEL -eq 'trusted') { 'trusted' } elseif ($env:CI_CACHE_TRUST_LEVEL -eq 'main') { 'main' } else { 'trial' }
$slug = if ($env:CI_CACHE_BRANCH_SLUG) { ($env:CI_CACHE_BRANCH_SLUG.ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-') } else { 'branch' }

function Get-PinnedOfficialZip {
  param([string]$Label, [string]$Url, [string]$ArchiveName, [string]$ExpectedSha256, [string]$DestPath)
  if ($cacheEnabled) {
    $trustedKey = "ci-cache/v1/trusted/tools/fusion-ide/win-x64/official/$ArchiveName"
    $mainKey    = "ci-cache/v1/main/tools/fusion-ide/win-x64/official/$ArchiveName"
    $trialKey   = "ci-cache/v1/trial/$slug/tools/fusion-ide/win-x64/official/$ArchiveName"
    $readKeys = if ($trust -eq 'trusted') { @($trustedKey) } elseif ($trust -eq 'main') { @($mainKey, $trustedKey) } else { @($trialKey, $mainKey, $trustedKey) }
    foreach ($s3Key in $readKeys) {
      Remove-Item -Force -LiteralPath $DestPath -ErrorAction SilentlyContinue
      if ((Invoke-AwsQuiet @('s3api', 'get-object', '--bucket', $env:CI_CACHE_BUCKET, '--key', $s3Key, $DestPath, '--region', $region, '--no-cli-pager')) -ne 0) { continue }
      if (-not (Test-Sha256Match -FilePath $DestPath -ExpectedHex $ExpectedSha256)) {
        Remove-Item -Force -LiteralPath $DestPath -ErrorAction SilentlyContinue
        throw "Cached official archive $Label at $s3Key failed pinned SHA-256 verification"
      }
      Write-Output "[ide-win] HIT official $Label from $s3Key (pinned SHA-256 verified)"
      return
    }
  }
  Invoke-WebRequest -UseBasicParsing $Url -OutFile $DestPath
  if (-not (Test-Sha256Match -FilePath $DestPath -ExpectedHex $ExpectedSha256)) {
    Remove-Item -Force -LiteralPath $DestPath -ErrorAction SilentlyContinue
    throw "Official archive $Label failed pinned SHA-256 verification"
  }
  if ($cacheEnabled) {
    $writeKey = if ($trust -eq 'trusted') { "ci-cache/v1/trusted/tools/fusion-ide/win-x64/official/$ArchiveName" } elseif ($trust -eq 'main') { "ci-cache/v1/main/tools/fusion-ide/win-x64/official/$ArchiveName" } else { "ci-cache/v1/trial/$slug/tools/fusion-ide/win-x64/official/$ArchiveName" }
    if ((Invoke-AwsQuiet @('s3api', 'head-object', '--bucket', $env:CI_CACHE_BUCKET, '--key', $writeKey, '--region', $region, '--no-cli-pager')) -ne 0) {
      $shaB64 = [Convert]::ToBase64String(([System.Security.Cryptography.SHA256]::Create()).ComputeHash([IO.File]::ReadAllBytes($DestPath)))
      $rc = Invoke-AwsQuiet @('s3api', 'put-object', '--bucket', $env:CI_CACHE_BUCKET, '--key', $writeKey, '--body', $DestPath, '--content-type', 'application/zip', '--if-none-match', '*', '--checksum-algorithm', 'SHA256', '--checksum-sha256', $shaB64, '--region', $region, '--no-cli-pager')
      if ($rc -eq 0) { Write-Output "[ide-win] SAVED official $Label to $writeKey (pinned SHA-256 verified)" }
    }
  }
}

# 1. Provision official SHA-256-pinned Node + zstd into a clean tools directory (BEFORE repo code runs)
if (Test-Path -LiteralPath $toolsRoot) { Remove-Item -Recurse -Force -LiteralPath $toolsRoot }
New-Item -ItemType Directory -Force -Path $toolsRoot | Out-Null

$nodeArchiveName = "node-v$nodeVersion-win-x64.zip"
$nodeArchive = Join-Path $env:TEMP $nodeArchiveName
if ($nodeVersion -eq '24.18.0') {
  Get-PinnedOfficialZip -Label "node-$nodeVersion" -Url "https://nodejs.org/dist/v$nodeVersion/$nodeArchiveName" -ArchiveName $nodeArchiveName -ExpectedSha256 $expectedNodeZipSha256 -DestPath $nodeArchive
} else {
  Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v$nodeVersion/$nodeArchiveName" -OutFile $nodeArchive
  $checksums = Join-Path $env:TEMP 'ide-node-SHASUMS256.txt'
  Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v$nodeVersion/SHASUMS256.txt" -OutFile $checksums
  $line = Get-Content $checksums | Where-Object { $_.EndsWith("  $nodeArchiveName") } | Select-Object -First 1
  if (-not $line -or -not (Test-Sha256Match -FilePath $nodeArchive -ExpectedHex (($line -split '\s+')[0]))) { throw 'Node archive checksum mismatch' }
}
& tar.exe -xf $nodeArchive -C $toolsRoot
if ($LASTEXITCODE -ne 0) { Expand-Archive -LiteralPath $nodeArchive -DestinationPath $toolsRoot -Force }
Remove-Item -Force -LiteralPath $nodeArchive -ErrorAction SilentlyContinue
if ($nodeVersion -eq '24.18.0' -and -not (Test-Sha256Match -FilePath "$nodeHome\node.exe" -ExpectedHex $expectedNodeExeSha256)) {
  throw 'Extracted node.exe failed pinned SHA-256 verification'
}

$zstdArchiveName = "zstd-v$zstdVersion-win64.zip"
$zstdZip = Join-Path $env:TEMP $zstdArchiveName
Get-PinnedOfficialZip -Label "zstd-$zstdVersion" -Url $zstdUrl -ArchiveName $zstdArchiveName -ExpectedSha256 $expectedZstdZipSha256 -DestPath $zstdZip
$zstdTmp = Join-Path $env:TEMP "fc-zstd-$([guid]::NewGuid().ToString('N').Substring(0,8))"
New-Item -ItemType Directory -Force -Path $zstdTmp | Out-Null
try {
  & tar.exe -xf $zstdZip -C $zstdTmp
  if ($LASTEXITCODE -ne 0) { Expand-Archive -LiteralPath $zstdZip -DestinationPath $zstdTmp -Force }
  $zExe = Get-ChildItem -Path $zstdTmp -Filter 'zstd.exe' -Recurse -File | Select-Object -First 1
  if (-not $zExe) { throw 'zstd.exe not found in archive' }
  Copy-Item -Force -LiteralPath $zExe.FullName -Destination "$toolsRoot\zstd.exe"
} finally {
  Remove-Item -Recurse -Force -LiteralPath $zstdTmp, $zstdZip -ErrorAction SilentlyContinue
}
if (-not (Test-Sha256Match -FilePath "$toolsRoot\zstd.exe" -ExpectedHex $expectedZstdExeSha256)) {
  throw 'Extracted zstd.exe failed pinned SHA-256 verification'
}

# 2. Locate local Windows SDK signtool.exe (or install via NuGet) and verify Microsoft Authenticode
$signToolDir = Find-SignToolDirectory
if (-not $signToolDir) {
  $nugetRoot = 'C:\fusionclaw-sdk-buildtools'
  & choco install -y --no-progress nuget.commandline
  if ($LASTEXITCODE -ne 0) { throw 'nuget install failed' }
  & nuget install Microsoft.Windows.SDK.BuildTools -OutputDirectory $nugetRoot -ExcludeVersion -NonInteractive
  if ($LASTEXITCODE -ne 0) { throw 'SDK build tools install failed' }
  $signToolDir = Get-ChildItem -Path $nugetRoot -Filter 'signtool.exe' -Recurse -File | Where-Object { $_.DirectoryName -match '\\x64$' } | Select-Object -First 1 | ForEach-Object { $_.DirectoryName }
}
if (-not $signToolDir -or -not (Test-MicrosoftSignTool -SignToolExe (Join-Path $signToolDir 'signtool.exe'))) {
  throw 'signtool.exe unavailable or failed Microsoft Authenticode signature verification'
}

$env:Path = "$nodeHome;$signToolDir;$toolsRoot;C:\ProgramData\chocolatey\bin;$env:Path"
Write-Output "[ide-win] node=$(& node -v) zstd=$(& zstd --version 2>&1 | Select-Object -First 1) signtool=$signToolDir\signtool.exe"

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

[CmdletBinding()]
<#
.SYNOPSIS
  Build the release artifacts for one channel and publish them to GitHub Releases.

.DESCRIPTION
  Called by the channel workflows (develop, beta, stable) after the Windows
  payload has been staged. It owns everything after staging so all three
  channels publish identical artifacts with identical rules:

    1. resolve the release version and the base version to diff against,
    2. compile the Inno Setup installer from the staged payload,
    3. zip the full payload,
    4. build an incremental (delta) package from the previous release payload,
    5. write SHA256SUMS.txt over every artifact,
    6. create or update the GitHub release.

  Delta rules, in order of preference:
    - a release already on the channel with a full payload -> diff against it,
    - the tagged base release named in the tag (vX.Y.Z-next.Z from vX.Y.Z) ->
      diff against it,
    - otherwise skip the delta and publish a full package only.

  Everything is idempotent: re-running for the same tag updates the release
  instead of failing, so a failed publish can be retried safely.

.PARAMETER Channel
  develop | beta | stable. Selects the tag shape and the prerelease flag.

.PARAMETER StagingDirectory
  Directory holding the assembled payload (the output of the staging step).

.PARAMETER Tag
  The exact release tag, for example 0.8.0-beta.47178129513 or v0.8.0.

.PARAMETER RawVersion
  The semver in package.json, for example 0.8.0.

.PARAMETER Prerelease
  'true' for prereleases, 'false' for stable releases.
#>
param(
    [Parameter(Mandatory = $true)][ValidateSet('develop', 'beta', 'stable')][string]$Channel,
    [Parameter(Mandatory = $true)][string]$StagingDirectory,
    [Parameter(Mandatory = $true)][string]$Tag,
    [Parameter(Mandatory = $true)][string]$RawVersion,
    [Parameter(Mandatory = $true)][ValidateSet('true', 'false')][string]$Prerelease,
    [string]$OutputDirectory = 'output',
    [string]$InstallerScript = 'packaging/HyperFamily.iss'
)
$ErrorActionPreference = 'Stop'

if ($Tag -notmatch '^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$' -or $Tag -match '\.\.') { throw "Unsafe release tag: $Tag" }
if ($RawVersion -notmatch '^\d+\.\d+\.\d+$') { throw "package.json version is not a stable semver: $RawVersion" }
$staging = (Resolve-Path -LiteralPath $StagingDirectory).Path
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null

$payloadName = 'HyperFamily-Infrastructure-Payload-x64.zip'
$deltaName = 'HyperFamily-Infrastructure-Delta-x64.zip'
$installerName = 'HyperFamily-Infrastructure-Setup-x64.exe'
$payloadZip = Join-Path $OutputDirectory $payloadName
$deltaZip = Join-Path $OutputDirectory $deltaName

# ---------------------------------------------------------------- build info
@{ version = $Tag; commitSha = $env:GITHUB_SHA; channel = $Channel } |
    ConvertTo-Json |
    Set-Content -LiteralPath (Join-Path $staging 'build-info.json') -Encoding UTF8

# ----------------------------------------------------------------- installer
$iscc = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'
if (-not (Test-Path -LiteralPath $iscc)) { throw "Inno Setup compiler not found: $iscc" }
& $iscc "/DAppVersion=$Tag" $InstallerScript
if ($LASTEXITCODE -ne 0) { throw "Inno Setup failed with exit code $LASTEXITCODE" }
$installer = Join-Path $OutputDirectory $installerName
if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) { throw 'The Windows setup executable was not produced.' }

# ------------------------------------------------------------------ payload
if (Test-Path -LiteralPath $payloadZip) { Remove-Item -LiteralPath $payloadZip -Force }
Compress-Archive -Path (Join-Path $staging '*') -DestinationPath $payloadZip -CompressionLevel Optimal -Force

# -------------------------------------------------------------------- delta
function Get-ChannelPayload {
    param([string]$Pattern)
    $headers = @{ Authorization = "Bearer $env:GH_TOKEN"; Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28' }
    $releases = Invoke-RestMethod -Uri "https://api.github.com/repos/$env:GITHUB_REPOSITORY/releases?per_page=100" -Headers $headers
    return @($releases | Where-Object {
        -not $_.draft -and $_.tag_name -match $Pattern -and $_.tag_name -ne $Tag -and
        ($_.assets | Where-Object { $_.name -eq $payloadName }).Count -gt 0
    } | Sort-Object { [DateTime]$_.published_at } -Descending | Select-Object -First 1)
}

$baseRelease = $null
switch ($Channel) {
    'develop' { $baseRelease = Get-ChannelPayload '-develop\.' }
    'beta' { $baseRelease = Get-ChannelPayload '-beta\.' }
    'stable' { $baseRelease = Get-ChannelPayload '^v?\d+\.\d+\.\d+$' }
}

# A channel with no predecessor yet is not a dead end. The *first* beta release,
# for example, would otherwise be published full-only, and every workstation that
# installed it could never receive an incremental package -- which is exactly how
# "it downloads the whole installer instead of the changes" happens even though
# nothing is wrong with the updater. Fall back to the nearest older release on a
# lower channel: those payloads are the same sources promoted forward, so an
# installed develop build of that commit is the tree the beta delta is built from.
# The updater still requires the installed version to equal the delta's base
# exactly, so this widening can never turn into a guess.
if ($baseRelease.Count -eq 0) {
    switch ($Channel) {
        'beta' { $baseRelease = Get-ChannelPayload '-develop\.' }
        'stable' {
            $baseRelease = Get-ChannelPayload '-beta\.'
            if ($baseRelease.Count -eq 0) { $baseRelease = Get-ChannelPayload '-develop\.' }
        }
    }
    if ($baseRelease.Count -gt 0) {
        Write-Host "No previous $Channel release; building the incremental package against $($baseRelease[0].tag_name) instead."
    }
}

$deltaAvailable = 'false'
if ($baseRelease.Count -eq 0) {
    Write-Host 'No previous release payload on any channel; publishing a full package only.'
} else {
    $asset = $baseRelease[0].assets | Where-Object { $_.name -eq $payloadName } | Select-Object -First 1
    $previousZip = Join-Path $env:RUNNER_TEMP "previous-$Channel-payload.zip"
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $previousZip
    & pwsh -NoProfile -File scripts/create-delta-package.ps1 `
        -CurrentDirectory $staging `
        -PreviousPayloadZip $previousZip `
        -BaseVersion $baseRelease[0].tag_name `
        -TargetVersion $Tag `
        -OutputZip $deltaZip `
        -InfoPath (Join-Path $OutputDirectory 'DELTA-INFO.json')
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the incremental update package.' }
    if (Test-Path -LiteralPath (Join-Path $OutputDirectory 'DELTA-INFO.json')) { $deltaAvailable = 'true' }
}

# ---------------------------------------------------------------- checksums
$sums = @()
foreach ($file in @($installerName, $payloadName)) {
    $path = Join-Path $OutputDirectory $file
    $sums += "$((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash)  $file"
}
if ($deltaAvailable -eq 'true') {
    $sums += "$((Get-FileHash -LiteralPath $deltaZip -Algorithm SHA256).Hash)  $deltaName"
    $sums += "$((Get-FileHash -LiteralPath (Join-Path $OutputDirectory 'DELTA-INFO.json') -Algorithm SHA256).Hash)  DELTA-INFO.json"
}
$sums | Set-Content -LiteralPath (Join-Path $OutputDirectory 'SHA256SUMS.txt') -Encoding ASCII

# ------------------------------------------------------------------- publish
$files = @($installer, $payloadZip)
if ($deltaAvailable -eq 'true') {
    $files += $deltaZip
    $files += Join-Path $OutputDirectory 'DELTA-INFO.json'
}
$files += Join-Path $OutputDirectory 'SHA256SUMS.txt'

$existing = $null
try {
    $existing = gh release view $Tag --json tagName 2>$null | ConvertFrom-Json
} catch {
    $existing = $null
}
if ($existing) {
    Write-Host "Updating the existing release $Tag so a retried publish is idempotent."
    foreach ($file in $files) { gh release upload $Tag $file --clobber }
    gh release edit $Tag --title "HyperFamily Infrastructure $Tag" --prerelease=$Prerelease
} else {
    $cli = @('release', 'create', $Tag)
    foreach ($file in $files) { $cli += $file }
    $cli += @('--target', $env:GITHUB_SHA, '--title', "HyperFamily Infrastructure $Tag", '--generate-notes')
    if ($Prerelease -eq 'true') { $cli += '--prerelease' }
    & gh @cli
    if ($LASTEXITCODE -ne 0) { throw "gh release create failed with exit code $LASTEXITCODE" }
}

# Outputs consumed by the workflow.
"release_tag=$Tag" >> $env:GITHUB_OUTPUT
"delta_available=$deltaAvailable" >> $env:GITHUB_OUTPUT
Write-Host "Published $Tag (channel $Channel, delta=$deltaAvailable)."

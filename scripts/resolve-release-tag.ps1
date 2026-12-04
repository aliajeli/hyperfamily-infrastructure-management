[CmdletBinding()]
<#
.SYNOPSIS
  Resolve the release tag for a channel from package.json and the git history.

.DESCRIPTION
  Release tags carry their channel so the updater can tell a production build
  from a test build without guessing:

    develop -> 0.8.0-develop.<run_id>   prerelease
    beta    -> 0.8.0-beta.<run_id>      prerelease
    stable  -> v0.8.0                   full release

  `package.json` is the single source of the semantic version. The run id keeps
  two builds of the same commit distinguishable, and the stable tag is the one
  the updater's `stable` channel selects.

  Prints GitHub Actions outputs: tag, version, prerelease.
#>
param(
    [Parameter(Mandatory = $true)][ValidateSet('develop', 'beta', 'stable')][string]$Channel,
    # Not Mandatory: a mandatory parameter is demanded from the caller even when
    # it has a default, which made every invocation fail before the script ran.
    [string]$PackageJson = 'package.json'
)

$ErrorActionPreference = 'Stop'
# Echo the inputs: a bare exit code from this script previously hid the reason a
# release could not be tagged.
Write-Host "resolve-release-tag: channel=$Channel packageJson=$PackageJson cwd=$(Get-Location)"
$package = Get-Content -LiteralPath $PackageJson -Raw | ConvertFrom-Json
Write-Host "resolve-release-tag: package version=$($package.version) runId=$($env:GITHUB_RUN_ID)"
if ($package.version -notmatch '^\d+\.\d+\.\d+$') {
    throw "package.json version is not a stable semver: $($package.version)"
}
$raw = $package.version
$runId = if ($env:GITHUB_RUN_ID) { $env:GITHUB_RUN_ID } else { 'local' }

switch ($Channel) {
    'develop' { $tag = "$raw-develop.$runId"; $prerelease = 'true' }
    'beta'    { $tag = "$raw-beta.$runId";    $prerelease = 'true' }
    'stable'  { $tag = "v$raw";               $prerelease = 'false' }
}

"tag=$tag" >> $env:GITHUB_OUTPUT
"version=$raw" >> $env:GITHUB_OUTPUT
"prerelease=$prerelease" >> $env:GITHUB_OUTPUT
"channel=$Channel" >> $env:GITHUB_OUTPUT
Write-Host "Resolved $Channel release: $tag"

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$SourceDirectory,
    [Parameter(Mandatory = $true)][string]$ReleaseVersion,
    [string]$InstallRoot = (Join-Path $env:ProgramFiles 'HyperFamily\Infrastructure')
)
$ErrorActionPreference = 'Stop'
$serviceName = 'HyperFamilyInfrastructure'
$installerPath = Join-Path $PSScriptRoot 'install-service.ps1'
if ($ReleaseVersion -notmatch '^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$' -or $ReleaseVersion -match '\.\.') {
    throw 'ReleaseVersion must be a simple version identifier (1-64 safe characters; no path traversal).'
}
if (-not (Test-Path -LiteralPath $installerPath -PathType Leaf)) { throw "Service installer not found: $installerPath" }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run this script from an elevated PowerShell session.' }
$sourcePath = (Resolve-Path -LiteralPath $SourceDirectory).Path
if (-not (Test-Path -LiteralPath $sourcePath -PathType Container)) { throw "SourceDirectory is not a directory: $sourcePath" }
$rootPath = [IO.Path]::GetFullPath($InstallRoot)
$sourcePrefix = $sourcePath.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
$rootPrefix = $rootPath.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
if ($sourcePath.Equals($rootPath, [StringComparison]::OrdinalIgnoreCase) -or
    $sourcePath.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase) -or
    $rootPath.StartsWith($sourcePrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'SourceDirectory and InstallRoot must be separate trees.'
}
$releasesPath = Join-Path $rootPath 'releases'
$releasePath = Join-Path $releasesPath $ReleaseVersion
$requiredFiles = @('HyperFamily.Service.exe','runtime\node.exe','backend-dist\main.js','wwwroot\index.html','backend\db\migrations\0001_core.sql')
if (Test-Path -LiteralPath $releasePath -PathType Container) {
    # Re-running with the same version is safe only when every file is byte-identical.
    # This permits repair/restart without mutating an immutable release.
    $sourceFiles = @(Get-ChildItem -LiteralPath $sourcePath -File -Recurse | Sort-Object FullName)
    $existingFiles = @(Get-ChildItem -LiteralPath $releasePath -File -Recurse | Sort-Object FullName)
    if ($sourceFiles.Count -ne $existingFiles.Count) {
        throw "Release '$ReleaseVersion' already exists with different contents; immutable releases cannot be overwritten."
    }
    foreach ($sourceFile in $sourceFiles) {
        $relativePath = $sourceFile.FullName.Substring($sourcePath.Length).TrimStart('\','/')
        $existingFile = Join-Path $releasePath $relativePath
        if (-not (Test-Path -LiteralPath $existingFile -PathType Leaf)) {
            throw "Release '$ReleaseVersion' is immutable and differs from the supplied payload at '$relativePath'."
        }
        $sourceHash = (Get-FileHash -LiteralPath $sourceFile.FullName -Algorithm SHA256).Hash
        $existingHash = (Get-FileHash -LiteralPath $existingFile -Algorithm SHA256).Hash
        if ($sourceHash -ne $existingHash) {
            throw "Release '$ReleaseVersion' is immutable and differs from the supplied payload at '$relativePath'."
        }
    }
    foreach ($relativePath in $requiredFiles) {
        if (-not (Test-Path -LiteralPath (Join-Path $releasePath $relativePath) -PathType Leaf)) {
            throw "Existing release is incomplete; required file is missing: $relativePath"
        }
    }
    Write-Host "Verified byte-identical immutable release '$ReleaseVersion'; reusing it."
}
else {
    New-Item -ItemType Directory -Force -Path $releasesPath | Out-Null
    $stagingPath = Join-Path $releasesPath ('.staging-' + $ReleaseVersion + '-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $stagingPath | Out-Null
    try {
        Copy-Item -Path (Join-Path $sourcePath '*') -Destination $stagingPath -Recurse -Force
        foreach ($relativePath in $requiredFiles) {
            $candidate = Join-Path $stagingPath $relativePath
            if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { throw "Candidate release is incomplete; required file is missing: $relativePath" }
        }
        Move-Item -LiteralPath $stagingPath -Destination $releasePath
    }
    finally {
        if (Test-Path -LiteralPath $stagingPath) { Remove-Item -LiteralPath $stagingPath -Recurse -Force }
    }
}
try {
    & $installerPath -InstallDirectory $releasePath
    $manifestPath = Join-Path $rootPath 'active-release.json'
    $manifestTemp = Join-Path $rootPath ('.active-release-' + [Guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [ordered]@{ version=$ReleaseVersion; path=$releasePath; activatedAtUtc=[DateTime]::UtcNow.ToString('o') } |
            ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifestTemp -Encoding UTF8
        Move-Item -LiteralPath $manifestTemp -Destination $manifestPath -Force
    }
    catch {
        if (Test-Path -LiteralPath $manifestTemp) { Remove-Item -LiteralPath $manifestTemp -Force -ErrorAction SilentlyContinue }
        Write-Warning "Service is healthy on release '$ReleaseVersion', but active-release metadata could not be updated: $($_.Exception.Message)"
    }
    Write-Host "Release '$ReleaseVersion' is active at $releasePath."
}
catch {
    Write-Host 'The failed immutable candidate was retained for diagnostics; the service installer is responsible for restoring the previous service path.'
    throw
}

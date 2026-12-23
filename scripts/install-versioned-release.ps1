[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$SourceDirectory,
    [Parameter(Mandatory = $true)][string]$ReleaseVersion,
    [string]$InstallRoot = (Join-Path $env:ProgramFiles 'HyperFamily\Infrastructure'),
    [string]$StatusPath = '',
    [string]$UpdateLogPath = '',
    [ValidateSet('full','delta')][string]$PackageType = 'full',
    [string]$BaseVersion = '',
    [string]$ScheduledTaskName = ''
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

# Backward compatibility: older installed helpers invoke this new installer without
# forwarding the status/log arguments. Reuse the in-flight status written by the
# old helper so its progress and final result remain visible to the operator.
$statusCandidate = $StatusPath
if (-not $statusCandidate -and $env:ProgramData) {
    $statusCandidate = Join-Path $env:ProgramData 'HyperFamily\Infrastructure\update-status.json'
}
if ($statusCandidate -and (Test-Path -LiteralPath $statusCandidate -PathType Leaf)) {
    try {
        $previousInstallStatus = Get-Content -LiteralPath $statusCandidate -Raw | ConvertFrom-Json
        if ($previousInstallStatus.state -eq 'installing' -and [string]$previousInstallStatus.version -eq $ReleaseVersion) {
            if (-not $StatusPath) { $StatusPath = $statusCandidate }
            if (-not $UpdateLogPath -and $previousInstallStatus.helperLogPath) { $UpdateLogPath = [string]$previousInstallStatus.helperLogPath }
            if (-not $ScheduledTaskName -and $previousInstallStatus.scheduledTaskName) { $ScheduledTaskName = [string]$previousInstallStatus.scheduledTaskName }
            if ($previousInstallStatus.packageType -in @('full','delta')) { $PackageType = [string]$previousInstallStatus.packageType }
            if (-not $BaseVersion -and $previousInstallStatus.baseVersion) { $BaseVersion = [string]$previousInstallStatus.baseVersion }
        }
    } catch {
        # Status discovery is compatibility-only; the actual installation remains authoritative.
    }
}
foreach ($requiredSource in @('launcher\HyperFamily.Launcher.exe','scripts\install-launcher-protocol.ps1')) {
    if (-not (Test-Path -LiteralPath (Join-Path $sourcePath $requiredSource) -PathType Leaf)) {
        throw "Source payload is missing the native launcher component: $requiredSource"
    }
}
$rootPath = [IO.Path]::GetFullPath($InstallRoot)

# Use a .NET Framework-compatible relative-path routine: the live updater is
# launched by Windows PowerShell 5.1 on client machines.
function Get-RelativePathWithinRoot {
    param(
        [Parameter(Mandatory = $true)][string]$BaseDirectory,
        [Parameter(Mandatory = $true)][string]$TargetPath
    )
    if ([string]::IsNullOrWhiteSpace($BaseDirectory) -or [string]::IsNullOrWhiteSpace($TargetPath)) {
        throw 'A source or target path was empty while resolving a release file.'
    }
    $baseFull = [IO.Path]::GetFullPath($BaseDirectory)
    $targetFull = [IO.Path]::GetFullPath($TargetPath)
    $separator = [IO.Path]::DirectorySeparatorChar
    $basePrefix = $baseFull.TrimEnd([char[]]@([char]92, [char]47))
    if ([string]::IsNullOrEmpty($basePrefix)) {
        $basePrefix = [IO.Path]::GetPathRoot($baseFull)
    }
    if (-not $basePrefix.EndsWith([string]$separator) -and -not $basePrefix.EndsWith([string][IO.Path]::AltDirectorySeparatorChar)) {
        $basePrefix += $separator
    }
    if (-not $targetFull.StartsWith($basePrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "A release file resolved outside its source tree: $targetFull"
    }
    $relative = $targetFull.Substring($basePrefix.Length)
    if ([string]::IsNullOrWhiteSpace($relative) -or [IO.Path]::IsPathRooted($relative) -or
        ($relative.Split([char[]]@([char]92, [char]47)) -contains '..')) {
        throw "A release file resolved to an invalid relative path: $targetFull"
    }
    return $relative
}
function Write-InstallProgress {
    param(
        [Parameter(Mandatory = $true)][int]$Percent,
        [Parameter(Mandatory = $true)][string]$Phase,
        [Parameter(Mandatory = $true)][string]$Message
    )
    if (-not $StatusPath) { return }
    try {
        $previous = $null
        if (Test-Path -LiteralPath $StatusPath -PathType Leaf) {
            try { $previous = Get-Content -LiteralPath $StatusPath -Raw | ConvertFrom-Json } catch { }
        }
        $channel = 'develop'
        if ($null -ne $previous -and -not [string]::IsNullOrWhiteSpace([string]$previous.channel)) {
            $channel = [string]$previous.channel
        }
        $helperStartedAt = $null
        if ($null -ne $previous -and -not [string]::IsNullOrWhiteSpace([string]$previous.helperStartedAt)) {
            $helperStartedAt = [string]$previous.helperStartedAt
        }
        $helperExecutable = $null
        try {
            $currentProcess = Get-Process -Id $PID -ErrorAction Stop
            if ($null -ne $currentProcess) { $helperExecutable = [string]$currentProcess.Path }
        } catch { }
        $record = [ordered]@{
            state = 'installing'
            channel = $channel
            version = $ReleaseVersion
            packageType = $PackageType
            baseVersion = $BaseVersion
            phase = $Phase
            percent = [Math]::Min(94, [Math]::Max(55, $Percent))
            helperPid = $PID
            helperStartedAt = $helperStartedAt
            helperExecutable = $helperExecutable
            helperLogPath = $UpdateLogPath
            scheduledTaskName = $ScheduledTaskName
            message = $Message
            updatedAt = [DateTime]::UtcNow.ToString('o')
        }
        $temporary = $StatusPath + '.tmp'
        [IO.File]::WriteAllText($temporary, ($record | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath $temporary -Destination $StatusPath -Force
        if ($UpdateLogPath) {
            $entry = [ordered]@{ timestamp=[DateTime]::UtcNow.ToString('o'); event='install-progress'; version=$ReleaseVersion; phase=$Phase; percent=$record.percent; message=$Message }
            [IO.File]::AppendAllText($UpdateLogPath, (($entry | ConvertTo-Json -Compress) + [Environment]::NewLine), [Text.UTF8Encoding]::new($false))
        }
    } catch {
        # Progress reporting is diagnostic only and must never abort installation.
    }
}
Write-InstallProgress -Percent 56 -Phase 'preparing-launcher-permissions' -Message 'Preparing secure Native Launcher permissions.'
$sourcePrefix = $sourcePath.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
$rootPrefix = $rootPath.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
if ($sourcePath.Equals($rootPath, [StringComparison]::OrdinalIgnoreCase) -or
    $sourcePath.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase) -or
    $rootPath.StartsWith($sourcePrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'SourceDirectory and InstallRoot must be separate trees.'
}
# The Native Launcher runs in the signed-in user's interactive desktop
# session. The central service retains the private signing key; local users
# can read only the public key and edit the per-workstation app selection.
$launcherDataRoot = Join-Path $env:ProgramData 'HyperFamily\Infrastructure\launcher'
$launcherConfigRoot = Join-Path $launcherDataRoot 'config'
$launcherPrivateRoot = Join-Path $launcherDataRoot 'private'
New-Item -ItemType Directory -Force -Path $launcherDataRoot, $launcherConfigRoot, $launcherPrivateRoot | Out-Null

function Set-LauncherAcl([string]$Path, [string[]]$Grants) {
    & icacls.exe $Path /inheritance:r /grant:r @Grants | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Could not set secure Native Launcher permissions on '$Path' (icacls exit $LASTEXITCODE)." }
}
Set-LauncherAcl $launcherDataRoot @('*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F','*S-1-5-32-545:(OI)(CI)RX')
Set-LauncherAcl $launcherConfigRoot @('*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F','*S-1-5-32-545:(OI)(CI)M')
Set-LauncherAcl $launcherPrivateRoot @('*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F')

$releasesPath = Join-Path $rootPath 'releases'
# Fail before copying rather than half way through, with a message that says
# what to free rather than a bare IO exception.
try {
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($rootPath))
    if ($drive.AvailableFreeSpace -lt 512MB) {
        throw "The installation drive has only $([Math]::Round($drive.AvailableFreeSpace / 1MB)) MB free; at least 512 MB is required to stage a new release."
    }
} catch [System.ArgumentException] { }
$releasePath = Join-Path $releasesPath $ReleaseVersion
$requiredFiles = @('HyperFamily.Service.exe','runtime\node.exe','backend-dist\main.js','wwwroot\index.html','backend\db\migrations\0001_core.sql','launcher\HyperFamily.Launcher.exe','scripts\install-launcher-protocol.ps1','scripts\assemble-delta.ps1')
if (Test-Path -LiteralPath $releasePath -PathType Container) {
    # Re-running with the same version is safe only when every file is byte-identical.
    # Keep the operator informed while verifying an existing immutable candidate.
    Write-InstallProgress -Percent 60 -Phase 'verifying-release' -Message 'Verifying the existing immutable release.'
    $sourceFiles = @(Get-ChildItem -LiteralPath $sourcePath -File -Recurse | Sort-Object FullName)
    $existingFiles = @(Get-ChildItem -LiteralPath $releasePath -File -Recurse | Sort-Object FullName)
    if ($sourceFiles.Count -ne $existingFiles.Count) {
        throw "Release '$ReleaseVersion' already exists with different contents; immutable releases cannot be overwritten."
    }
    $verifiedFiles = 0
    $lastProgress = 59
    foreach ($sourceFile in $sourceFiles) {
        $relativePath = Get-RelativePathWithinRoot -BaseDirectory $sourcePath -TargetPath $sourceFile.FullName
        if ([IO.Path]::IsPathRooted($relativePath) -or $relativePath -eq '..' -or $relativePath.StartsWith('..' + [IO.Path]::DirectorySeparatorChar)) {
            throw "A release file resolved outside the source tree: $($sourceFile.FullName)"
        }
        $existingFile = Join-Path $releasePath $relativePath
        if (-not (Test-Path -LiteralPath $existingFile -PathType Leaf)) {
            throw "Release '$ReleaseVersion' is immutable and differs from the supplied payload at '$relativePath'."
        }
        $sourceHash = (Get-FileHash -LiteralPath $sourceFile.FullName -Algorithm SHA256).Hash
        $existingHash = (Get-FileHash -LiteralPath $existingFile -Algorithm SHA256).Hash
        if ($sourceHash -ne $existingHash) {
            throw "Release '$ReleaseVersion' is immutable and differs from the supplied payload at '$relativePath'."
        }
        $verifiedFiles += 1
        $percent = if ($sourceFiles.Count -gt 0) { 60 + [Math]::Floor(18 * ($verifiedFiles / $sourceFiles.Count)) } else { 78 }
        if ($percent -gt $lastProgress) {
            $lastProgress = [int]$percent
            Write-InstallProgress -Percent $lastProgress -Phase 'verifying-release' -Message ("Verified {0} of {1} immutable release files." -f $verifiedFiles, $sourceFiles.Count)
        }
    }
    foreach ($relativePath in $requiredFiles) {
        if (-not (Test-Path -LiteralPath (Join-Path $releasePath $relativePath) -PathType Leaf)) {
            throw "Existing release is incomplete; required file is missing: $relativePath"
        }
    }
    Write-InstallProgress -Percent 78 -Phase 'verifying-release' -Message 'The existing immutable release passed verification.'
    Write-Host "Verified byte-identical immutable release '$ReleaseVersion'; reusing it."
}
else {
    New-Item -ItemType Directory -Force -Path $releasesPath | Out-Null
    # Leftovers from an interrupted update are removed before a new one starts.
    # They were invisible in the UI and accumulated tens of megabytes per failed
    # attempt, so the operator saw "not enough space" long before anything else.
    Get-ChildItem -LiteralPath $releasesPath -Directory -Filter '.staging-*' -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^\.staging-' } | ForEach-Object {
            Write-Host "Removing an abandoned staging directory: $($_.Name)"
            Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
    $stagingPath = Join-Path $releasesPath ('.staging-' + $ReleaseVersion + '-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $stagingPath | Out-Null
    try {
        Write-InstallProgress -Percent 60 -Phase 'staging' -Message 'Preparing the new immutable release directory.'
        # Parent directories are created from each file's relative path below.
        # Enumerating directories separately is unnecessary (empty folders are not
        # part of the application payload) and can return incomplete provider
        # metadata on Windows runners. Build the directory tree only as files are
        # staged, keeping path validation on every copied file.
        $sourceFiles = @(Get-ChildItem -LiteralPath $sourcePath -File -Recurse -ErrorAction Stop)
        if ($sourceFiles.Count -eq 0) { throw 'The release payload contains no files.' }
        $totalBytes = [long](($sourceFiles | Measure-Object -Property Length -Sum).Sum)
        $copiedBytes = [long]0
        $lastProgress = 59
        $fileIndex = 0
        foreach ($sourceFile in $sourceFiles) {
            $fileIndex += 1
            if ($null -eq $sourceFile -or [string]::IsNullOrWhiteSpace($sourceFile.FullName)) {
                throw 'The release file enumeration returned an empty path.'
            }
            $relativePath = Get-RelativePathWithinRoot -BaseDirectory $sourcePath -TargetPath $sourceFile.FullName
            if ([IO.Path]::IsPathRooted($relativePath) -or $relativePath -eq '..' -or $relativePath.StartsWith('..' + [IO.Path]::DirectorySeparatorChar)) {
                throw "A release file resolved outside the source tree: $($sourceFile.FullName)"
            }
            $targetFile = Join-Path $stagingPath $relativePath
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($targetFile)) | Out-Null
            $copyFailure = $null
            for ($copyAttempt = 1; $copyAttempt -le 3; $copyAttempt++) {
                try {
                    [IO.File]::Copy($sourceFile.FullName, $targetFile, $true)
                    $copyFailure = $null
                    break
                }
                catch {
                    $copyFailure = $_
                    if ($copyAttempt -lt 3) {
                        Write-Warning "Staging copy of '$relativePath' failed on attempt $copyAttempt ($($_.Exception.Message)); retrying in 2 seconds."
                        Start-Sleep -Seconds 2
                    }
                }
            }
            if ($copyFailure) { throw $copyFailure.Exception }
            $copiedBytes += [long]$sourceFile.Length
            $percent = if ($totalBytes -gt 0) { 60 + [Math]::Floor(18 * ($copiedBytes / $totalBytes)) } else { 78 }
            if ($percent -gt $lastProgress) {
                $lastProgress = [int]$percent
                Write-InstallProgress -Percent $lastProgress -Phase 'staging' -Message ("Copied {0} of {1} release files." -f $fileIndex, $sourceFiles.Count)
            }
        }
        Write-InstallProgress -Percent 78 -Phase 'staging' -Message 'The release files have been copied and are ready for validation.'
        foreach ($relativePath in $requiredFiles) {
            $candidate = Join-Path $stagingPath $relativePath
            if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { throw "Candidate release is incomplete; required file is missing: $relativePath" }
        }
        # The immutable directory is promoted with a rename, so a partial copy is
        # never visible as an installed release.
        if (Test-Path -LiteralPath $releasePath) { throw "Release '$ReleaseVersion' appeared while it was being staged." }
        Write-InstallProgress -Percent 80 -Phase 'promoting' -Message 'Promoting the validated staging directory to its immutable release path.'
        Move-Item -LiteralPath $stagingPath -Destination $releasePath
    }
    finally {
        if (Test-Path -LiteralPath $stagingPath) { Remove-Item -LiteralPath $stagingPath -Recurse -Force -ErrorAction SilentlyContinue }
    }
}
try {
    Write-InstallProgress -Percent 84 -Phase 'activating' -Message 'Updating the Windows Service path and restarting the service.'
    & $installerPath -InstallDirectory $releasePath
    Write-InstallProgress -Percent 91 -Phase 'service-ready' -Message 'The Windows Service and backend health check passed.'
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

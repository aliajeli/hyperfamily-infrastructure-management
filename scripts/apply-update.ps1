[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$PayloadZip,
    [Parameter(Mandatory=$true)][string]$ReleaseVersion,
    [Parameter(Mandatory=$true)][string]$StatusPath,
    [ValidateSet('full','delta')][string]$PackageType = 'full',
    [string]$BaseVersion = '',
    [string]$LogPath = '',
    [string]$ScheduledTaskName = ''
)
$ErrorActionPreference = 'Stop'
function Remove-UpdateScheduledTask {
    if (-not $ScheduledTaskName) { return }
    try {
        $systemRoot = if ($env:SystemRoot) { $env:SystemRoot } else { 'C:\Windows' }
        $scheduler = Join-Path $systemRoot 'System32\schtasks.exe'
        if (Test-Path -LiteralPath $scheduler -PathType Leaf) {
            & $scheduler /Delete /TN $ScheduledTaskName /F *> $null
        }
    } catch { }
}
if ($ReleaseVersion -notmatch '^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$' -or $ReleaseVersion -match '\.\.') {
    Remove-UpdateScheduledTask
    throw 'Invalid release version.'
}
if ($ScheduledTaskName -and $ScheduledTaskName -notmatch '^\\HyperFamily-Infrastructure-Update-[A-Za-z0-9._-]{1,100}$') {
    throw 'Invalid scheduled task name.'
}
if (-not (Test-Path -LiteralPath $PayloadZip -PathType Leaf)) {
    Remove-UpdateScheduledTask
    throw 'Downloaded update package was not found.'
}
$script:updateCompleted = $false
$installRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
$dataRoot = Split-Path -Parent $StatusPath
$workRoot = Join-Path $dataRoot ('updates\stage-' + [Guid]::NewGuid().ToString('N'))
$expandedRoot = Join-Path $workRoot 'expanded'
$sourceRoot = $expandedRoot
if (-not $LogPath) { $LogPath = Join-Path $dataRoot ('updates\helper-' + $ReleaseVersion + '.log') }

function Protect-LogText([string]$Value) {
    if ($null -eq $Value) { return '' }
    $safe = $Value
    $safe = [regex]::Replace($safe, '(?i)("?(?:password|passwd|pwd|token|access[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key|secret)"?\s*[:=]\s*)(?:"[^"]*"|''[^'']*''|[^\s,;]+)', '$1[REDACTED]')
    $safe = [regex]::Replace($safe, '(?i)("?authorization"?\s*[:=]\s*)(?:(?:bearer|basic)\s+)?[^\s,;]+', '$1[REDACTED]')
    $safe = [regex]::Replace($safe, '(?i)\bBearer\s+[A-Za-z0-9._~+/-]+=*', 'Bearer [REDACTED]')
    $safe = [regex]::Replace($safe, '(?i)([?&](?:access_token|token|key|password|secret)=)[^&#\s]*', '$1[REDACTED]')
    if ($safe.Length -gt 16384) { $safe = $safe.Substring(0, 16384) + ' [truncated]' }
    return $safe
}

function Write-UpdateLog([string]$Event, [string]$Message, [string]$Detail = '') {
    try {
        $directory = Split-Path -Parent $LogPath
        if (-not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Force -Path $directory | Out-Null }
        if ((Test-Path -LiteralPath $LogPath -PathType Leaf) -and (Get-Item -LiteralPath $LogPath).Length -gt 5MB) {
            $rotated = $LogPath + '.1'
            if (Test-Path -LiteralPath $rotated) { Remove-Item -LiteralPath $rotated -Force }
            Move-Item -LiteralPath $LogPath -Destination $rotated -Force
        }
        $entry = [ordered]@{ timestamp=[DateTime]::UtcNow.ToString('o'); event=$Event; version=$ReleaseVersion;
            packageType=$PackageType; pid=$PID; executable=(Get-Process -Id $PID).Path; message=(Protect-LogText $Message); detail=(Protect-LogText $Detail) }
        [IO.File]::AppendAllText($LogPath, (($entry | ConvertTo-Json -Compress) + [Environment]::NewLine), [Text.UTF8Encoding]::new($false))
    } catch { }
}

function Set-UpdateStatus([string]$State, [string]$Phase, [int]$Percent, [string]$Message) {
    # Process introspection can be denied even for SYSTEM in hardened setups. A
    # failure here used to abort the whole installation, which looked like an
    # installer that silently stopped. Diagnostics must never be fatal.
    $startedAt = $null
    $executable = $null
    try { $process = Get-Process -Id $PID -ErrorAction Stop; $startedAt = $process.StartTime.ToUniversalTime().ToString('o'); $executable = $process.Path } catch { }
    $record = [ordered]@{
        state = $State; version = $ReleaseVersion; packageType = $PackageType
        baseVersion = $BaseVersion; phase = $Phase; percent = $Percent
        helperPid = $PID; helperStartedAt = $startedAt; helperExecutable = $executable; helperLogPath = $LogPath; scheduledTaskName = $ScheduledTaskName; message = (Protect-LogText $Message); updatedAt = [DateTime]::UtcNow.ToString('o')
    }
    $temporary = $StatusPath + '.tmp'
    [IO.File]::WriteAllText($temporary, ($record | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporary -Destination $StatusPath -Force
    Write-UpdateLog -Event 'phase' -Message ($Phase + ': ' + $Message)
}

function Assert-SafeArchive([string]$ArchivePath, [string]$Destination) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($ArchivePath)
    try {
        $root = [IO.Path]::GetFullPath($Destination).TrimEnd('\') + '\'
        foreach ($entry in $archive.Entries) {
            $name = $entry.FullName.Replace('/', '\')
            if ([IO.Path]::IsPathRooted($name) -or $name -match '(^|\\)\.\.(\\|$)' -or $name.Contains(':')) { throw "Unsafe path in update archive: $($entry.FullName)" }
            $resolved = [IO.Path]::GetFullPath((Join-Path $Destination $name))
            if (-not $resolved.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { throw "Update archive entry escapes extraction directory: $($entry.FullName)" }
        }
    } finally { $archive.Dispose() }
}

# Extracting is the slowest part of an install: `Expand-Archive` re-scans the file
# for an entry it already holds in its hand, and it runs in PowerShell. Both the
# safety check and the extraction therefore share one archive object and stream
# each entry straight to its destination. Contents are not touched, the order is
# the archive's own order, and no temp file is written.
function Expand-UpdateArchive([string]$ArchivePath, [string]$Destination) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($ArchivePath)
    try {
        $root = [IO.Path]::GetFullPath($Destination).TrimEnd('\')
        $prefix = $root + '\'
        foreach ($entry in $archive.Entries) {
            $name = $entry.FullName.Replace('/', '\')
            if ([IO.Path]::IsPathRooted($name) -or $name -match '(^|\\)\.\.(\\|$)' -or $name.Contains(':')) { throw "Unsafe path in update archive: $($entry.FullName)" }
            $target = [IO.Path]::GetFullPath((Join-Path $Destination $name))
            if (-not $target.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw "Update archive entry escapes extraction directory: $($entry.FullName)" }
            if ([string]::IsNullOrEmpty($entry.Name)) {
                # A directory entry.
                if (-not (Test-Path -LiteralPath $target)) { New-Item -ItemType Directory -Force -Path $target | Out-Null }
                continue
            }
            $directory = [IO.Path]::GetDirectoryName($target)
            if (-not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Force -Path $directory | Out-Null }
            # The entry's own stream is already open, so this is one sequential read
            # per file instead of a header lookup per file.
            $source = $entry.Open()
            try {
                $out = [IO.File]::Create($target)
                try { $source.CopyTo($out, 1MB) } finally { $out.Dispose() }
            } finally { $source.Dispose() }
        }
    } finally { $archive.Dispose() }
}

function Copy-ReleaseTree([string]$From, [string]$To) {
    # Directories first, then the files, so no file is written into a missing folder.
    foreach ($directory in [IO.Directory]::EnumerateDirectories($From, '*', [IO.SearchOption]::AllDirectories)) {
        $target = Join-Path $To $directory.Substring($From.Length).TrimStart('\', '/')
        [IO.Directory]::CreateDirectory($target) | Out-Null
    }
    foreach ($file in [IO.Directory]::EnumerateFiles($From, '*', [IO.SearchOption]::AllDirectories)) {
        $target = Join-Path $To $file.Substring($From.Length).TrimStart('\', '/')
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
        [IO.File]::Copy($file, $target, $true)
    }
}

function Get-Sha256([string]$Path) { return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }

function Copy-StreamBytes([IO.Stream]$Source, [IO.Stream]$Destination, [long]$Count) {
    $buffer = New-Object byte[] 65536
    $remaining = $Count
    while ($remaining -gt 0) {
        $wanted = [int][Math]::Min([long]$buffer.Length, $remaining)
        $read = $Source.Read($buffer, 0, $wanted)
        if ($read -le 0) { throw 'Unexpected end of stream while rebuilding the incremental update.' }
        $Destination.Write($buffer, 0, $read)
        $remaining -= $read
    }
}


try {
    Write-UpdateLog -Event 'started' -Message 'Update helper entered the apply script.'
    Set-UpdateStatus 'installing' 'preparing' 5 'Preparing update and validating its archive.'
    New-Item -ItemType Directory -Force -Path $expandedRoot | Out-Null
    Expand-UpdateArchive $PayloadZip $expandedRoot

    if ($PackageType -eq 'delta') {
        Set-UpdateStatus 'installing' 'assembling' 20 'Applying changed files to the current immutable release.'
        if (-not $BaseVersion -or $BaseVersion -notmatch '^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$' -or $BaseVersion -match '\.\.') { throw 'The incremental package has an invalid base version.' }
        $activeManifestPath = Join-Path $installRoot 'active-release.json'
        if (-not (Test-Path -LiteralPath $activeManifestPath -PathType Leaf)) { throw 'The active release manifest is missing; a full update is required.' }
        $active = Get-Content -LiteralPath $activeManifestPath -Raw | ConvertFrom-Json
        if ($active.version -ne $BaseVersion) {
            throw "This incremental package applies to $BaseVersion but the workstation runs $($active.version). Download the update again and choose the full package; nothing was changed."
        }
        $baseRoot = [IO.Path]::GetFullPath([string]$active.path)
        $releasesRoot = [IO.Path]::GetFullPath((Join-Path $installRoot 'releases')).TrimEnd('\') + '\'
        if (-not $baseRoot.StartsWith($releasesRoot, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $baseRoot -PathType Container)) { throw 'The active release path is outside the managed releases directory or is missing.' }
        $deltaManifestPath = Join-Path $expandedRoot 'delta-manifest.json'
        if (-not (Test-Path -LiteralPath $deltaManifestPath -PathType Leaf)) { throw 'Incremental package manifest is missing.' }
        $deltaManifest = Get-Content -LiteralPath $deltaManifestPath -Raw | ConvertFrom-Json
        if ($deltaManifest.baseVersion -ne $BaseVersion -or $deltaManifest.targetVersion -ne $ReleaseVersion) { throw 'Incremental package version metadata does not match the selected release.' }
        $sourceRoot = Join-Path $workRoot 'assembled-release'
        New-Item -ItemType Directory -Force -Path $sourceRoot | Out-Null
        # One .NET recursive copy instead of one `Copy-Item -Recurse` per top-level
        # item: the cmdlet enumerates the tree in PowerShell, which dominated the
        # install time of a delta on a release of ~4000 files.
        [IO.Directory]::CreateDirectory($sourceRoot) | Out-Null
        Copy-ReleaseTree $baseRoot $sourceRoot
        $releaseRoot = [IO.Path]::GetFullPath($sourceRoot).TrimEnd('\') + '\'
        $archiveRoot = [IO.Path]::GetFullPath($expandedRoot).TrimEnd('\') + '\'
        $basePrefix = [IO.Path]::GetFullPath($baseRoot).TrimEnd('\') + '\'

        foreach ($relative in @($deltaManifest.deletedFiles)) {
            $name = [string]$relative
            if (-not $name -or [IO.Path]::IsPathRooted($name) -or $name -match '(^|[\\/])\.\.([\\/]|$)' -or $name.Contains(':')) {
                throw "Unsafe deleted path in delta manifest: $name"
            }
            $target = [IO.Path]::GetFullPath((Join-Path $sourceRoot $name))
            if (-not $target.StartsWith($releaseRoot, [StringComparison]::OrdinalIgnoreCase)) {
                throw "Deleted path escapes release directory: $name"
            }
            if (Test-Path -LiteralPath $target -PathType Leaf) { Remove-Item -LiteralPath $target -Force }
        }

        if ($deltaManifest.schemaVersion -eq 1) {
            # Backward compatibility for previously published file-level delta packages.
            foreach ($entry in @($deltaManifest.files)) {
                $relative = [string]$entry.path
                if (-not $relative -or [IO.Path]::IsPathRooted($relative) -or $relative -match '(^|[\\/])\.\.([\\/]|$)' -or $relative.Contains(':')) {
                    throw "Unsafe file path in delta manifest: $relative"
                }
                $from = [IO.Path]::GetFullPath((Join-Path $expandedRoot $relative))
                if (-not $from.StartsWith($archiveRoot, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $from -PathType Leaf)) {
                    throw "Incremental package is missing file: $relative"
                }
                if ((Get-Sha256 $from) -ne ([string]$entry.sha256).ToLowerInvariant()) {
                    throw "SHA-256 mismatch for incremental file: $relative"
                }
                $to = [IO.Path]::GetFullPath((Join-Path $sourceRoot $relative))
                if (-not $to.StartsWith($releaseRoot, [StringComparison]::OrdinalIgnoreCase)) {
                    throw "Incremental target path escapes release directory: $relative"
                }
                New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null
                Copy-Item -LiteralPath $from -Destination $to -Force
            }
        } elseif ($deltaManifest.schemaVersion -eq 2) {
            $blockDataRelative = [string]$deltaManifest.blockDataPath
            if (-not $blockDataRelative -or [IO.Path]::IsPathRooted($blockDataRelative) -or $blockDataRelative -match '(^|[\\/])\.\.([\\/]|$)' -or $blockDataRelative.Contains(':')) {
                throw 'Incremental block-data path is unsafe.'
            }
            $blockDataPath = [IO.Path]::GetFullPath((Join-Path $expandedRoot $blockDataRelative))
            if (-not $blockDataPath.StartsWith($archiveRoot, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $blockDataPath -PathType Leaf)) {
                throw 'Incremental block-data file is missing or outside the extracted package.'
            }

            foreach ($entry in @($deltaManifest.files)) {
                $relative = [string]$entry.path
                if (-not $relative -or [IO.Path]::IsPathRooted($relative) -or $relative -match '(^|[\\/])\.\.([\\/]|$)' -or $relative.Contains(':')) {
                    throw "Unsafe file path in block-delta manifest: $relative"
                }
                $to = [IO.Path]::GetFullPath((Join-Path $sourceRoot $relative))
                if (-not $to.StartsWith($releaseRoot, [StringComparison]::OrdinalIgnoreCase)) {
                    throw "Reconstructed file path escapes the release directory: $relative"
                }
                New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null

                if ([string]$entry.mode -eq 'full') {
                    $archivePath = [string]$entry.archivePath
                    if (-not $archivePath -or [IO.Path]::IsPathRooted($archivePath) -or $archivePath -match '(^|[\\/])\.\.([\\/]|$)' -or $archivePath.Contains(':')) {
                        throw "Unsafe full-file archive path for: $relative"
                    }
                    $from = [IO.Path]::GetFullPath((Join-Path $expandedRoot $archivePath))
                    if (-not $from.StartsWith($archiveRoot, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $from -PathType Leaf)) {
                        throw "Incremental package is missing full-file content for: $relative"
                    }
                    if ((Get-Sha256 $from) -ne ([string]$entry.sha256).ToLowerInvariant()) {
                        throw "SHA-256 mismatch for full-file entry: $relative"
                    }
                    Copy-Item -LiteralPath $from -Destination $to -Force
                } elseif ([string]$entry.mode -eq 'blocks') {
                    $baseFile = [IO.Path]::GetFullPath((Join-Path $baseRoot $relative))
                    if (-not $baseFile.StartsWith($basePrefix, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $baseFile -PathType Leaf)) {
                        throw "Block-delta base file is missing: $relative"
                    }
                    $baseStream = [IO.File]::OpenRead($baseFile)
                    $patchStream = [IO.File]::OpenRead($blockDataPath)
                    $outputStream = [IO.File]::Create($to)
                    try {
                        $written = [long]0
                        foreach ($chunk in @($entry.blocks)) {
                            $offset = [long]$chunk.offset
                            $length = [long]$chunk.length
                            if ($offset -ne $written -or $length -lt 1 -or $length -gt 1048576) {
                                throw "Invalid block sequence or length while rebuilding: $relative"
                            }
                            if ([string]$chunk.source -eq 'base') {
                                $baseOffset = [long]$chunk.baseOffset
                                if ($baseOffset -lt 0 -or ($baseOffset + $length) -gt $baseStream.Length) {
                                    throw "Base block range is outside the source file: $relative"
                                }
                                $baseStream.Position = $baseOffset
                                Copy-StreamBytes $baseStream $outputStream $length
                            } elseif ([string]$chunk.source -eq 'delta') {
                                $patchOffset = [long]$chunk.patchOffset
                                if ($patchOffset -lt 0 -or ($patchOffset + $length) -gt $patchStream.Length) {
                                    throw "Patch block range is outside the delta data: $relative"
                                }
                                $patchStream.Position = $patchOffset
                                Copy-StreamBytes $patchStream $outputStream $length
                            } else {
                                throw "Unknown block source while rebuilding: $relative"
                            }
                            $written += $length
                        }
                        if ($written -ne [long]$entry.size) {
                            throw "Reconstructed file size does not match its manifest: $relative"
                        }
                    } finally {
                        $outputStream.Dispose()
                        $patchStream.Dispose()
                        $baseStream.Dispose()
                    }
                    if ((Get-Sha256 $to) -ne ([string]$entry.sha256).ToLowerInvariant()) {
                        throw "SHA-256 mismatch for reconstructed block-delta file: $relative"
                    }
                } else {
                    throw "Unsupported incremental file mode for: $relative"
                }
            }
        } else {
            throw 'Unsupported incremental package schema version.'
        }
        $buildInfoPath = Join-Path $sourceRoot 'build-info.json'
        if (-not (Test-Path -LiteralPath $buildInfoPath -PathType Leaf)) { throw 'Assembled release is missing build-info.json.' }
        $buildInfo = Get-Content -LiteralPath $buildInfoPath -Raw | ConvertFrom-Json
        if ($buildInfo.version -ne $ReleaseVersion) { throw 'Assembled release build metadata does not match the target version.' }
    } else {
        Set-UpdateStatus 'installing' 'validating' 20 'Validating the complete release payload.'
        $sourceRoot = $expandedRoot
    }

    # A copy is not free, but it does not need a second trip over the bytes: when
    # the archive is a full package the expanded tree *is* the release, so it is
    # passed on as it is. The versioned installer promotes it with a single rename,
    # which is what makes a full install finish in seconds rather than in a minute.
    # (A delta still has to be assembled file by file against the base release.)
    # The service is stopped and restarted from here on, so this page cannot be
    # refreshed by the backend until the new one is up. Say that plainly instead
    # of leaving the operator with a progress bar that looks frozen.
    Set-UpdateStatus 'installing' 'installing' 55 'Installing the new version. The Windows Service restarts now, so this page goes offline for up to a minute.'
    $installer = Join-Path $sourceRoot 'scripts\install-versioned-release.ps1'
    if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) { throw 'Versioned installer is missing from the assembled update.' }
    foreach ($required in @('HyperFamily.Service.exe','runtime\node.exe','backend-dist\main.js','wwwroot\index.html','backend\db\migrations\0001_core.sql','scripts\apply-update.ps1','build-info.json')) {
        if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot $required) -PathType Leaf)) { throw "Update package is incomplete: $required" }
    }
    & $installer -SourceDirectory $sourceRoot -ReleaseVersion $ReleaseVersion -InstallRoot $installRoot
    if ($LASTEXITCODE -ne 0) { throw "Versioned installer exited with code $LASTEXITCODE." }
    Set-UpdateStatus 'installing' 'health-check' 95 'The new service is running; waiting for its health check.'
    $script:updateCompleted = $true
    Set-UpdateStatus 'completed' 'completed' 100 'The new version is installed and the Windows Service health check passed.'
} catch {
    $message = Protect-LogText $_.Exception.Message
    $detail = Protect-LogText (($_ | Out-String).Trim())
    Write-UpdateLog -Event 'exception' -Message $message -Detail $detail
    try { Set-UpdateStatus 'error' 'failed' 100 $message } catch { }
    throw
} finally {
    Write-UpdateLog -Event 'finished' -Message 'Update helper script is exiting.'
    # Deleting a task registration does not interrupt an action that is already running.
    # This leaves no reusable SYSTEM task behind after the one-shot update completes.
    Remove-UpdateScheduledTask
    if (Test-Path -LiteralPath $workRoot) { Remove-Item -LiteralPath $workRoot -Recurse -Force -ErrorAction SilentlyContinue }
    # A verified package is only useful while it is being installed. Retaining it
    # after a failure keeps the retry cheap, but retaining it after success left
    # ~90 MB per update in ProgramData with nothing to ever remove it.
    if ($script:updateCompleted -and (Test-Path -LiteralPath $PayloadZip -PathType Leaf)) {
        try { Remove-Item -LiteralPath $PayloadZip -Force -ErrorAction Stop; Write-UpdateLog -Event 'cleanup' -Message 'Removed the installed update package.' } catch { }
    }
    $partial = $PayloadZip + '.part'
    if ($script:updateCompleted -and (Test-Path -LiteralPath $partial -PathType Leaf)) { Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue }
}

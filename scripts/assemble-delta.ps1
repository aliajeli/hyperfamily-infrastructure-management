[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$BaseDirectory,
    [Parameter(Mandatory = $true)][string]$ExpandedDirectory,
    [Parameter(Mandatory = $true)][string]$DestinationDirectory,
    [Parameter(Mandatory = $true)][string]$ManifestPath
)
$ErrorActionPreference = 'Stop'

function Get-Sha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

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

$baseRoot = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $BaseDirectory).Path)
$expandedRoot = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $ExpandedDirectory).Path)
$destinationRoot = [IO.Path]::GetFullPath($DestinationDirectory)
if (-not (Test-Path -LiteralPath $destinationRoot -PathType Container)) {
    throw "Destination directory does not exist: $destinationRoot"
}
$basePrefix = $baseRoot.TrimEnd('\') + '\'
$archivePrefix = $expandedRoot.TrimEnd('\') + '\'
$destinationPrefix = $destinationRoot.TrimEnd('\') + '\'
$manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json

if ($manifest.schemaVersion -notin @(1, 2)) { throw 'Unsupported incremental package schema version.' }

foreach ($relative in @($manifest.deletedFiles)) {
    $name = [string]$relative
    if (-not $name -or [IO.Path]::IsPathRooted($name) -or $name -match '(^|[\\/])\.\.([\\/]|$)' -or $name.Contains(':')) {
        throw "Unsafe deleted path in delta manifest: $name"
    }
    $target = [IO.Path]::GetFullPath((Join-Path $destinationRoot $name))
    if (-not $target.StartsWith($destinationPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Deleted path escapes release directory: $name"
    }
    if (Test-Path -LiteralPath $target -PathType Leaf) { Remove-Item -LiteralPath $target -Force }
}

if ($manifest.schemaVersion -eq 1) {
    foreach ($entry in @($manifest.files)) {
        $relative = [string]$entry.path
        if (-not $relative -or [IO.Path]::IsPathRooted($relative) -or $relative -match '(^|[\\/])\.\.([\\/]|$)' -or $relative.Contains(':')) {
            throw "Unsafe file path in delta manifest: $relative"
        }
        $from = [IO.Path]::GetFullPath((Join-Path $expandedRoot $relative))
        if (-not $from.StartsWith($archivePrefix, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $from -PathType Leaf)) {
            throw "Incremental package is missing file: $relative"
        }
        if ((Get-Sha256 $from) -ne ([string]$entry.sha256).ToLowerInvariant()) {
            throw "SHA-256 mismatch for incremental file: $relative"
        }
        $to = [IO.Path]::GetFullPath((Join-Path $destinationRoot $relative))
        if (-not $to.StartsWith($destinationPrefix, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Incremental target path escapes release directory: $relative"
        }
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null
        Copy-Item -LiteralPath $from -Destination $to -Force
    }
    return
}

$blockDataRelative = [string]$manifest.blockDataPath
if (-not $blockDataRelative -or [IO.Path]::IsPathRooted($blockDataRelative) -or $blockDataRelative -match '(^|[\\/])\.\.([\\/]|$)' -or $blockDataRelative.Contains(':')) {
    throw 'Incremental block-data path is unsafe.'
}
$blockDataPath = [IO.Path]::GetFullPath((Join-Path $expandedRoot $blockDataRelative))
if (-not $blockDataPath.StartsWith($archivePrefix, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $blockDataPath -PathType Leaf)) {
    throw 'Incremental block-data file is missing or outside the extracted package.'
}

foreach ($entry in @($manifest.files)) {
    $relative = [string]$entry.path
    if (-not $relative -or [IO.Path]::IsPathRooted($relative) -or $relative -match '(^|[\\/])\.\.([\\/]|$)' -or $relative.Contains(':')) {
        throw "Unsafe file path in block-delta manifest: $relative"
    }
    $to = [IO.Path]::GetFullPath((Join-Path $destinationRoot $relative))
    if (-not $to.StartsWith($destinationPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Reconstructed file path escapes the release directory: $relative"
    }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null

    if ([string]$entry.mode -eq 'full') {
        $archivePath = [string]$entry.archivePath
        if (-not $archivePath -or [IO.Path]::IsPathRooted($archivePath) -or $archivePath -match '(^|[\\/])\.\.([\\/]|$)' -or $archivePath.Contains(':')) {
            throw "Unsafe full-file archive path for: $relative"
        }
        $from = [IO.Path]::GetFullPath((Join-Path $expandedRoot $archivePath))
        if (-not $from.StartsWith($archivePrefix, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $from -PathType Leaf)) {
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

Write-Host "Rebuilt $(@($manifest.files).Count) changed files and removed $(@($manifest.deletedFiles).Count) files from a schema-v$($manifest.schemaVersion) delta."

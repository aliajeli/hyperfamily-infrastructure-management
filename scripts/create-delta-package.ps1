[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$CurrentDirectory,
    [Parameter(Mandatory=$true)][string]$PreviousPayloadZip,
    [Parameter(Mandatory=$true)][string]$BaseVersion,
    [Parameter(Mandatory=$true)][string]$TargetVersion,
    [Parameter(Mandatory=$true)][string]$OutputZip,
    [Parameter(Mandatory=$true)][string]$InfoPath
)
$ErrorActionPreference = 'Stop'
if ($BaseVersion -notmatch '^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$' -or $BaseVersion -match '\.\.') { throw 'Invalid base version.' }
if ($TargetVersion -notmatch '^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$' -or $TargetVersion -match '\.\.') { throw 'Invalid target version.' }
if (-not (Test-Path -LiteralPath $PreviousPayloadZip -PathType Leaf)) { throw 'Previous full payload was not downloaded.' }

$current = (Resolve-Path -LiteralPath $CurrentDirectory).Path
$temp = Join-Path ([IO.Path]::GetTempPath()) ('hyperfamily-delta-' + [Guid]::NewGuid().ToString('N'))
$previous = Join-Path $temp 'previous'
$delta = Join-Path $temp 'delta'
$blockSize = 32768
$blockDataRelative = '__hf_delta__/blocks.bin'
$fullFilesRelative = '__hf_delta__/files'
New-Item -ItemType Directory -Force -Path $previous, $delta | Out-Null
$sha = [Security.Cryptography.SHA256]::Create()
$blockData = [IO.MemoryStream]::new()

function Get-BlockHash([byte[]]$Bytes) {
    return [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-', '').ToLowerInvariant()
}

function Copy-StreamBytes([IO.Stream]$Source, [IO.Stream]$Destination, [long]$Count) {
    $buffer = New-Object byte[] 65536
    $remaining = $Count
    while ($remaining -gt 0) {
        $wanted = [int][Math]::Min([long]$buffer.Length, $remaining)
        $read = $Source.Read($buffer, 0, $wanted)
        if ($read -le 0) { throw 'Unexpected end of file while building a block-delta package.' }
        $Destination.Write($buffer, 0, $read)
        $remaining -= $read
    }
}

try {
    Expand-Archive -LiteralPath $PreviousPayloadZip -DestinationPath $previous -Force
    # Old installed releases use an updater that only understands schema v1.
    # Keep their first upgrade compatible; emit block deltas only once the exact
    # base payload contains the schema-v2 assembler.
    $blockModeSupported = Test-Path -LiteralPath (Join-Path $previous 'scripts\assemble-delta.ps1') -PathType Leaf
    $oldFiles = @{}
    Get-ChildItem -LiteralPath $previous -File -Recurse | ForEach-Object {
        $relative = $_.FullName.Substring($previous.Length).TrimStart('\','/')
        $oldFiles[$relative.ToLowerInvariant()] = $_
    }

    $changed = [Collections.Generic.List[object]]::new()
    $deleted = [Collections.Generic.List[string]]::new()
    $fullFileIndex = 0
    $reusedBlockBytes = [long]0
    $changedBlockBytes = [long]0
    $fullFileBytes = [long]0

    foreach ($newFile in Get-ChildItem -LiteralPath $current -File -Recurse) {
        $relative = $newFile.FullName.Substring($current.Length).TrimStart('\','/')
        $key = $relative.ToLowerInvariant()
        $oldFile = $oldFiles[$key]
        $newHash = (Get-FileHash -LiteralPath $newFile.FullName -Algorithm SHA256).Hash.ToLowerInvariant()

        if ($oldFile) {
            $oldHash = (Get-FileHash -LiteralPath $oldFile.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($oldHash -eq $newHash) { continue }
        }

        if (-not $blockModeSupported) {
            # Schema-v1 expects changed files at their original relative paths.
            $destination = Join-Path $delta $relative
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
            Copy-Item -LiteralPath $newFile.FullName -Destination $destination
            $changed.Add([ordered]@{
                path = $relative; size = $newFile.Length; sha256 = $newHash
            })
            $fullFileBytes += $newFile.Length
            continue
        }

        if (-not $oldFile -or $newFile.Length -lt $blockSize) {
            $fullFileIndex++
            $archivePath = $fullFilesRelative + '/' + $fullFileIndex.ToString('D6') + '.bin'
            $destination = Join-Path $delta $archivePath
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
            Copy-Item -LiteralPath $newFile.FullName -Destination $destination
            $changed.Add([ordered]@{
                path = $relative; mode = 'full'; size = $newFile.Length
                sha256 = $newHash; archivePath = $archivePath
            })
            $fullFileBytes += $newFile.Length
            continue
        }

        # Index the old file's fixed-size chunks by hash. A matching target
        # chunk can be copied from the immutable base release without download.
        $oldChunks = [Collections.Generic.Dictionary[string,long]]::new([StringComparer]::Ordinal)
        $oldStream = [IO.File]::OpenRead($oldFile.FullName)
        try {
            $oldOffset = [long]0
            while ($oldOffset -lt $oldStream.Length) {
                $length = [int][Math]::Min([long]$blockSize, $oldStream.Length - $oldOffset)
                $bytes = New-Object byte[] $length
                $read = $oldStream.Read($bytes, 0, $length)
                if ($read -ne $length) { throw "Could not read the base file completely: $relative" }
                $digest = Get-BlockHash $bytes
                if (-not $oldChunks.ContainsKey($digest)) { $oldChunks.Add($digest, $oldOffset) }
                $oldOffset += $length
            }
        } finally { $oldStream.Dispose() }

        $filePatch = [IO.MemoryStream]::new()
        $fileBlocks = [Collections.Generic.List[object]]::new()
        $fileReusedBlockBytes = [long]0
        $fileChangedBlockBytes = [long]0
        $targetStream = [IO.File]::OpenRead($newFile.FullName)
        try {
            $targetOffset = [long]0
            while ($targetOffset -lt $targetStream.Length) {
                $length = [int][Math]::Min([long]$blockSize, $targetStream.Length - $targetOffset)
                $bytes = New-Object byte[] $length
                $read = $targetStream.Read($bytes, 0, $length)
                if ($read -ne $length) { throw "Could not read the target file completely: $relative" }
                $digest = Get-BlockHash $bytes
                if ($oldChunks.ContainsKey($digest)) {
                    $fileBlocks.Add([ordered]@{
                        offset = $targetOffset; length = $length; source = 'base'
                        baseOffset = $oldChunks[$digest]
                    })
                    $fileReusedBlockBytes += $length
                } else {
                    $patchOffset = $filePatch.Length
                    $filePatch.Write($bytes, 0, $length)
                    $fileBlocks.Add([ordered]@{
                        offset = $targetOffset; length = $length; source = 'delta'
                        patchOffset = $patchOffset
                    })
                    $fileChangedBlockBytes += $length
                }
                $targetOffset += $length
            }
        } finally { $targetStream.Dispose() }

        # If most of the file changed, storing the complete file is smaller and
        # simpler than a block manifest. ZIP compression is applied afterwards.
        if ($filePatch.Length -ge [long]($newFile.Length * 0.85) -or $fileBlocks.Count -eq 0) {
            $filePatch.Dispose()
            $fullFileIndex++
            $archivePath = $fullFilesRelative + '/' + $fullFileIndex.ToString('D6') + '.bin'
            $destination = Join-Path $delta $archivePath
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
            Copy-Item -LiteralPath $newFile.FullName -Destination $destination
            $changed.Add([ordered]@{
                path = $relative; mode = 'full'; size = $newFile.Length
                sha256 = $newHash; archivePath = $archivePath
            })
            $fullFileBytes += $newFile.Length
        } else {
            $reusedBlockBytes += $fileReusedBlockBytes
            $changedBlockBytes += $fileChangedBlockBytes
            $patchBaseOffset = $blockData.Length
            $filePatch.Position = 0
            $filePatch.CopyTo($blockData)
            $filePatch.Dispose()
            foreach ($block in $fileBlocks) {
                if ($block.source -eq 'delta') {
                    $block.patchOffset = [long]$block.patchOffset + $patchBaseOffset
                }
            }
            $changed.Add([ordered]@{
                path = $relative; mode = 'blocks'; size = $newFile.Length
                sha256 = $newHash; blocks = @($fileBlocks)
            })
        }
    }

    foreach ($key in $oldFiles.Keys) {
        $found = Test-Path -LiteralPath (Join-Path $current $oldFiles[$key].FullName.Substring($previous.Length).TrimStart('\','/')) -PathType Leaf
        if (-not $found) {
            $deleted.Add($oldFiles[$key].FullName.Substring($previous.Length).TrimStart('\','/'))
        }
    }

    if ($blockModeSupported) {
        $blockDirectory = Join-Path $delta '__hf_delta__'
        New-Item -ItemType Directory -Force -Path $blockDirectory | Out-Null
        [IO.File]::WriteAllBytes((Join-Path $delta $blockDataRelative), $blockData.ToArray())
        $manifest = [ordered]@{
            schemaVersion = 2
            baseVersion = $BaseVersion
            targetVersion = $TargetVersion
            blockSize = $blockSize
            blockDataPath = $blockDataRelative
            files = @($changed)
            deletedFiles = @($deleted)
        }
    } else {
        $manifest = [ordered]@{
            schemaVersion = 1
            baseVersion = $BaseVersion
            targetVersion = $TargetVersion
            files = @($changed)
            deletedFiles = @($deleted)
        }
    }
    $manifest | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $delta 'delta-manifest.json') -Encoding UTF8

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    if (Test-Path -LiteralPath $OutputZip) { Remove-Item -LiteralPath $OutputZip -Force }
    [IO.Compression.ZipFile]::CreateFromDirectory($delta, $OutputZip, [IO.Compression.CompressionLevel]::Optimal, $false)
    $hash = (Get-FileHash -LiteralPath $OutputZip -Algorithm SHA256).Hash.ToLowerInvariant()
    $info = [ordered]@{
        schemaVersion = $manifest.schemaVersion
        baseVersion = $BaseVersion
        targetVersion = $TargetVersion
        assetName = 'HyperFamily-Infrastructure-Delta-x64.zip'
        size = (Get-Item -LiteralPath $OutputZip).Length
        sha256 = $hash
        changedFiles = $changed.Count
        deletedFiles = $deleted.Count
        reusedBlockBytes = $reusedBlockBytes
        changedBlockBytes = $changedBlockBytes
        fullFileBytes = $fullFileBytes
    }
    $info | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $InfoPath -Encoding UTF8
    if ($blockModeSupported) {
        Write-Host "Created block-delta package: $($info.size) bytes; changed files: $($changed.Count); deleted files: $($deleted.Count); reused blocks: $reusedBlockBytes bytes; changed blocks: $changedBlockBytes bytes; full-file entries: $fullFileBytes bytes."
    } else {
        Write-Host "Created backward-compatible schema-v1 delta package: $($info.size) bytes; changed files: $($changed.Count); deleted files: $($deleted.Count)."
    }
} finally {
    $sha.Dispose()
    $blockData.Dispose()
    if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue }
}

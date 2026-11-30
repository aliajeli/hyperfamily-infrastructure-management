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
New-Item -ItemType Directory -Force -Path $previous, $delta | Out-Null
try {
    Expand-Archive -LiteralPath $PreviousPayloadZip -DestinationPath $previous -Force
    $oldFiles = @{}
    Get-ChildItem -LiteralPath $previous -File -Recurse | ForEach-Object {
        $relative = $_.FullName.Substring($previous.Length).TrimStart('\','/')
        $oldFiles[$relative.ToLowerInvariant()] = $_
    }
    $newFiles = @{}
    Get-ChildItem -LiteralPath $current -File -Recurse | ForEach-Object {
        $relative = $_.FullName.Substring($current.Length).TrimStart('\','/')
        $newFiles[$relative.ToLowerInvariant()] = [pscustomobject]@{ path=$relative; file=$_ }
    }
    $changed = [Collections.Generic.List[object]]::new()
    foreach ($key in $newFiles.Keys) {
        $entry = $newFiles[$key]
        $old = $oldFiles[$key]
        $newHash = (Get-FileHash -LiteralPath $entry.file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        $isChanged = -not $old
        if ($old) { $oldHash = (Get-FileHash -LiteralPath $old.FullName -Algorithm SHA256).Hash.ToLowerInvariant(); $isChanged = $oldHash -ne $newHash }
        if ($isChanged) {
            $destination = Join-Path $delta $entry.path
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
            Copy-Item -LiteralPath $entry.file.FullName -Destination $destination
            $changed.Add([ordered]@{ path=$entry.path; sha256=$newHash; size=$entry.file.Length })
        }
    }
    $deleted = [Collections.Generic.List[string]]::new()
    foreach ($key in $oldFiles.Keys) { if (-not $newFiles.ContainsKey($key)) { $deleted.Add($oldFiles[$key].FullName.Substring($previous.Length).TrimStart('\','/')) } }
    $manifest = [ordered]@{ schemaVersion=1; baseVersion=$BaseVersion; targetVersion=$TargetVersion; files=@($changed); deletedFiles=@($deleted) }
    $manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $delta 'delta-manifest.json') -Encoding UTF8
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    if (Test-Path -LiteralPath $OutputZip) { Remove-Item -LiteralPath $OutputZip -Force }
    [IO.Compression.ZipFile]::CreateFromDirectory($delta, $OutputZip, [IO.Compression.CompressionLevel]::Optimal, $false)
    $hash = (Get-FileHash -LiteralPath $OutputZip -Algorithm SHA256).Hash.ToLowerInvariant()
    $info = [ordered]@{ schemaVersion=1; baseVersion=$BaseVersion; targetVersion=$TargetVersion; assetName='HyperFamily-Infrastructure-Delta-x64.zip'; size=(Get-Item -LiteralPath $OutputZip).Length; sha256=$hash }
    $info | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $InfoPath -Encoding UTF8
    Write-Host "Created delta package: $($info.size) bytes; changed files: $($changed.Count); removed files: $($deleted.Count)."
} finally { if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue } }

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$LauncherPath,
    [ValidateSet('Machine', 'CurrentUser')]
    [string]$Scope = 'Machine'
)

$ErrorActionPreference = 'Stop'
$resolvedLauncher = (Resolve-Path -LiteralPath $LauncherPath).Path
if (-not (Test-Path -LiteralPath $resolvedLauncher -PathType Leaf)) {
    throw "HyperFamily Launcher was not found: $resolvedLauncher"
}
if ([IO.Path]::GetFileName($resolvedLauncher) -ne 'HyperFamily.Launcher.exe') {
    throw 'The launcher executable must be named HyperFamily.Launcher.exe.'
}

$hive = if ($Scope -eq 'Machine') { [Microsoft.Win32.RegistryHive]::LocalMachine } else { [Microsoft.Win32.RegistryHive]::CurrentUser }
$base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, [Microsoft.Win32.RegistryView]::Registry64)
try {
    $classes = $base.CreateSubKey('Software\Classes')
    try {
        $protocol = $classes.CreateSubKey('hyperfamily-launcher')
        try {
            $protocol.SetValue('', 'URL:HyperFamily Native Launcher Protocol', [Microsoft.Win32.RegistryValueKind]::String)
            $protocol.SetValue('URL Protocol', '', [Microsoft.Win32.RegistryValueKind]::String)
            $commandKey = $protocol.CreateSubKey('shell\open\command')
            try {
                $commandKey.SetValue('', '"' + $resolvedLauncher + '" "%1"', [Microsoft.Win32.RegistryValueKind]::String)
                $commandKey.Flush()
            } finally { $commandKey.Dispose() }
            $protocol.Flush()
        } finally { $protocol.Dispose() }

        foreach ($legacyName in @('hyperfamily-winbox', 'hyperfamily-winbox-config')) {
            $legacy = $classes.OpenSubKey($legacyName)
            if ($legacy) {
                try { $description = [string]$legacy.GetValue('') }
                finally { $legacy.Dispose() }
                if ($description -like 'URL:HyperFamily Winbox*') {
                    $classes.DeleteSubKeyTree($legacyName, $false)
                }
            }
        }
    } finally { $classes.Dispose() }
} finally { $base.Dispose() }

# A marker lets the browser UI distinguish generated signing keys from a
# launcher that has actually been installed and registered on this workstation.
$launcherRoot = Join-Path $env:ProgramData 'HyperFamily\Infrastructure\launcher'
New-Item -ItemType Directory -Force -Path $launcherRoot | Out-Null
$markerPath = Join-Path $launcherRoot 'launcher-installed.json'
$markerTemp = $markerPath + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
$marker = [ordered]@{
    version = 1
    protocol = 'hyperfamily-launcher'
    executable = $resolvedLauncher
    registeredAtUtc = [DateTime]::UtcNow.ToString('o')
}
try {
    [IO.File]::WriteAllText($markerTemp, ($marker | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $markerTemp -Destination $markerPath -Force
} finally {
    if (Test-Path -LiteralPath $markerTemp) { Remove-Item -LiteralPath $markerTemp -Force -ErrorAction SilentlyContinue }
}

Write-Host "Registered hyperfamily-launcher for $Scope scope -> $resolvedLauncher"

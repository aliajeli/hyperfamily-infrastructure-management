# Register the protocol handlers machine-wide so every interactive Windows user can use them.
# Setup invokes this script elevated; executable selection itself remains per-user in HKCU.
$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'hyperfamily-winbox-launcher.ps1'
$configScriptPath = Join-Path $PSScriptRoot 'hyperfamily-winbox-configure.ps1'
if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) { throw "Launcher script not found: $scriptPath" }
if (-not (Test-Path -LiteralPath $configScriptPath -PathType Leaf)) { throw "Winbox configuration script not found: $configScriptPath" }

$launchCommand = 'powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $scriptPath + '" "%1"'
$launchKey = 'HKLM:\Software\Classes\hyperfamily-winbox'
New-Item -Path $launchKey -Force | Out-Null
Set-Item -Path $launchKey -Value 'URL:HyperFamily Winbox Protocol'
New-ItemProperty -Path $launchKey -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
New-Item -Path ($launchKey + '\shell\open\command') -Force | Out-Null
Set-Item -Path ($launchKey + '\shell\open\command') -Value $launchCommand

# Do not hide the configuration process: the native OpenFileDialog must be visible to the user.
$configCommand = 'powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Normal -File "' + $configScriptPath + '"'
$configKey = 'HKLM:\Software\Classes\hyperfamily-winbox-config'
New-Item -Path $configKey -Force | Out-Null
Set-Item -Path $configKey -Value 'URL:HyperFamily Winbox Configuration Protocol'
New-ItemProperty -Path $configKey -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
New-Item -Path ($configKey + '\shell\open\command') -Force | Out-Null
Set-Item -Path ($configKey + '\shell\open\command') -Value $configCommand

Write-Host 'HyperFamily Winbox launch and configuration protocols registered machine-wide.'

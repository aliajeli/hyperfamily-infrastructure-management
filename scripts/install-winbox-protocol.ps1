# Run once in each Windows user's interactive session.
$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'hyperfamily-winbox-launcher.ps1'
$configScriptPath = Join-Path $PSScriptRoot 'hyperfamily-winbox-configure.ps1'
if (-not (Test-Path -LiteralPath $scriptPath)) { throw "Launcher script not found: $scriptPath" }
if (-not (Test-Path -LiteralPath $configScriptPath)) { throw "Winbox configuration script not found: $configScriptPath" }
$command = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $scriptPath + '" "%1"'
$key = 'HKCU:\Software\Classes\hyperfamily-winbox'
New-Item -Path $key -Force | Out-Null
Set-Item -Path $key -Value 'URL:HyperFamily Winbox Protocol'
New-ItemProperty -Path $key -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
New-Item -Path ($key + '\shell\open\command') -Force | Out-Null
Set-Item -Path ($key + '\shell\open\command') -Value $command
$configCommand = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $configScriptPath + '"'
$configKey = 'HKCU:\Software\Classes\hyperfamily-winbox-config'
New-Item -Path $configKey -Force | Out-Null
Set-Item -Path $configKey -Value 'URL:HyperFamily Winbox Configuration Protocol'
New-ItemProperty -Path $configKey -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
New-Item -Path ($configKey + '\shell\open\command') -Force | Out-Null
Set-Item -Path ($configKey + '\shell\open\command') -Value $configCommand
Write-Host 'HyperFamily Winbox launch and configuration protocols registered for the current Windows user.'

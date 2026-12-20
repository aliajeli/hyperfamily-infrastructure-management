# Run once in each Windows user's interactive session.
$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'hyperfamily-winbox-launcher.ps1'
if (-not (Test-Path -LiteralPath $scriptPath)) { throw "Launcher script not found: $scriptPath" }
$command = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $scriptPath + '" "%1"'
$key = 'HKCU:\Software\Classes\hyperfamily-winbox'
New-Item -Path $key -Force | Out-Null
Set-Item -Path $key -Value 'URL:HyperFamily Winbox Protocol'
New-ItemProperty -Path $key -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
New-Item -Path ($key + '\shell\open\command') -Force | Out-Null
Set-Item -Path ($key + '\shell\open\command') -Value $command
Write-Host 'HyperFamily Winbox protocol registered for the current Windows user.'

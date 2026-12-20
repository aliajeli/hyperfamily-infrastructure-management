# Registers the local Winbox launcher URI scheme.
[CmdletBinding()]
param(
  [ValidateSet('Machine', 'CurrentUser')]
  [string]$Scope = 'Machine'
)

$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'hyperfamily-winbox-launcher.ps1'
if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
  throw "Winbox launcher script not found: $scriptPath"
}

$powerShellPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $powerShellPath -PathType Leaf)) {
  throw "Windows PowerShell was not found: $powerShellPath"
}

$hive = if ($Scope -eq 'Machine') {
  [Microsoft.Win32.RegistryHive]::LocalMachine
} else {
  [Microsoft.Win32.RegistryHive]::CurrentUser
}
$baseKey = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, [Microsoft.Win32.RegistryView]::Registry64)
$classesKey = $null
$protocolKey = $null
$commandKey = $null
try {
  $classesKey = $baseKey.CreateSubKey('Software\Classes')
  $protocolKey = $classesKey.CreateSubKey('hyperfamily-winbox')
  $protocolKey.SetValue('', 'URL:HyperFamily Winbox Protocol', [Microsoft.Win32.RegistryValueKind]::String)
  $protocolKey.SetValue('URL Protocol', '', [Microsoft.Win32.RegistryValueKind]::String)
  $commandKey = $protocolKey.CreateSubKey('shell\open\command')
  $command = '"' + $powerShellPath + '" -NoLogo -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $scriptPath + '" "%1"'
  $commandKey.SetValue('', $command, [Microsoft.Win32.RegistryValueKind]::String)
  $commandKey.Flush()

  $legacyPicker = $classesKey.OpenSubKey('hyperfamily-winbox-config')
  if ($legacyPicker) {
    $legacyDescription = $legacyPicker.GetValue('')
    $legacyPicker.Close()
    if ($legacyDescription -eq 'URL:HyperFamily Winbox Configuration Protocol') {
      $classesKey.DeleteSubKeyTree('hyperfamily-winbox-config', $false)
    }
  }
  Write-Host "Registered hyperfamily-winbox for $Scope scope."
}
finally {
  if ($commandKey) { $commandKey.Dispose() }
  if ($protocolKey) { $protocolKey.Dispose() }
  if ($classesKey) { $classesKey.Dispose() }
  $baseKey.Dispose()
}

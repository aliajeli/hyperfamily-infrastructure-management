<#
.SYNOPSIS
  Register and start the HyperFamily endpoint agent as a Windows Service.

.DESCRIPTION
  Manual installation fallback for client and POS machines. Run it from an
  elevated PowerShell inside the directory that contains
  HyperFamily.Agent.exe and agent-config.json.

  The service:
    - starts automatically and runs as LocalSystem (administrator context),
    - is named HyperFamilyEndpointAgent,
    - is supervised by the Windows Services Control Manager; a crash is
      restarted by the SCM's recovery settings.
#>
[CmdletBinding()]
param(
    [string]$Name = 'HyperFamilyEndpointAgent',
    [string]$DisplayName = 'HyperFamily Endpoint Agent',
    [string]$Executable = (Join-Path (Get-Location) 'HyperFamily.Agent.exe')
)
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Executable)) {
    throw "HyperFamily.Agent.exe was not found at $Executable. Publish the agent first (see agent/README.md)."
}
$config = Join-Path (Split-Path -Parent $Executable) 'agent-config.json'
if (-not (Test-Path -LiteralPath $config)) {
    Write-Warning "agent-config.json is missing beside the executable. The service will start but cannot enroll until the file exists."
}

$existing = Get-Service -Name $Name -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host "Service $Name already exists; restarting it with the current executable."
    if ($existing.Status -ne 'Stopped') { Stop-Service -Name $Name -Force }
}

$binaryPath = '"{0}"' -f (Resolve-Path -LiteralPath $Executable).Path
& sc.exe config $Name binPath= $binaryPath start= auto | Out-Null
if ($LASTEXITCODE -ne 0 -and -not $existing) {
    & sc.exe create $Name binPath= $binaryPath start= auto DisplayName= $DisplayName | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "sc.exe create failed with exit code $LASTEXITCODE. Run PowerShell elevated." }
}
# Restart after failure so a transient central-application outage does not
# leave a client silently unmonitored.
& sc.exe failure $Name reset= 86400 actions= restart/5000/restart/15000/restart/60000 | Out-Null

Start-Service -Name $Name
$service = Get-Service -Name $Name
$service.WaitForStatus('Running', [TimeSpan]::FromSeconds(20))
Write-Host "Service $($service.Name) is $($service.Status)."
Write-Host "Enrollment and heartbeat messages appear in the Windows Event Log under Application, source 'HyperFamily.Agent'."

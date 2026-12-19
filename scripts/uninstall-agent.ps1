<#
.SYNOPSIS
  Stop and remove the HyperFamily endpoint agent Windows Service.

.DESCRIPTION
  The service is deleted; the agent identity under
  %ProgramData%\HyperFamily\Agent is deliberately kept, so installing the
  agent again on this machine reuses the same identity instead of enrolling
  a duplicate. Delete that folder manually to force a fresh enrollment.
#>
[CmdletBinding()]
param([string]$Name = 'HyperFamilyEndpointAgent')
$ErrorActionPreference = 'Stop'

$service = Get-Service -Name $Name -ErrorAction SilentlyContinue
if (-not $service) {
    Write-Host "Service $Name is not installed."
    return
}
if ($service.Status -ne 'Stopped') { Stop-Service -Name $Name -Force }
& sc.exe delete $Name | Out-Null
if ($LASTEXITCODE -ne 0) { throw "sc.exe delete failed with exit code $LASTEXITCODE." }
Write-Host "Service $Name removed. Agent identity under %ProgramData%\HyperFamily\Agent was kept."

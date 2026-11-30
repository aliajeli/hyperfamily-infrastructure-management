param(
    [Parameter(Mandatory = $true)]
    [string]$InstallDirectory
)

$ErrorActionPreference = 'Stop'
$serviceName = 'HyperFamilyInfrastructure'
$installPath = (Resolve-Path -LiteralPath $InstallDirectory).Path
$serviceExe = Join-Path $installPath 'HyperFamily.Service.exe'
$nodeExe = Join-Path $installPath 'runtime\node.exe'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this script from an elevated PowerShell session.'
}
if (-not (Test-Path -LiteralPath $serviceExe -PathType Leaf)) {
    throw "Service executable not found: $serviceExe"
}
if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) {
    throw "Bundled Node.js runtime not found: $nodeExe"
}

$existing = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
if ($existing) {
    if ($existing.Status -ne 'Stopped') {
        Stop-Service -Name $serviceName -Force
        $existing.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
    }
    & sc.exe delete $serviceName | Out-Null
    Start-Sleep -Seconds 2
}

$binPath = '"' + $serviceExe + '"'
& sc.exe create $serviceName 'binPath=' $binPath 'start=' 'auto' 'DisplayName=' 'HyperFamily Infrastructure Web Service'
if ($LASTEXITCODE -ne 0) { throw "sc.exe create failed with exit code $LASTEXITCODE" }

& sc.exe description $serviceName 'Hosts the HyperFamily infrastructure management web application and API.'
& sc.exe failure $serviceName 'reset=' '86400' 'actions=' 'restart/5000/restart/15000/restart/60000'
if ($LASTEXITCODE -ne 0) { throw "Could not configure service recovery (exit $LASTEXITCODE)." }

Start-Service -Name $serviceName
(Get-Service -Name $serviceName).WaitForStatus('Running', [TimeSpan]::FromSeconds(45))
Write-Host 'HyperFamily Infrastructure service is running. Open http://127.0.0.1:4317/ in a browser.'

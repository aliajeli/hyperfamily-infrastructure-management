param(
    [Parameter(Mandatory = $true)]
    [string]$InstallDirectory
)

$ErrorActionPreference = 'Stop'
$serviceName = 'HyperFamilyInfrastructure'
$displayName = 'HyperFamily Infrastructure Web Service'
$installPath = (Resolve-Path -LiteralPath $InstallDirectory).Path
$serviceExe = Join-Path $installPath 'HyperFamily.Service.exe'
$nodeExe = Join-Path $installPath 'runtime\node.exe'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this script from an elevated PowerShell session.'
}
foreach ($requiredFile in @($serviceExe, $nodeExe, (Join-Path $installPath 'backend-dist\main.js'), (Join-Path $installPath 'wwwroot\index.html'), (Join-Path $installPath 'launcher\HyperFamily.Launcher.exe'), (Join-Path $installPath 'scripts\install-launcher-protocol.ps1'))) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        throw "Required application file not found: $requiredFile"
    }
}

function Invoke-ServiceControl {
    param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Arguments)
    & sc.exe @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Service Control Manager command failed (exit $LASTEXITCODE): sc.exe $($Arguments -join ' ')"
    }
}

$existing = Get-CimInstance Win32_Service -Filter "Name='$serviceName'" -ErrorAction SilentlyContinue
$previousBinPath = if ($existing) { $existing.PathName } else { $null }
$wasRunning = $existing -and $existing.State -eq 'Running'
if ($existing -and $wasRunning) {
    Stop-Service -Name $serviceName -Force
    (Get-Service -Name $serviceName).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
}

$newBinPath = '"' + $serviceExe + '"'
$created = $false
try {
    if ($existing) {
        Invoke-ServiceControl config $serviceName 'binPath=' $newBinPath 'start=' 'auto'
    } else {
        Invoke-ServiceControl create $serviceName 'binPath=' $newBinPath 'start=' 'auto' 'DisplayName=' $displayName
        $created = $true
    }

    Invoke-ServiceControl description $serviceName 'Hosts the HyperFamily infrastructure management web application and API.'
    Invoke-ServiceControl failure $serviceName 'reset=' '86400' 'actions=' 'restart/5000/restart/15000/restart/60000'
    Start-Service -Name $serviceName
    (Get-Service -Name $serviceName).WaitForStatus('Running', [TimeSpan]::FromSeconds(20))

    # SCM Running is not sufficient: the child backend may have failed during startup.
    $healthDeadline = (Get-Date).AddSeconds(30)
    $healthy = $false
    $lastHealthError = 'Health endpoint has not responded yet.'
    while ((Get-Date) -lt $healthDeadline) {
        try {
            $health = Invoke-RestMethod -Uri 'http://127.0.0.1:4317/health' -TimeoutSec 2
            if ($health.status -eq 'ok' -and $health.database -eq 'ready') {
                $healthy = $true
                break
            }
            $lastHealthError = "Unexpected health response: $($health | ConvertTo-Json -Compress)"
        }
        catch {
            $lastHealthError = $_.Exception.Message
        }
        Start-Sleep -Seconds 2
    }
    if (-not $healthy) {
        throw "Backend health check failed within 30 seconds. Last result: $lastHealthError"
    }

    # Register the native protocol only after the backend health check succeeds.
    # A failure enters the existing rollback path below.
    $launcherExe = Join-Path $installPath 'launcher\HyperFamily.Launcher.exe'
    $protocolInstaller = Join-Path $installPath 'scripts\install-launcher-protocol.ps1'
    & $protocolInstaller -LauncherPath $launcherExe -Scope Machine
    $protocolCommandPath = 'Registry::HKEY_LOCAL_MACHINE\Software\Classes\hyperfamily-launcher\shell\open\command'
    if (-not (Test-Path -LiteralPath $protocolCommandPath)) {
        throw 'The Native Launcher URI handler was not registered in the machine registry.'
    }
    $registeredCommand = (Get-Item -LiteralPath $protocolCommandPath).GetValue('')
    if ($registeredCommand -notlike ('*' + $launcherExe + '*') -or $registeredCommand -notlike '*"%1"*') {
        throw "The registered Native Launcher command is incorrect: $registeredCommand"
    }

    Write-Host 'HyperFamily service, backend and Native Launcher protocol are healthy. Open http://127.0.0.1:4317/ in a browser.'
}
catch {
    $installError = $_
    try {
        $service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
        if ($service -and $service.Status -ne 'Stopped') {
            Stop-Service -Name $serviceName -Force -ErrorAction SilentlyContinue
            (Get-Service -Name $serviceName).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
        }
        if ($created) {
            Invoke-ServiceControl delete $serviceName
        } elseif ($existing -and $previousBinPath) {
            Invoke-ServiceControl config $serviceName 'binPath=' $previousBinPath
            if ($wasRunning) {
                Start-Service -Name $serviceName
                (Get-Service -Name $serviceName).WaitForStatus('Running', [TimeSpan]::FromSeconds(20))

                # Do not report a successful rollback merely because SCM says Running.
                $rollbackDeadline = (Get-Date).AddSeconds(30)
                $rollbackHealthy = $false
                $lastRollbackHealthError = 'Previous backend has not responded yet.'
                while ((Get-Date) -lt $rollbackDeadline) {
                    try {
                        $rollbackHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:4317/health' -TimeoutSec 2
                        if ($rollbackHealth.status -eq 'ok' -and $rollbackHealth.database -eq 'ready') {
                            $rollbackHealthy = $true
                            break
                        }
                        $lastRollbackHealthError = "Unexpected health response: $($rollbackHealth | ConvertTo-Json -Compress)"
                    }
                    catch {
                        $lastRollbackHealthError = $_.Exception.Message
                    }
                    Start-Sleep -Seconds 2
                }
                if (-not $rollbackHealthy) {
                    throw "Previous service path was restored, but backend health did not recover within 30 seconds. Last result: $lastRollbackHealthError"
                }
                Write-Warning 'The upgrade was rejected; the previous service version was restored and passed its backend health check.'
            }
        }
    }
    catch {
        Write-Warning "Automatic rollback could not be fully verified: $($_.Exception.Message)"
    }
    throw $installError
}

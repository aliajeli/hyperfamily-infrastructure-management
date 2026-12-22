$ErrorActionPreference = 'Stop'
$serviceName = 'HyperFamilyInfrastructure'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this script from an elevated PowerShell session.'
}

$service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
if ($service) {
    if ($service.Status -ne 'Stopped') {
        Stop-Service -Name $serviceName -Force
        $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
    }
    & sc.exe delete $serviceName
    if ($LASTEXITCODE -ne 0) { throw "sc.exe delete failed with exit code $LASTEXITCODE" }
}

# Remove only HyperFamily-owned URL protocol registrations. No unrelated
# application association is modified.
$classes = [Microsoft.Win32.RegistryKey]::OpenBaseKey(
    [Microsoft.Win32.RegistryHive]::LocalMachine,
    [Microsoft.Win32.RegistryView]::Registry64
)
try {
    $classesKey = $classes.OpenSubKey('Software\Classes', $true)
    if ($classesKey) {
        try {
            foreach ($protocolName in @('hyperfamily-launcher','hyperfamily-winbox','hyperfamily-winbox-config')) {
                $protocolKey = $classesKey.OpenSubKey($protocolName)
                if ($protocolKey) {
                    try { $description = [string]$protocolKey.GetValue('') }
                    finally { $protocolKey.Dispose() }
                    if ($description -like 'URL:HyperFamily*') {
                        $classesKey.DeleteSubKeyTree($protocolName, $false)
                    }
                }
            }
        } finally { $classesKey.Dispose() }
    }
} finally { $classes.Dispose() }

Write-Host 'Service and HyperFamily URL handlers removed. Application data under ProgramData\HyperFamily\Infrastructure was intentionally preserved.'

param([Parameter(Mandatory=$true)][string]$Uri)

$ErrorActionPreference = 'Stop'

function Write-LauncherLog {
  param([string]$Message)
  try {
    $logDirectory = Join-Path $env:LOCALAPPDATA 'HyperFamily\Logs'
    New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
    Add-Content -LiteralPath (Join-Path $logDirectory 'winbox-launcher.log') -Value ("{0:u} {1}" -f (Get-Date), $Message) -Encoding UTF8
  } catch {
    # Diagnostics must never prevent the application launch.
  }
}

try {
  Write-LauncherLog ("Received URI: " + $Uri)
  $parsed = [System.Uri]::new($Uri)
  if ($parsed.Scheme -ne 'hyperfamily-winbox' -or $parsed.Host -ne 'launch') {
    throw 'Unsupported HyperFamily Winbox launch address.'
  }

  # Parse the URI without a System.Web dependency so the same script works
  # under both Windows PowerShell 5.1 (the registered handler) and PowerShell 7 (CI).
  $query = @{}
  $rawQuery = $parsed.Query.TrimStart([char]'?')
  foreach ($part in $rawQuery.Split('&')) {
    if ([string]::IsNullOrWhiteSpace($part)) { continue }
    $pair = $part.Split('=', 2)
    $key = [System.Net.WebUtility]::UrlDecode($pair[0])
    $value = if ($pair.Length -gt 1) { [System.Net.WebUtility]::UrlDecode($pair[1]) } else { '' }
    $query[$key] = $value
  }
  $exe = [string]$query['exe']
  $ip = [string]$query['ip']
  $portText = [string]$query['port']

  if ([string]::IsNullOrWhiteSpace($exe)) {
    throw 'No Winbox executable is configured. Open Settings > Device Access and select winbox.exe.'
  }
  if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    throw "Winbox executable was not found at '$exe'. Re-select Winbox on the computer running HyperFamily."
  }
  if ([IO.Path]::GetFileName($exe) -notmatch '^winbox(64)?\.exe$') {
    throw 'The selected file must be named winbox.exe or winbox64.exe.'
  }

  $port = 0
  if (-not [int]::TryParse($portText, [ref]$port) -or $port -lt 1 -or $port -gt 65535) {
    throw 'The Winbox management port is invalid.'
  }
  try {
    $parsedIp = [System.Net.IPAddress]::Parse($ip)
  } catch {
    throw 'The router management address is not a valid IPv4 address.'
  }
  if ($parsedIp.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
    throw 'The router management address is not a valid IPv4 address.'
  }

  $address = '{0}:{1}' -f $ip, $port
  $workingDirectory = [System.IO.Path]::GetDirectoryName($exe)
  Write-LauncherLog ("Starting '$exe' with address '$address'.")
  # CI exercises the real URI parsing and validation but records the launch
  # arguments instead of starting a placeholder executable.
  if (-not [string]::IsNullOrWhiteSpace($env:HYPERFAMILY_WINBOX_TEST_CAPTURE)) {
    $capturePath = $env:HYPERFAMILY_WINBOX_TEST_CAPTURE
    Set-Content -LiteralPath $capturePath -Value @($exe, $address, $workingDirectory) -Encoding UTF8
    Write-LauncherLog 'Winbox launch arguments captured by the CI test hook.'
  } else {
    $process = Start-Process -FilePath $exe -ArgumentList $address -WorkingDirectory $workingDirectory -PassThru -ErrorAction Stop
    Write-LauncherLog ("Winbox process started. PID=$($process.Id)")
  }
} catch {
  $message = $_.Exception.Message
  Write-LauncherLog ("ERROR: " + $message)

  # GitHub Actions runners are non-interactive. Never show a modal dialog there:
  # surface the exact launcher failure to the test process instead of hanging the job.
  if ($env:HYPERFAMILY_WINBOX_CI -eq '1') {
    throw
  }

  try {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show(
      $message + [Environment]::NewLine + [Environment]::NewLine + 'Diagnostic log: ' +
        (Join-Path $env:LOCALAPPDATA 'HyperFamily\Logs\winbox-launcher.log'),
      'HyperFamily - Winbox launch failed',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
  } catch {
    Write-LauncherLog ("Could not display error dialog: " + $_.Exception.Message)
  }
}

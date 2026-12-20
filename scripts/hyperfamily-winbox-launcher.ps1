param([Parameter(Mandatory=$true)][string]$Uri)
$ErrorActionPreference = 'Stop'
try {
  $parsed = [System.Uri]::new($Uri)
  if ($parsed.Scheme -ne 'hyperfamily-winbox' -or $parsed.Host -ne 'launch') { throw 'Unsupported launcher URI.' }
  Add-Type -AssemblyName System.Web
  $query = [System.Web.HttpUtility]::ParseQueryString($parsed.Query)
  $exe = $query.Get('exe')
  if (-not $exe) {
    $config = Get-ItemProperty -Path 'HKCU:\Software\HyperFamily\Winbox' -Name 'ExecutablePath' -ErrorAction SilentlyContinue
    $exe = $config.ExecutablePath
  }
  $ip = $query.Get('ip'); $port = [int]$query.Get('port')
  if (-not $exe -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Winbox executable is not configured for this Windows user. Open Settings > Winbox application > Browse for Winbox first.' }
  if ([IO.Path]::GetFileName($exe) -notmatch '^winbox(64)?\.exe$') { throw 'Only winbox.exe or winbox64.exe can be launched.' }
  if ($ip -notmatch '^(?:\d{1,3}\.){3}\d{1,3}$' -or $port -lt 1 -or $port -gt 65535) { throw 'Invalid device address or port.' }
  Start-Process -FilePath $exe -ArgumentList @($ip + ':' + $port)
} catch {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show($_.Exception.Message, 'HyperFamily Winbox Launcher', 'OK', 'Error') | Out-Null
}

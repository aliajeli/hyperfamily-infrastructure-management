<#
.SYNOPSIS
  Protect an administrative account password with DPAPI for agent-config.json.

.DESCRIPTION
  Prompts for a password without echoing it, protects it with the LocalMachine
  DPAPI scope (the same scope the agent uses to read it) and prints the base64
  value for the passwordDpapi field of agent-config.json.

  The plaintext exists only in this process's memory and is never written to
  disk or to the console.
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Security
$secure = Read-Host -Prompt 'Password to protect (GIG or OKCS account)' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    $bytes = [Text.Encoding]::UTF8.GetBytes($plain)
    $protected = [Security.Cryptography.ProtectedData]::Protect(
        $bytes, $null, [Security.Cryptography.DataProtectionScope]::LocalMachine)
    [Convert]::ToBase64String($protected)
} finally {
    if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    if ($bytes) { Array::Clear($bytes, 0, $bytes.Length) }
}

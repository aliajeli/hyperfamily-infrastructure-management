$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Windows.Forms
  $dialog = New-Object System.Windows.Forms.OpenFileDialog
  $dialog.Title = 'Select MikroTik Winbox executable'
  $dialog.Filter = 'Winbox executable (winbox.exe;winbox64.exe)|winbox.exe;winbox64.exe|Executable files (*.exe)|*.exe'
  $dialog.CheckFileExists = $true
  $dialog.Multiselect = $false
  $dialog.RestoreDirectory = $true
  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    $fileName = [IO.Path]::GetFileName($dialog.FileName)
    if ($fileName -notmatch '^winbox(64)?\.exe$') {
      [System.Windows.Forms.MessageBox]::Show('Select winbox.exe or winbox64.exe.', 'HyperFamily Winbox', 'OK', 'Warning') | Out-Null
      exit 1
    }
    $key = 'HKCU:\Software\HyperFamily\Winbox'
    New-Item -Path $key -Force | Out-Null
    New-ItemProperty -Path $key -Name 'ExecutablePath' -Value $dialog.FileName -PropertyType String -Force | Out-Null
    [System.Windows.Forms.MessageBox]::Show('Winbox path saved for the current Windows user.', 'HyperFamily Winbox', 'OK', 'Information') | Out-Null
  }
} catch {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show($_.Exception.Message, 'HyperFamily Winbox', 'OK', 'Error') | Out-Null
  exit 1
}

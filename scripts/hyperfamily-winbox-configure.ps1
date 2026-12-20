$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  $dialog = New-Object System.Windows.Forms.OpenFileDialog
  $dialog.Title = 'Select MikroTik Winbox executable'
  $dialog.Filter = 'Winbox executable (winbox.exe;winbox64.exe)|winbox.exe;winbox64.exe|Executable files (*.exe)|*.exe'
  $dialog.CheckFileExists = $true
  $dialog.Multiselect = $false
  $dialog.RestoreDirectory = $true
  $dialog.DereferenceLinks = $true

  # Use a visible top-most owner so the picker is not hidden behind the browser.
  $owner = New-Object System.Windows.Forms.Form
  $owner.TopMost = $true
  $owner.ShowInTaskbar = $false
  $owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedToolWindow
  $owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
  $owner.Size = New-Object System.Drawing.Size(1,1)
  $owner.Opacity = 0.01
  $owner.Show()
  $owner.Activate()

  $selectedPath = $null
  try {
    $result = $dialog.ShowDialog($owner)
    if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
      $selectedPath = $dialog.FileName
    }
  } finally {
    $owner.Close()
    $owner.Dispose()
    $dialog.Dispose()
  }

  if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $selectedPath) {
    $fileName = [IO.Path]::GetFileName($selectedPath)
    if ($fileName -notmatch '^winbox(64)?\.exe$') {
      [System.Windows.Forms.MessageBox]::Show('Select winbox.exe or winbox64.exe.', 'HyperFamily Winbox', 'OK', 'Warning') | Out-Null
      exit 1
    }
    $key = 'HKCU:\Software\HyperFamily\Winbox'
    New-Item -Path $key -Force | Out-Null
    New-ItemProperty -Path $key -Name 'ExecutablePath' -Value $selectedPath -PropertyType String -Force | Out-Null
    [System.Windows.Forms.MessageBox]::Show('Winbox path saved for the current Windows user.', 'HyperFamily Winbox', 'OK', 'Information') | Out-Null
  }
} catch {
  try {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show($_.Exception.Message, 'HyperFamily Winbox', 'OK', 'Error') | Out-Null
  } catch {
    Write-Error $_.Exception.Message
  }
  exit 1
}

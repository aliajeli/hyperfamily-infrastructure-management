#define AppName "HyperFamily Infrastructure"
#define AppPublisher "HyperFamily"
#define AppId "{{6B27E3C9-91E4-4B3A-A8D4-42AB1F3E9B62}"
#ifndef AppVersion
  #define AppVersion "0.0.0-dev"
#endif

[Setup]
AppId={#AppId}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={autopf}\HyperFamily\Infrastructure
DefaultGroupName=HyperFamily Infrastructure
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64
ArchitecturesInstallIn64BitMode=x64
OutputDir=..\output
OutputBaseFilename=HyperFamily-Infrastructure-Setup-x64
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName={#AppName}
CloseApplications=yes
RestartApplications=no
SetupLogging=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "..\staging\*"; DestDir: "{app}\payload"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "..\scripts\install-versioned-release.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\scripts\install-service.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\scripts\uninstall-service.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\scripts\hyperfamily-winbox-launcher.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\scripts\hyperfamily-winbox-configure.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\scripts\install-winbox-protocol.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "README-release.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\HyperFamily Infrastructure"; Filename: "{sys}\\explorer.exe"; Parameters: "http://127.0.0.1:4317/"
Name: "{group}\Uninstall HyperFamily Infrastructure"; Filename: "{uninstallexe}"

[Code]
function RunPowerShell(const ScriptPath, Arguments: string; var ExitCode: Integer): Boolean;
var
  PowerShellPath, Params: string;
begin
  PowerShellPath := ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe');
  Params := '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + ScriptPath + '" ' + Arguments;
  Result := Exec(PowerShellPath, Params, ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ExitCode);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ExitCode: Integer;
  ScriptPath, Args: string;
begin
  if CurStep = ssPostInstall then
  begin
    ScriptPath := ExpandConstant('{app}\scripts\install-versioned-release.ps1');
    Args := '-SourceDirectory "' + ExpandConstant('{app}\payload') +
      '" -ReleaseVersion "{#AppVersion}" -InstallRoot "' +
      ExpandConstant('{app}\managed') + '"';
    if not RunPowerShell(ScriptPath, Args, ExitCode) then
      RaiseException('Could not launch the HyperFamily service installer.');
    if ExitCode <> 0 then
      RaiseException('HyperFamily installation failed (PowerShell exit code ' + IntToStr(ExitCode) +
        '). Setup log: ' + ExpandConstant('{log}'));
    ScriptPath := ExpandConstant('{app}\\scripts\\install-winbox-protocol.ps1');
    if not RunPowerShell(ScriptPath, '', ExitCode) then
      RaiseException('Could not launch the Winbox protocol registration script.');
    if ExitCode <> 0 then
      RaiseException('Winbox protocol registration failed (PowerShell exit code ' + IntToStr(ExitCode) +
        '). Setup log: ' + ExpandConstant('{log}'));
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  ExitCode: Integer;
  ScriptPath: string;
begin
  if CurUninstallStep = usUninstall then
  begin
    ScriptPath := ExpandConstant('{app}\scripts\uninstall-service.ps1');
    if FileExists(ScriptPath) then
    begin
      if not RunPowerShell(ScriptPath, '', ExitCode) then
        RaiseException('Could not launch the HyperFamily service uninstaller.');
      if ExitCode <> 0 then
        RaiseException('The HyperFamily service could not be removed (PowerShell exit code ' +
          IntToStr(ExitCode) + ').');
    end;
  end;
end;

# Device Access Manager

## Winbox configuration
Open **Settings → Device Access** and enter the full path to `winbox.exe` or `winbox64.exe`. The path is centrally stored, so use a path that exists on each workstation that will launch Winbox.

The browser cannot directly execute a local program. Register the custom protocol once in each Windows user's interactive session:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\scripts\install-winbox-protocol.ps1
```

Keep `hyperfamily-winbox-launcher.ps1` beside the installer script. The registration is per Windows user (HKCU), does not require administrator rights, and can be removed by deleting `HKCU:\Software\Classes\hyperfamily-winbox`.

When an operator selects **Open in Winbox**, HyperFamily sends only the executable path, management IP and configured port through the custom URI. The launcher validates the executable filename and starts Winbox with the `IP:Port` target. It does not send passwords in process arguments.

## Device access and credentials
Routers and access points have an individual TCP port (default **2121**) and may be assigned a shared Credential Manager entry. Credentials have a name, username, encrypted password and optional domain. Empty domains are stored as empty values and are not added to connection targets. Credentials are not automatically entered into Winbox; the operator signs in inside Winbox. This avoids exposing passwords in process command lines.

## Monitoring
Router and access-point availability continues to use the existing ICMP monitoring system. Device Access Manager does not connect to RouterOS API, SSH or change router configuration.

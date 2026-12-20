# Device Access Manager

## Configure Winbox

Open **Settings → Device Access → Browse for Winbox**. The browser opens its built-in file
chooser so the operator can select winbox.exe or winbox64.exe. The browser sandbox does
not disclose the original absolute path to the application; HyperFamily therefore validates
the selected Windows PE executable and copies it into the local application data directory:

%ProgramData%\HyperFamily\Infrastructure\winbox\<upload-id>\winbox.exe

The source file is not modified. Uploads are limited to 50 MB and must have both the DOS MZ
and PE signatures. The upload endpoint requires the authenticated HyperFamily session and
is served only by the local loopback service. Its absolute path is stored in the local SQLite
preferences table.

The Windows installer registers hyperfamily-winbox:// as a machine-wide URI handler.
When an operator selects **Open in Winbox**, the backend sends the managed executable path,
device management IP and configured port through the URI. The launcher validates the
executable name and target and starts Winbox in the current interactive Windows session.
Passwords are never sent in process arguments; the operator signs in inside Winbox.

The browser and service must be on the same PC while the service is loopback-only.

## Device access and credentials

Routers and access points have an individual TCP port (default 2121) and may be assigned
a shared Credential Manager entry. Credentials have a name, username, encrypted password
and optional domain. Empty domains are stored as empty values and are not added to connection
targets. Credentials are not automatically entered into Winbox; the operator signs in inside
Winbox.

## Monitoring

Router and access-point availability continues to use the existing ICMP monitoring system.
Device Access Manager does not connect to RouterOS API, SSH or change router configuration.

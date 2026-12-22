# Device Access Manager

## Configure Winbox

Open **Settings → Device Access → Browse for Winbox**. HyperFamily opens the native
Windows file picker and saves the exact absolute path selected on this workstation.
Any valid Windows PE executable can be selected; the filename is not restricted to
winbox.exe or winbox64.exe. The launcher verifies the PE headers and starts that
exact path. The router IP and configured Winbox port (default 2121) are passed as
the connection target. Credentials are not placed in process arguments.

## TeamViewer over LAN

TeamViewer is available only for devices whose inventory type is **Client**.
The Client's management IPv4 address is used as the TeamViewer LAN destination;
Partner IDs are not used. The remote TeamViewer Full Client or Host must have
**Incoming LAN connections** set to **Accept** or **Accept exclusively**, and the
local PC and remote Client must be able to communicate over the same LAN. TeamViewer
documents entering the remote IP in the Partner ID field for LAN sessions and notes
that LAN sessions do not use TeamViewer servers.

The default shared LAN password is FMR@ICT. It can be changed from
**Settings → Device Access → Change LAN password**. HyperFamily stores it in the
signed-in Windows user's Credential Manager; it is not included in the signed launch
ticket or written to the application database. At first use, the default is provisioned
locally if no credential exists. The password is passed to the TeamViewer process
using its documented command-line option, so it may be visible briefly to local
process-inspection tools while the connection starts.

The password must match the password configured on each remote TeamViewer Client.
HyperFamily does not remotely change TeamViewer's own security configuration or
enable Incoming LAN connections on remote devices.

## Device access and credentials

Routers and access points have an individual TCP port (default 2121) and may be
assigned a shared Credential Manager entry. Passwords are encrypted in the local
HyperFamily database and are not returned to the browser. Credentials are not
automatically entered into Winbox; sign in inside Winbox.

## Monitoring

Router and access-point availability continues to use the existing ICMP monitoring
system. Device Access Manager does not connect to RouterOS API, SSH or change router
configuration.

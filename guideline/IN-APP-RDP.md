# Built-in RDP Remote Desktop

HyperFamily no longer requires an external Apache Guacamole installation. Remote Desktop uses the IronRDP WebAssembly client in the browser and an authenticated RDCleanPath bridge hosted by the existing HyperFamily Node backend.

## Components

- **Browser:** ironrdp-wasm renders the Windows desktop to a canvas and forwards keyboard, mouse and wheel input.
- **HyperFamily backend:** the RDP Gateway is attached to the existing HTTP server at /api/v1/device-access/rdp/socket. It validates the signed-in session cookie and same-origin request, then accepts a short-lived, one-use access ticket.
- **Windows target:** the backend opens TCP to the selected device's registered management IP and configured RDP port (normally 3389). The first RDCleanPath packet is bound to this exact destination; the browser cannot select an arbitrary host or port.

The Gateway starts with the existing HyperFamily backend process. It is included in the Windows Service installation and does not require Docker, Linux, Tomcat, a separate Guacamole server, or an external shared secret.

## Requirements

1. The target must be registered as a Checkout, Client or Server device.
2. Its management IP must be a valid IPv4 address.
3. An RDP credential must be assigned in Credential Manager, either directly to the device or through the equipment-type default.
4. Remote Desktop must be enabled on the Windows target. Windows Firewall and network ACLs must permit TCP to the configured RDP port from the HyperFamily host.
5. The target must support CredSSP/NLA. HyperFamily enables the IronRDP CredSSP extension for the session.

The browser connects to the same HyperFamily origin over WebSocket (ws or wss). No separate browser-visible RDP port or external Gateway URL is required.

## Session and security model

- The HTTP session cookie and browser Origin are checked before WebSocket upgrade.
- The backend issues a cryptographically random ticket that expires after 60 seconds and can be consumed only once.
- A ticket is bound to the signed-in user, device ID, management IPv4 and port. The target address is taken from the database, not trusted from a client-supplied destination.
- Outbound WebSocket buffering and inbound payload sizes are bounded. The Gateway does not expose a general TCP proxy.
- RDP credentials are decrypted by the backend and returned only in the no-store session response because the current browser-side WASM client performs CredSSP/NLA. They are passed directly into the WASM client, are not placed in URLs or audit logs, and are not written to local/session storage. The password does exist transiently in browser process memory while the session is initialized; this is an inherent property of this browser-side client model and is different from the retired Guacamole integration.
- The RDP access ticket is not a substitute for the Windows credential. Closing the tab tears down its active RDP socket.

## Current scope

The initial implementation supports standard interactive desktop sessions for registered IPv4 Windows endpoints. Clipboard synchronization, drive/printer redirection, RemoteApp, and hardware-specific RDP extensions are not enabled in this first in-app version. Validate actual NLA and TLS behavior against the organization's Windows builds before broad deployment.

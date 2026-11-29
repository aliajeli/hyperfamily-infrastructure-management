# HyperFamily Infrastructure Management — Master Specification

## Product objective
A LAN-only, browser-based infrastructure management platform for 100–500 devices across Hyper Family branches. The application is installed and hosted on the operator's Windows x64 workstation; the operator and authorized LAN clients access it through a web browser using the workstation's LAN hostname/IP. It is not an Electron desktop application.

## Confirmed product constraints
- LAN-first; no cloud dependency, port forwarding or routine Internet requirement.
- Browser-based UI; no Electron runtime in the production application.
- Windows x64 installer deploys and manages a local Windows Service that serves the web UI and API.
- No Docker or separately administered database/server service.
- SQLite on local disk; preserve user data across upgrades and uninstall by default.
- One administrator for the initial product; keep the data model extensible for future RBAC.
- Manual branch and device registration; discovery is not part of the current scope.
- English-only UI.
- Only three long-lived branches: main, beta and develop. Active development occurs on develop.
- At most one open pull request at any time.

## Legacy Phase 0 boundary
The existing Electron package is a legacy UI/prototype delivery. It is not the target production application. Its SQLite database and user records must be preserved and migrated safely. Do not publish new Electron packages as production web releases.

## Device families
Branches, routers, switches, access points, NVRs, cameras, checkouts, clients, POS, scales, servers/VMs, PDAs and printers.

## Production web application acceptance
- The UI opens in a standard browser on the host workstation and other authorized LAN systems.
- The frontend is served by the Windows Service and communicates with a versioned authenticated REST API.
- Branch, device and manual switch-port CRUD persists in service-owned SQLite.
- First-run administrator bootstrap, login, logout, session revocation and secure cookies work.
- No production management data is stored in browser localStorage.
- Installer supports install, upgrade, service recovery and uninstall without deleting application data by default.
- LAN access is enabled only after HTTPS, authentication, origin/CSRF controls, rate limiting and Windows Firewall behavior are tested.
- CI validates frontend build, backend build, database tests, API/auth integration tests and Windows packaging.

## Operational safety boundary
No real ICMP/Ping, SNMP, SSH/Telnet, RDP, Winbox, TeamViewer automation, Hikvision ISAPI, endpoint Agent deployment, discovery or remote commands are enabled until their dedicated implementation, authorization model and integration tests are accepted.

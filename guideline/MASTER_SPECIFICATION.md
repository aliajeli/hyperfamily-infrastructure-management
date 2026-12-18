# HyperFamily Infrastructure Management — Master Specification

## Product objective

Deliver a LAN-first infrastructure management **web application** for approximately 100–500 devices across Hyper Family branches. It is installed on one Windows x64 workstation. Backend services run in the background; users access the application exclusively through a standard web browser.

**Electron is not part of the target product.** No Electron window, desktop shell, tray process, embedded browser or Electron installer may be required or launched.

## Confirmed constraints

- Browser-only UI: React + TypeScript + Vite, served as static assets by the local web host.
- Backend: NestJS modular monolith hosted as a Windows Service.
- Database: service-owned SQLite on local disk; WAL, foreign keys and versioned migrations.
- API: same-origin authenticated REST under /api/v1.
- Host access first; authorized LAN browser access only after HTTPS/security acceptance.
- No Docker, cloud dependency, port forwarding or separate database server.
- One initial administrator; schema remains extensible for future RBAC.
- Manual branch/device registration; discovery is out of scope.
- Manual switch-port inventory.
- Preserve application data across upgrades/uninstall.
- Legacy Electron database must be backed up and imported through tested idempotent reconciliation; never delete/overwrite automatically.
- English-only UI.
- Exactly three long-lived branches: main, beta, develop. Develop is active.
- At most one open PR; preserve PR #1.

## Runtime behavior

- Windows Service starts automatically with Windows and runs without an interactive desktop session.
- Service hosts API and built frontend from one same-origin origin.
- Host browser uses documented loopback URL during local-only operation.
- LAN clients use workstation hostname over HTTPS only after security acceptance.
- Service owns database, migrations, monitoring and scheduled jobs. Browser tabs do not execute privileged network operations.
- Installer configures service/runtime/assets, logs, backups, upgrades and safe uninstall. It does not launch a browser or Electron.

## Device families

Branches, routers, switches, access points, NVRs, cameras, checkouts, clients, POS, scales, servers/VMs, PDAs and printers.

## Current implementation baseline

Implemented: NestJS runtime, SQLite schema/provider and migration bootstrap, health endpoint, administrator bootstrap/login/logout/session API, authenticated branch/device/manual-port CRUD with audit events, typed browser API client and authentication gate, authenticated SQLite backups, Cisco IOS-XE Switch Manager (SSH host-key pinning, structured port changes, port-map and integrated terminal), on-demand read-only SNMPv3 authPriv / SNMPv2c IF-MIB and IF-X-MIB polling with encrypted credentials and counter snapshots, seven persistent application themes, backend tests and frontend production build.

Not complete: live IOS-XE model/firmware and SNMP credential acceptance, periodic SNMP scheduling and counter trend visualizations, real-workstation legacy DB import/reconciliation and backup restore acceptance, durable API-wide abuse controls, HTTPS/LAN/firewall acceptance, remaining demonstrative pages, service identity/ACL and reboot acceptance.

## Production acceptance

- Installer deploys a Windows Service and web assets without Electron.
- Service runs unattended, auto-starts, recovers after failure and exposes health/log information.
- UI opens in standard browser on host and authorized LAN clients.
- Persistent workflows use authenticated REST APIs and service-owned SQLite, not Electron preload or browser localStorage.
- Branch, device and manual switch-port CRUD persists and writes audit events.
- Admin bootstrap, login, logout, session revocation and secure cookies work.
- No secrets/session tokens in browser localStorage.
- Existing SQLite records import without loss, duplication or destructive reset.
- LAN stays disabled until HTTPS, authentication, origin/CSRF, durable rate limiting and Firewall behavior are tested.
- Upgrade, rollback, daily/manual backup, offline restore, reboot/recovery and uninstall preserve data.
- Backup snapshots pass SQLite integrity/foreign-key validation and SHA-256 is checked again before download.
- CI validates backend, frontend, security/integration tests and Windows service installer behavior.

## Operational safety boundary

No real discovery, ICMP, SNMP, SSH/Telnet, RDP, Winbox, MikroTik API, Hikvision ISAPI, endpoint Agent deployment or remote commands until a dedicated implementation, authorization model and integration tests are accepted.


## Backup inspection behavior

The browser Settings page must allow an authenticated administrator to inspect verified SQLite backup snapshots without installing a desktop database viewer. The preview may expose only the approved inventory tables (branches, devices and manually maintained switch ports), using a read-only connection and fixed queries. Before preview, the service must verify the snapshot SHA-256, SQLite integrity, foreign keys, schema version and inventory counts. Each result family is limited to 100 preview rows with a truncation indicator. The full database remains downloadable for offline recovery. Browser restore, arbitrary SQL and database mutation are explicitly out of scope. An offline recovery rehearsal utility validates the backup and rehearses migration/reopening on an isolated copy only; a real Windows workstation restore and restart drill remains a production acceptance requirement.


## Offline recovery rehearsal

A standalone command validates a backup manifest and SHA-256, copies the SQLite snapshot into a temporary isolated workspace, checks integrity and foreign keys, applies pending migrations to the copy, reopens it read-only and verifies inventory counts. It must never modify the live database or source backup. This utility provides automated recovery evidence but does not count as real workstation restore acceptance.

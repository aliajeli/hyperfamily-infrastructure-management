# Architecture

The production product is a browser-only LAN web application. The operator installs it on one Windows workstation; authorized clients will use a browser over HTTPS after the LAN security gate is complete. Electron is legacy-only and must not be built, packaged or launched.

## Implemented foundation

- React + TypeScript + Vite browser application.
- NestJS modular-monolith API with versioned REST endpoints.
- SQLite owned by the backend, WAL, foreign keys and versioned migrations.
- Administrator bootstrap/login/logout and opaque server-side sessions.
- Authenticated branch, device and manual switch-port CRUD with transactional audit records.
- Strict API request-body parsing rejects non-object payloads, unknown fields and missing required string fields before service execution; domain-specific range and enum validation remains in services.
- .NET 8 Windows Service supervises the Node backend and serves static browser assets on loopback.
- SQLite data is stored under %ProgramData%\HyperFamily\Infrastructure, outside release directories.
- Windows CI validates clean install, failed upgrade rollback, backend/database health, browser entry point and uninstall data preservation.
- Windows CI also validates child-process supervision/restart, automatic startup configuration, graceful service stop and a subsequent clean service restart.
- An explicit legacy SQLite import utility creates and validates a consistent backup, imports inventory and audit history transactionally, checks counts/foreign keys and records an idempotency marker. The source database remains untouched.

## Versioned release deployment

The deployment root contains releases/<version> directories. A candidate is copied into a unique temporary directory on the same volume, checked for required service/runtime/backend/web/migration files, then promoted by directory rename. Existing release directories are immutable and a duplicate version is rejected.

The installer configures the Windows Service to run from the candidate directory and accepts the upgrade only after the backend health endpoint reports status=ok and database=ready. On failure, the service installer restores the previous executable path and verifies health when the previous service was running. The prior release is not overwritten or removed.

active-release.json is an informational manifest written through a temporary file and same-directory replacement after the service upgrade succeeds. The Windows Service Control Manager executable path remains authoritative for the active version; the manifest is never used to select rollback. Failed candidates are retained for diagnosis. Release retention and cleanup require a separate tested policy.

## Runtime and security boundaries

- Backend listener remains bound to 127.0.0.1:4317.
- SQLite database remains under ProgramData and is never placed inside a version directory.
- No Electron runtime or installer is supported.
- No network discovery, SNMP, MikroTik API, Winbox, Hikvision API, endpoint agent, RDP or remote command is enabled.
- LAN binding remains disabled until HTTPS/TLS, durable rate limiting, origin/CSRF controls, secure cookies and restrictive Windows Firewall behavior are implemented and tested.

## Remaining production gates

Durable authentication abuse controls, real-workstation legacy import/reconciliation acceptance, service identity and ACL hardening, actual Windows reboot acceptance, end-to-end backup/restore, LAN HTTPS/Firewall acceptance, and API-backed implementation of the remaining monitoring/jobs/topology/notifications/settings pages are incomplete.


## Legacy data migration

Migration is explicit and operator-controlled; application startup never discovers or imports an old database automatically. The utility requires a stopped target service, a valid initialized target database and a source SQLite file. It opens the source read-only, creates an online SQLite backup, validates integrity and schema compatibility, then imports branches, devices, manually maintained switch ports and audit history in one transaction. Audit actor references are detached because authentication users and sessions are not migrated. The target must have no existing inventory; this avoids implicit merge or overwrite semantics. A migration marker prevents repeat imports. The source file and generated backup are retained.

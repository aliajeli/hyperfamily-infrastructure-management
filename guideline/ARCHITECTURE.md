# Architecture — Browser-only Web Application

## Product direction

The production product is a **browser-only LAN web application**. The operator workstation runs backend services in the background; users open the UI in a standard browser. Electron is legacy-only and must not be built, packaged, launched, extended or published as a product or test deliverable.

## Current implementation reality

- React + TypeScript + Vite builds the browser frontend.
- A .NET 8 Windows Service host supervises the NestJS Node.js child process; the backend remains loopback-only. Windows service lifecycle and same-origin hosting are under Windows CI acceptance.
- SQLite provider, WAL/foreign-key setup and versioned schema migration are present.
- Auth bootstrap/login/logout/session endpoints and authenticated branch/device/manual-port REST CRUD are implemented.
- Browser authentication gate and branch/device/manual-port screens use the API.
- Backend unit/service tests, HTTP integration tests and frontend build/type checks pass in the current CI baseline.
- The Windows Service host, Node child-process supervision, host-local static payload staging and service smoke workflow are implemented as an initial slice. Windows CI verifies clean service install, rejection of a deliberately broken candidate release, restoration of the previous executable path, backend/database health recovery, browser asset response and uninstall data preservation. The installer also performs a health check after restoring a previously running service. A production version-managed installer, reboot/recovery acceptance, durable rate limiting, LAN HTTPS and legacy data import remain incomplete.
- Monitoring, jobs, topology, notifications and some settings remain demonstrative.
- Electron sources/database remain only as a legacy compatibility source; they are not an execution path for the web product.

## Target production topology

- Frontend: React + TypeScript + Vite, compiled to static assets and served by backend host.
- Backend: NestJS modular monolith, installed and managed as a Windows Service on operator workstation.
- API: versioned REST under /api/v1; same-origin browser requests.
- Persistence: SQLite on local disk, WAL, foreign keys on every connection, versioned transactional migrations.
- Authentication: one initial administrator, Argon2id hashes, opaque revocable server-side sessions and HttpOnly cookies. SameSite Strict; Secure in HTTPS production.
- Service lifecycle: automatic startup, controlled stop, bounded child-process restart, health checks, structured logs and safe shutdown. The current service host runs under the default LocalSystem identity; service-account hardening and ACL acceptance remain open.
- Web hosting: service serves compiled frontend and API from one origin; no Electron preload or IPC bridge.
- Deployment: Windows x64 installer installs service/runtime, static frontend, migrations, data/log/backup directories and upgrade/uninstall support. It does not launch browser or Electron.
- LAN access: loopback-only until TLS provisioning, origin/CSRF controls, durable rate limiting, authentication and Firewall behavior are fully tested. Then authorized clients use HTTPS via workstation hostname.
- Operations: monitoring and job engines execute centrally in service; browser is a presentation/control client.
- Future .NET Agent or Desktop Helper may be considered separately; neither is needed for initial web inventory release.

## Security state and required work

Current API includes Argon2id, hashed opaque session tokens, HttpOnly cookie sessions, same-origin Origin validation for mutations, baseline CSP/security headers, global throttling and per-IP bootstrap/login throttles. Throttle counters are process-local and reset on restart.

Before LAN exposure:
- Replace process-local throttling with durable abuse controls.
- Complete DTO validation, authorization and CSRF/origin tests.
- Configure production TLS and Secure cookies.
- Configure restrictive Windows Firewall rules and explicit bind-address policy.
- Validate service identity, filesystem ACLs, secret protection, log redaction and backup permissions.
- Test from a separate LAN client and verify unauthorized interfaces are not exposed.

## Data migration and compatibility

- Preserve the existing Electron SQLite database and user data. Never overwrite, truncate or remove it automatically.
- Implement backup-before-import, idempotent import and reconciliation report for branches, devices, ports and audit events.
- Surface conflicts; do not silently merge conflicting IDs or names.
- Keep any legacy database reader isolated from production runtime.
- Do not switch production users to the new database until migrated records are reconciled and verified.
- Do not add Electron as a fallback runtime. If migration fails, preserve the source and stop safely.

## Architecture acceptance gates

1. Browser opens app through documented local URL without Electron.
2. Built frontend and API are served from one same-origin host.
3. Windows Service installs, auto-starts, stops and recovers without an interactive user session.
4. Persistent inventory operations use authenticated REST and service-owned SQLite.
5. Admin bootstrap/session security tests pass; secrets are not in browser localStorage.
6. Legacy records are backed up, imported idempotently and reconciled without loss.
7. Host-local deployment passes clean install, reboot, backup/restore and upgrade tests.
8. LAN is enabled only after HTTPS, origin/CSRF, durable rate limiting and Firewall tests.
9. Windows installer contains no Electron runtime and does not launch a GUI process.

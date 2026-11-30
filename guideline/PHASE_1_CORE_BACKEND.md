# Phase 1 — Browser backend, SQLite and authentication

## Goal
Replace Electron-only persistence with a local authenticated HTTP backend. The production UI must run in a standard browser on the host workstation and authorized LAN clients.

## Target architecture
- Backend: NestJS modular monolith, ultimately hosted as a Windows Service.
- Persistence: service-owned SQLite on local disk, WAL mode, foreign keys enabled, versioned transactional migrations.
- Authentication: one initial administrator, Argon2id password hash, opaque random session tokens stored only as hashes, HttpOnly cookies, revocation and expiry.
- API: REST under `/api/v1`, server-side validation, authorization, audit events, origin/CSRF validation and rate limiting.
- Frontend: typed HTTP service adapters; React components must not know database paths, SQL or session tokens.
- LAN exposure: loopback only during backend development. Do not bind to LAN interfaces until authentication, CSRF/origin protection, rate limiting, TLS and Windows Firewall behavior pass security tests.

## Implemented backend slice
- NestJS runtime, loopback-only listener, SQLite provider, WAL/foreign-key setup, initial schema migration and health endpoint.
- One-time administrator bootstrap, login, logout, session revocation and authenticated identity endpoint.
- Authenticated branch list/detail/create/update/delete endpoints.
- Authenticated device list/create/update/delete endpoints.
- Authenticated manual device-port list/create/update/delete endpoints.
- Server-side field validation, branch-reference protection, unique port enforcement, switch-only port ownership and audit events for inventory mutations. All create/update/delete operations commit their data and audit records atomically.
- A global OriginGuard now requires a valid same-origin Origin header for POST, PUT, PATCH and DELETE requests across the API, not only the authentication controller.
- Dedicated per-IP throttles limit administrator bootstrap to 5 attempts/hour and login to 5 attempts/15 minutes, alongside the global 60-requests/minute limit.
- Security middleware adds a restrictive same-origin Content-Security-Policy, frame/content-type/referrer protections, Permissions-Policy and same-origin resource policy.
- HTTP integration tests verify security headers and the bootstrap/login throttle responses. Throttle counters are currently in-memory and reset on process restart; persistent abuse controls remain a pre-LAN requirement.
- Login session creation and last-login timestamp update now commit in one SQLite transaction.
- Automated service-level tests cover authentication and inventory repository behavior.
- HTTP integration tests launch the actual NestJS app on an ephemeral loopback port and exercise bootstrap, duplicate-admin protection, login, cookie-backed identity, unauthorized access, origin rejection, branch/device/switch-port CRUD, switch-only port enforcement, logout revocation and login transaction rollback.
- React browser authentication gate now calls bootstrap-status, bootstrap, login, me and logout through a typed same-origin HTTP client.
- Branch and device list/create/update/delete workflows are connected to the authenticated API; the browser no longer imports sample branch/device records into the operational inventory or writes these records to localStorage.
- Manual switch-port list/create/update/delete workflows use the authenticated API and preserve manual-only entry; no SNMP polling is started.
- Vite development server proxies API and health requests to the loopback backend.

This is an API foundation, not a completed browser product. The Windows Service host, production static hosting, LAN HTTPS, legacy data import and web installer are not implemented.

## API contract
All application routes are versioned under `/api/v1`.

| Method | Route | Purpose |
|---|---|---|
| GET | /health | Process/database readiness only |
| GET | /api/v1/auth/bootstrap-status | First-admin initialization status |
| POST | /api/v1/auth/bootstrap | One-time administrator creation |
| POST | /api/v1/auth/login | Verify credentials and issue session cookie |
| POST | /api/v1/auth/logout | Revoke current session |
| GET | /api/v1/auth/me | Authenticated administrator profile |
| GET/POST | /api/v1/branches | List/create branches |
| GET | /api/v1/branches/:id | Read branch |
| PATCH/DELETE | /api/v1/branches/:id | Update/delete branch |
| GET/POST | /api/v1/devices | List/create devices; supports branch/type filters |
| PATCH/DELETE | /api/v1/devices/:id | Update/delete device |
| GET/POST | /api/v1/devices/:id/ports | List/create manual port records |
| PATCH/DELETE | /api/v1/devices/:id/ports/:portId | Update/delete a port |

All inventory routes require a valid session. Mutations validate input server-side and create audit records. A branch cannot be deleted while devices reference it; deleting a device cascades its port records. Port operations are scoped to their parent device.

## Data migration invariants
- Never overwrite, truncate or automatically remove the legacy SQLite database.
- Back up the source database before import.
- Import must be idempotent and produce a reconciliation report for branches, devices, ports and audit events.
- Do not silently merge conflicting IDs or names; surface conflicts for operator resolution.
- Do not switch the frontend to the new API until integration tests pass against migrated records.

## Remaining delivery sequence
1. Replace process-local throttler storage with durable abuse controls; complete DTO validation and continue expanding security tests.
2. Complete typed frontend API adapters and browser auth/bootstrap flow. (Base implementation is in place.)
3. Migrate persistent UI workflows away from Electron preload and browser localStorage, starting with branches and devices.
4. Add data backup/import/reconciliation tooling for legacy SQLite.
5. Retire Electron runtime and deliver the Windows Service web installer only after browser and LAN acceptance.

## Acceptance criteria
- The app opens in a standard browser without Electron.
- Persistent inventory operations use authenticated REST APIs.
- Unauthenticated requests cannot read or modify inventory.
- Passwords and session tokens are never stored in browser localStorage.
- Existing data imports without loss, duplication or destructive reset.
- Service runs and recovers across Windows reboot.
- LAN clients connect only over tested HTTPS with firewall restrictions.
- No discovery or live network operations are introduced in this phase.

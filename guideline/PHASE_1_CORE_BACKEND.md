# Phase 1 — Browser backend, SQLite and authentication

## Goal
Replace the Electron-only persistence bridge and browser demo persistence with a local authenticated HTTP backend. The production UI must run in a standard browser on the host workstation and authorized LAN clients.

## Target architecture
- Backend: NestJS modular monolith, ultimately hosted as a Windows Service.
- Persistence: service-owned SQLite on local disk, WAL mode, foreign keys enabled on every connection, Drizzle ORM and versioned transactional migrations.
- Authentication: one initial administrator, Argon2id password hash, opaque random session tokens stored only as hashes, HttpOnly cookies, revocation and expiry.
- API: REST under `/api/v1`, DTO validation, authorization, audit events, origin/CSRF validation and rate limiting.
- Frontend: typed HTTP service adapters; React components must not know database paths, SQL or session tokens.
- LAN exposure: loopback only during backend development. Do not bind to LAN interfaces until authentication, CSRF/origin protection, rate limiting, TLS and Windows Firewall behavior pass security tests.

## Implemented foundation (legacy runtime)
- Initial SQLite migration exists at `backend/db/migrations/0001_core.sql` and defines users, sessions, branches, devices, device ports and audit events.
- Existing Electron main-process repository currently persists branch/device/manual switch-port data in the Electron user's application-data SQLite file.
- React currently calls the Electron preload bridge for persistent operations; browser preview retains demo/localStorage behavior.
- This is a migration starting point, not the completed web backend. A minimal NestJS HTTP runtime, loopback-only listener, SQLite provider and health endpoint now exist. Inventory REST endpoints and browser authentication are not yet implemented.

## API contract
All application routes are versioned under `/api/v1`.

| Method | Route | Purpose |
|---|---|---|
| GET | /health | Process/database readiness only; no sensitive details |
| GET | /api/v1/auth/bootstrap-status | Report whether the first administrator exists |
| POST | /api/v1/auth/bootstrap | One-time creation of the initial administrator |
| POST | /api/v1/auth/login | Verify credentials and issue a secure session cookie |
| POST | /api/v1/auth/logout | Revoke the current session |
| GET | /api/v1/auth/me | Return the authenticated administrator profile |
| GET/POST | /api/v1/branches | List/create branches |
| GET/PATCH/DELETE | /api/v1/branches/:id | Read/update/delete with device-reference safeguards |
| GET/POST | /api/v1/devices | List/create devices |
| GET/PATCH/DELETE | /api/v1/devices/:id | Read/update/delete devices |
| GET/POST | /api/v1/devices/:id/ports | Read/create manual port records |
| PATCH/DELETE | /api/v1/devices/:id/ports/:portId | Update/delete a port |

Every route except health, bootstrap-status, bootstrap (only while uninitialized) and login requires a valid session. All mutations are validated server-side and audited. Branch deletion is rejected while devices reference the branch.

## Data migration invariants
- Never overwrite, truncate or automatically remove the legacy SQLite database.
- Back up the source database before import.
- Import must be idempotent and produce a reconciliation report for branches, devices, ports and audit events.
- Do not silently merge conflicting IDs or names; surface conflicts for operator resolution.
- Do not switch the frontend to the new API until integration tests pass against migrated records.

## Delivery sequence
1. Add the NestJS runtime, configuration validation, loopback-only listener, SQLite provider and migration runner.
2. Implement bootstrap/login/logout/session revocation and security tests.
3. Implement authenticated branch/device/port repositories and API endpoints.
4. Add typed frontend HTTP adapters and browser auth/bootstrap flow.
5. Add data backup/import/reconciliation tooling for legacy SQLite.
6. Retire Electron runtime and deliver the Windows Service web installer only after browser and LAN acceptance.

## Acceptance criteria
- The app opens in a standard browser without Electron.
- Persistent inventory operations use authenticated REST APIs.
- Unauthenticated requests cannot read or modify inventory.
- Passwords and session tokens are never stored in browser localStorage.
- Existing data imports without loss, duplication or destructive reset.
- Service runs and recovers across Windows reboot.
- LAN clients connect only over tested HTTPS with firewall restrictions.
- No discovery or live network operations are introduced in this phase.

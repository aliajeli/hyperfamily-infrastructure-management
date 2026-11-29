# Phase 1 — Core backend, SQLite and authentication

## Goal
Replace Phase 0 browser-local demo persistence with a local, authenticated backend while keeping React isolated from storage and transport details through the approved service/API contract.

## Architecture baseline
- Backend target: NestJS modular monolith running as a Windows Service.
- Database: SQLite on local disk, WAL mode, foreign keys enabled, Drizzle ORM for typed access and versioned migrations.
- Initial product identity: one administrator account; keep user and session tables extensible without introducing multi-role UI now.
- Authentication: Argon2id password hashes; opaque random session tokens stored only as SHA-256 hashes in SQLite; HttpOnly, Secure and SameSite cookies; configurable session lifetime and revocation.
- Secret handling: device credentials are not part of this migration and must not be stored in SQLite or browser storage. The Windows DPAPI-backed secret store is a separate implementation task.
- Frontend: consume typed service contracts. No React component should know SQL, database paths, password hashes, or session token values.
- Network boundary: bind the backend to the management workstation LAN interface only after authentication, origin validation, rate limiting and firewall behavior are implemented and tested. Do not expose unauthenticated management endpoints.

## Implemented runtime slice — v0.6.1

The packaged Electron application now opens `hyperfamily.sqlite` in the per-user application data directory. `better-sqlite3` runs in the Electron main process; the renderer accesses a narrow context-isolated preload API. The branch registry and device inventory support list/create/update/delete, one-time sample seeding/import, validation, audit events and foreign-key protection. Device records reference registered branches and can optionally reference a parent device in the same branch. Device types, statuses, IPv4 addresses, duplicate management IPs and management VLAN values are validated in the main process. The browser-only Vite preview retains the local demo adapter. Automated repository tests run with `npm test`. Authentication and live monitoring are not yet connected to this database. Switch-port records use the existing `device_ports` schema and are managed manually from the switch editor, with validation, audit history and cascade deletion when a switch is removed.

## Initial database migration
The first migration at backend/db/migrations/0001_core.sql establishes:
- app_users and revocable auth_sessions;
- the branch registry, including warehouse, manager/deputy contacts and three link references;
- normalized devices with optional parent-device relationships, such as cameras linked to an NVR;
- manually maintained switch/device ports with VLAN and details fields; source is recorded explicitly for future SNMP-sourced values;
- an audit-event ledger with JSON validation and indexes.

The migration intentionally contains no seeded administrator, default password, device credentials, discovery jobs, or live network state. The first-run administrator must be created through a one-time local bootstrap flow and the password must never be written to logs or source control.

## API contract — first slice
All application routes are versioned under /api/v1.

| Method | Route | Purpose |
|---|---|---|
| GET | /health | Process/database readiness only; no sensitive details |
| GET | /auth/bootstrap-status | Report whether the first administrator has been created |
| POST | /auth/bootstrap | One-time creation of the initial administrator; disabled after success |
| POST | /auth/login | Verify credentials and issue a secure session cookie |
| POST | /auth/logout | Revoke the current session and clear the cookie |
| GET | /auth/me | Return the authenticated administrator profile |
| GET/POST | /branches | List/create branch records |
| GET/PATCH/DELETE | /branches/:id | Read/update/delete a branch with device-reference safeguards |
| GET/POST | /devices | List/create device records |
| GET/PATCH/DELETE | /devices/:id | Read/update/delete a device |
| GET/POST | /devices/:id/ports | Read/create manually maintained port records |
| PATCH/DELETE | /devices/:id/ports/:portId | Update/delete a port record |

Every route except health, bootstrap-status, bootstrap (only while uninitialized), and login requires a valid session. Mutations are validated server-side and written transactionally. Branch deletion is rejected while devices reference the branch. All mutations produce audit events without recording secrets.

## Switch-port UI contract
- Keep switch-port entry manual and scoped to the selected switch.
- Validate port number (1–1024), VLAN (1–4094), IPv4 address and per-switch port-number uniqueness before submission.
- Display port inventory in a readable, horizontally scrollable table with search and status filters; keep edits explicit with per-row save actions.
- Do not infer link state or introduce SNMP polling as part of the manual inventory UI.

## Delivery sequence
1. Land and review the core schema and API contract.
2. Implement persistent branch and device repositories with one-time legacy import and automated tests.
3. Implement manual device-port CRUD and typed service boundaries.
4. Add the NestJS runtime, configuration validation, SQLite connection, Drizzle schema and migration runner.
5. Implement first-run bootstrap, login/logout, session expiry/revocation, origin checks and rate limiting.
6. Implement authenticated branch/device/port services and frontend adapters; retain demo preview behavior until integration tests pass.

## Acceptance criteria
- Migrations are repeatable, ordered and transactional; foreign keys are enabled on every connection.
- No default administrator credentials exist.
- Passwords are Argon2id hashes; raw session tokens are never persisted.
- Session cookies are HttpOnly, Secure and SameSite; logout and expiry revoke sessions.
- All mutations enforce DTO validation and transactional integrity.
- Unauthenticated requests cannot read or modify branch/device data.
- Tests cover bootstrap-once, login failures, rate limits, session revocation, branch deletion constraints and CRUD.
- Existing demo UI remains usable until the real-service integration is explicitly enabled.
- No SNMP, ICMP, Winbox, SSH, RDP, NVR API, agent deployment or discovery is introduced as part of this phase's initial backend slice.

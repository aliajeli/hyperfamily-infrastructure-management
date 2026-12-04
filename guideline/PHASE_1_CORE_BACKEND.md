# Phase 1 — Browser Backend, SQLite and Authentication

## Goal

Provide a local authenticated HTTP backend for the browser-only product. The production UI runs in a standard browser; backend runs unattended as a Windows Service on the operator workstation.

## Target architecture

- NestJS modular monolith, ultimately hosted as a Windows Service.
- React + TypeScript + Vite static assets served by same-origin web host.
- Service-owned SQLite on local disk, WAL, foreign keys on every connection, versioned transactional migrations.
- One initial administrator, Argon2id password hash, opaque random session tokens stored only as hashes, HttpOnly cookies, revocation and expiry.
- REST under /api/v1, server-side validation, authorization, audit events, origin/CSRF validation and rate limiting.
- Typed frontend HTTP adapters; React components must not know database paths, SQL or session tokens.
- Loopback-only until security, TLS and Windows Firewall acceptance passes.
- Electron is not part of this phase or any future product delivery.

## Implemented backend slice

- NestJS runtime, loopback-only listener, SQLite provider, WAL/foreign-key setup, initial schema migration and health endpoint.
- One-time administrator bootstrap, login, logout, session revocation and authenticated identity endpoint.
- Argon2id password hashing, hashed opaque session tokens and HttpOnly cookie sessions.
- Authenticated branch list/detail/create/update/delete endpoints.
- Authenticated device list/create/update/delete endpoints.
- Authenticated manual device-port list/create/update/delete endpoints.
- Server-side validation, branch-reference protection, unique port enforcement, switch-only port ownership and audit events. Data and audit records commit atomically.
- Global OriginGuard requires valid same-origin Origin for POST, PUT, PATCH and DELETE.
- Per-IP bootstrap/login throttles plus global request throttle.
- Restrictive same-origin CSP and baseline browser security headers.
- HTTP integration tests exercise bootstrap, duplicate-admin protection, login, cookie identity, unauthorized access, origin rejection, branch/device/switch-port CRUD, logout revocation and throttling.
- Browser authentication gate calls bootstrap-status, bootstrap, login, me and logout through typed same-origin HTTP client.
- Branch, device and manual switch-port list/create/update/delete workflows use authenticated API.
- Vite development server proxies API and health requests to loopback backend.

## Known limitations — not production-ready

- Backend starts as a Node process, not a Windows Service.
- Production static hosting and single-origin web deployment are not implemented.
- LAN binding is intentionally blocked.
- Throttle counters are in-memory and reset on restart; durable abuse controls are required before LAN.
- Legacy Electron SQLite import/backup/reconciliation is not implemented.
- Monitoring, jobs, topology, notifications and several settings remain demonstrative.
- Production Windows web installer, service recovery, TLS provisioning and Firewall configuration are not implemented.

## API contract

| Method | Route | Purpose |
|---|---|---|
| GET | /health | Process/database readiness |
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

All inventory routes require a valid session. Mutations validate input and create audit records. A branch cannot be deleted while devices reference it; port operations are scoped to their parent switch.

## Data migration invariants

- Never overwrite, truncate or automatically remove legacy SQLite database.
- Back up source database before import.
- Import must be idempotent and produce reconciliation report for branches, devices, ports and audit events.
- Surface conflicts; do not silently merge conflicting IDs or names.
- Do not switch production users until migrated records are reconciled and verified.

## Remaining delivery sequence

1. Replace process-local throttler storage with durable abuse controls; complete DTO validation and security tests.
2. Complete production static hosting and Windows Service lifecycle.
3. Add backup/import/reconciliation tooling for legacy SQLite.
4. Complete host-local Windows installer, service recovery, upgrade and rollback.
5. Complete HTTPS, LAN origin/CSRF, rate-limit and Firewall acceptance before LAN access.
6. Migrate remaining persistent UI workflows from demonstrative behavior to authenticated backend APIs.

## Acceptance criteria

- App opens in standard browser without Electron.
- Built frontend and API are served from same origin.
- Backend runs as Windows Service and recovers after reboot/crash.
- Persistent inventory uses authenticated REST APIs.
- Unauthenticated requests cannot read or modify inventory.
- Passwords and session tokens are never stored in browser localStorage.
- Existing data imports without loss, duplication or destructive reset.
- LAN clients connect only over tested HTTPS with restrictive Firewall rules.
- No discovery or live network operations are introduced in this phase.

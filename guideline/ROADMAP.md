# Roadmap

| Phase | Scope | Status |
|---|---|---|
| 0 | Electron UI prototype and demo workflows | LEGACY — retained for migration reference |
| 1A | SQLite schema and persistent inventory foundation | IMPLEMENTED |
| 1B | NestJS API, authentication and service-owned SQLite | API FOUNDATION IMPLEMENTED; HTTP integration/security tests remain |
| 1C | Browser frontend adapters and Electron bridge retirement | TODO |
| 1D | Windows Service host, web installer and LAN HTTPS | TODO |
| 2 | Monitoring engine and device integrations | TODO |
| 3 | Windows Agent and deployment | TODO |
| 4 | Remote management and terminal | TODO |
| 5 | Checkout operations, jobs and maintenance | TODO |
| 6 | Hardening, release channels and operations | TODO |

## Current reality

The repository still contains a React/Vite frontend hosted by Electron and Electron main-process SQLite persistence. The NestJS backend now provides a loopback-only runtime, SQLite provider/migration bootstrap, health endpoint, one-time administrator bootstrap/login/logout/session API, authenticated branch CRUD, device CRUD and manual device-port CRUD. Inventory mutations are validated and audited, and automated service-level tests cover the backend behavior. The React frontend is not yet connected to these endpoints. Windows Service hosting, LAN HTTPS, legacy data import and browser-based deployment remain incomplete.

## Web migration delivery sequence

1. **Architecture and release guardrails:** make the web target authoritative, stop automatic Electron installer publishing, preserve the current three-branch/one-PR workflow.
2. **Backend runtime:** NestJS modular monolith, validated configuration, service-owned SQLite connection, health endpoint and versioned migrations. Initially bind to loopback only.
3. **Authentication and API hardening:** one-time admin bootstrap, Argon2id, opaque revocable sessions, HttpOnly cookies, origin/CSRF protection, DTO validation and rate limiting.
4. **Inventory API:** authenticated branch/device/manual-port CRUD with server-side validation, audit events and automated HTTP/service tests. Core service CRUD is implemented; route-level integration/security coverage remains.
5. **Frontend cutover:** typed HTTP adapter, login/bootstrap screens and migration of all persistent UI workflows away from Electron preload and browser localStorage.
6. **Data migration:** tested one-time import from the existing Electron SQLite database with backup, idempotency and reconciliation; never delete the source database automatically.
7. **Windows hosting and installer:** Windows Service lifecycle, static web hosting, HTTPS certificate setup, firewall controls, upgrade/rollback and data-preserving uninstall.
8. **Acceptance:** test host browser and a second LAN browser, service restart, Windows reboot, concurrent clients, database backup/restore and upgrades.

A phase is DONE only after implementation, automated tests, documentation and Windows acceptance criteria pass. Do not mark the product as a web application until steps 2–8 are implemented and verified.

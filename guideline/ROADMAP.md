# Roadmap

| Phase | Scope | Status |
|---|---|---|
| 0 | Electron UI prototype and demo workflows | LEGACY — retained for migration reference |
| 1A | SQLite schema and persistent inventory foundation | IMPLEMENTED |
| 1B | NestJS API, authentication and service-owned SQLite | API FOUNDATION IMPLEMENTED; HTTP integration/security tests added |
| 1C | Browser frontend adapters and Electron bridge retirement | IN PROGRESS — browser authentication, branch/device CRUD and manual switch-port API cutover implemented |
| 1D | Windows Service host, web installer and LAN HTTPS | TODO |
| 2 | Monitoring engine and device integrations | TODO |
| 3 | Windows Agent and deployment | TODO |
| 4 | Remote management and terminal | TODO |
| 5 | Checkout operations, jobs and maintenance | TODO |
| 6 | Hardening, release channels and operations | TODO |

## Current reality

The API applies dedicated per-IP limits to administrator bootstrap (5 attempts/hour) and login (5 attempts/15 minutes), in addition to the global 60-requests-per-minute throttle. A Nest middleware sets a restrictive same-origin Content-Security-Policy and baseline browser security headers. These throttler counters are process-local and reset on service restart; persistent abuse tracking is still required before LAN exposure. The React/Vite interface now has a browser authentication gate backed by the NestJS administrator bootstrap, login, current-session and logout endpoints. A typed same-origin HTTP client exposes the authenticated branch, device and manual-port API operations. Vite proxies `/api` and `/health` to the loopback-only NestJS listener for local browser development. Credentials and session tokens are not stored in localStorage; the server issues an HttpOnly session cookie. A global OriginGuard now rejects missing, malformed and cross-origin Origin headers for all POST, PUT, PATCH and DELETE requests, including inventory mutations.

The branch and device inventory pages now read and mutate records through the authenticated API. Initial inventory loading and retry share one guarded loader; branch renames update device branch labels and active filters, and branch/device mutations prevent duplicate submissions while preserving API error feedback. All branch, device and manual switch-port create/update/delete mutations commit their data change and audit event in one SQLite transaction, with rollback regression tests for audit-write failures. Manual port endpoints also enforce switch-only ownership. Manual switch-port listing and CRUD use the API. The switch-port editor now has a responsive structured form, bounded table scrolling, loading/empty states and save-state feedback. Branch/device bootstrap now exposes a dedicated loading state and a retryable API error state without presenting failed requests as an empty inventory. Monitoring, jobs, topology and other operational pages remain demonstrative; the legacy Electron update bridge and unrelated settings paths remain pending retirement. The Electron main-process SQLite implementation remains in the repository as migration reference and must not be treated as the target runtime. Windows Service hosting, production same-origin static hosting, legacy database import/reconciliation, LAN HTTPS and browser inventory acceptance remain incomplete.

## Web migration delivery sequence

1. **Architecture and release guardrails:** make the web target authoritative, stop automatic Electron installer publishing, preserve the current three-branch/one-PR workflow.
2. **Backend runtime:** NestJS modular monolith, validated configuration, service-owned SQLite connection, health endpoint and versioned migrations. Initially bind to loopback only.
3. **Authentication and API hardening:** one-time admin bootstrap, Argon2id, opaque revocable sessions, HttpOnly cookies, global same-origin Origin validation for mutating methods, DTO validation and rate limiting.
4. **Inventory API:** authenticated branch/device/manual-port CRUD with server-side validation, audit events and automated HTTP/service tests. Core service CRUD and HTTP-level auth/origin/inventory coverage are implemented.
5. **Frontend cutover:** typed HTTP adapter, login/bootstrap screens and migration of all persistent UI workflows away from Electron preload and browser localStorage. Typed adapter and authentication gate are implemented; branch/device/manual-port inventory cutover is implemented, while remaining operational pages and updater settings still need migration.
6. **Data migration:** tested one-time import from the existing Electron SQLite database with backup, idempotency and reconciliation; never delete the source database automatically.
7. **Windows hosting and installer:** Windows Service lifecycle, static web hosting, HTTPS certificate setup, firewall controls, upgrade/rollback and data-preserving uninstall.
8. **Acceptance:** test host browser and a second LAN browser, service restart, Windows reboot, concurrent clients, database backup/restore and upgrades.

A phase is DONE only after implementation, automated tests, documentation and Windows acceptance criteria pass. Do not mark the product as a web application until steps 2–8 are implemented and verified.

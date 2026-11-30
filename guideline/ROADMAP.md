# Roadmap — Browser Web Product

| Phase | Scope | Status |
|---|---|---|
| 0 | Legacy Electron UI prototype | RETIRED — reference/data migration only; no builds or releases |
| 1A | SQLite schema and persistent inventory foundation | IMPLEMENTED |
| 1B | NestJS API, authentication and service-owned SQLite | IMPLEMENTED FOUNDATION; security hardening remains |
| 1C | Browser authentication and inventory API cutover | IMPLEMENTED for branches, devices and manual switch ports |
| 1D | Same-origin static hosting and Windows Service lifecycle | IMPLEMENTED FOUNDATION; Windows CI smoke acceptance pending |
| 1E | Legacy database backup/import/reconciliation | TODO |
| 1F | Host-local web installer and acceptance | TODO |
| 1G | HTTPS, LAN access and security acceptance | TODO |
| 2 | Monitoring engine and approved device integrations | TODO |
| 3 | Windows Agent and deployment | TODO |
| 4 | Remote management and terminal | TODO |
| 5 | Checkout operations, jobs and maintenance | TODO |
| 6 | Hardening, release channels and operations | TODO |

## Verified baseline

The backend includes NestJS, service-owned SQLite, WAL/foreign-key setup, migrations, health endpoint, one-time administrator bootstrap, login/logout, revocable sessions, Argon2id hashes, HttpOnly cookies, same-origin Origin validation for mutations, baseline CSP/security headers, global throttling and per-IP bootstrap/login throttles. Throttling is process-local and resets on restart; durable controls remain a pre-LAN requirement.

React/Vite has an authentication gate and typed same-origin HTTP client. Branch, device and manual switch-port workflows use authenticated API endpoints. Mutations write audit records transactionally. Unit/service and HTTP integration tests cover core auth, origin checks, inventory CRUD and rollback. Frontend type-check and production build pass in CI.

Backend currently binds to loopback. There is no production Windows Service host, production static hosting, web installer or LAN HTTPS endpoint. Monitoring, jobs, topology, notifications and some settings remain demonstrative. Electron sources/database remain solely for compatibility/migration; they are not a supported runtime or delivery format.

## Browser-only delivery sequence

1. Web-only guardrails: this roadmap and IMPLEMENTATION_PROMPT.md are authoritative. Retire Electron installer workflows; no CI workflow may build Electron installers.
2. Backend hardening: durable abuse controls, DTO validation, authorization and expanded security tests.
3. Single-origin web host: stage Vite production assets beside NestJS and serve the browser entry point and API from one loopback origin; Windows smoke acceptance verifies / and /health.
4. Windows Service: .NET 8 Worker Service supervises the Node.js backend, supports graceful stop through stdin EOF and bounded restart backoff. Service identity/ACL hardening, production packaging and full reboot/recovery acceptance remain.
5. Legacy data migration: backup source SQLite, implement idempotent import, produce reconciliation report and verify counts/conflicts. Never remove source automatically.
6. Host-local web package: install service and static assets; browser opens local URL; no Electron and no LAN binding.
7. LAN security gate: TLS certificate provisioning/renewal, secure cookies, durable rate limits, origin/CSRF validation and restrictive Firewall rules; test from a second LAN client.
8. Operational UI completion: replace mock pages with service-backed functionality or keep clearly labelled as demo/unavailable.
9. Windows web installer: clean install, service recovery, upgrade, rollback, backup/restore and uninstall-preservation tests.
10. Beta release: publish browser-only installer and release notes only after host-local acceptance; enable LAN beta only after security acceptance.

## Release gates

A phase is DONE only after implementation, automated tests, documentation and relevant Windows acceptance evidence pass. A successful compile alone is not release acceptance. Do not label production-ready until service lifecycle, static hosting, data migration, installer and security gates pass.

## Next active milestone

Implement Windows Service host and production same-origin static hosting while keeping listener loopback-only. Add Windows CI that installs service, starts it, verifies health and browser assets, restarts it and confirms clean shutdown. Do not spend further effort on Electron packaging.

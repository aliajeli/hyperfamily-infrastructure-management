# Roadmap

| Phase | Scope | Status |
|---|---|---|
| 0.1 | Project foundation and CI | DONE |
| 0.2 | Design system, application shell and motion system | DONE |
| 0.3 | Dashboard and core management pages, diagnostics and reporting | DONE |
| 0.4 | Demo data, interactions and reset | DONE |
| 0.5 | Quality assurance and Windows installer | IN PROGRESS — manual Windows acceptance |
| 1 | Core backend, SQLite and authentication | IN PROGRESS |
| 2 | Monitoring engine and device integrations | TODO |
| 3 | Windows Agent and deployment | TODO |
| 4 | Remote management and terminal | TODO |
| 5 | Checkout operations, jobs and maintenance | TODO |
| 6 | Hardening, release channels and operations | TODO |

## Phase 1 current increment — v0.6.1 persistent SQLite branch registry
- Complete the Phase 0 UI/UX implementation and confirm a successful Windows x64 installer release; retain manual workstation installation and visual acceptance as the remaining Phase 0.5 QA item.
- Add the first versioned SQLite migration for administrator accounts, revocable sessions, branches, devices, device ports and audit events.
- Implement the Electron main-process SQLite runtime and persistent branch CRUD with one-time legacy import, validation, referential-integrity checks, audit events and automated repository tests.
- Define the versioned REST API contract, first-run administrator bootstrap, session security requirements and repository/service boundaries.
- Keep device records, monitoring and operational workflows in DEMO mode until their repositories, authentication and integration tests are implemented; no live device operations are enabled.

## Phase 1 delivery sequence
1. Extend the SQLite repository to manually maintained switch ports, then implement the typed service boundary and migration runner hardening.
2. Implement one-time administrator bootstrap, Argon2id login, secure session cookies, logout/revocation, origin validation and rate limiting.
3. Implement authenticated branch, device and manual port services plus audit events.
4. Add typed frontend service adapters and integration tests; keep the demo adapter available until explicit cutover.

## Previous delivery increments
The v0.5.x UI demo increments delivered the responsive application shell, dashboard, branch and device inventory workflows, topology and notification previews, diagnostics, reports, settings/update center, keyboard accessibility, motion preferences and safer CSV exports. All operational data remains local demo data until Phase 1 backend integration is accepted.

A phase is DONE only after implementation, tests, documentation and acceptance criteria pass.

# HyperFamily Infrastructure Management

LAN-first infrastructure management for Hyper Family branches, delivered as a browser-only web application.

## Product direction — web only

The production product is opened exclusively in a standard browser. The operator's Windows x64 workstation runs the backend and web host as background Windows Services. The service serves the React frontend and authenticated API from one origin. Users open the local URL on the host and, after security acceptance, the workstation hostname over HTTPS from authorized LAN clients.

- Frontend: React + TypeScript + Vite static assets.
- Backend: NestJS modular monolith as a Windows Service.
- API: authenticated REST under /api/v1.
- Database: service-owned SQLite on local disk; no separate database server.
- Installer: installs/configures services, web assets, database/migrations, logs and backup paths. It must not launch Electron.
- No Docker or cloud runtime dependency.

**Electron is retired legacy code.** Do not build, package, launch, test or publish Electron as a product or test deliverable. Preserve its existing SQLite database until a verified backup/import/reconciliation process is implemented.

## Current implementation status

Migration is in progress; this is not yet a production-ready web deployment.

Implemented: NestJS and SQLite foundation, migrations and health endpoint; administrator bootstrap/login/logout and cookie sessions; authenticated branch/device/manual-switch-port CRUD with audit events; typed browser API client and authentication gate; browser inventory integration; backend unit/service and HTTP integration tests; frontend type-check and production build.

Implemented foundation: .NET 8 Windows Service host with supervised Node.js backend, loopback-only binding, production payload layout and a Windows CI smoke workflow for /health and the browser entry point. Windows CI verified the service install, deliberate failed upgrade, restoration of the previous release path, recovery of backend/database health, browser asset response and uninstall data preservation (commit 718d934). The installer now also verifies backend health after restoring a previously running version. Not yet production accepted: durable abuse controls; legacy database import/reconciliation; HTTPS and LAN/Firewall acceptance; a version-managed production installer; reboot/recovery and backup/restore acceptance. Monitoring, jobs, topology, notifications and some settings remain demonstrative.

The backend is loopback-only. Do not expose it to LAN or treat Vite preview as a production deployment.

## Development preview

Requirements: Node.js 22 and npm.

~~~bash
npm install
npm run backend:build
npm run backend:start
~~~

The initial Windows Service host is in windows-service/. It expects a staged payload containing runtime/node.exe, backend-dist/, production node_modules/, wwwroot/ and backend/db/migrations/. See windows-service/README.md. The service binds to loopback only; this is not yet a production installer or LAN deployment.

In another terminal:

~~~bash
npm run dev
~~~

Open the URL printed by Vite. Its proxy forwards API/health requests to the loopback backend. This is a developer preview, not the Windows Service package. Run checks with npm test and npm run build.

## Documentation

- guideline/IMPLEMENTATION_PROMPT.md — authoritative implementation brief and delivery rules.
- guideline/MASTER_SPECIFICATION.md — scope and acceptance criteria.
- guideline/ARCHITECTURE.md — runtime topology, security and migration.
- guideline/ROADMAP.md — status and delivery sequence.
- guideline/PHASE_1_CORE_BACKEND.md — backend/API contract.
- guideline/PHASE_0_UI_DEMO.md — retired historical prototype.

## Branch policy

Only main, beta and develop are long-lived branches. Develop is the active development branch. Keep at most one open PR; preserve PR #1 (develop to beta).

All rights reserved unless a license is added.

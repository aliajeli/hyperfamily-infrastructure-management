# HyperFamily Infrastructure Management

A LAN-first, browser-based infrastructure management platform for Hyper Family branches.

## Product direction

The production application is a web app hosted on the operator's Windows x64 workstation. The workstation runs a Windows Service that serves the React UI and authenticated API. The operator and authorized LAN clients use a standard browser and the workstation's LAN hostname/IP. The target does not use Electron, Docker or a separately administered database server.

## Current implementation status — migration in progress

The repository still contains a legacy Electron-hosted React/Vite prototype and its main-process SQLite persistence. The production web cutover is not complete: the React UI is not yet wired to the NestJS API, the backend is loopback-only, and the Windows Service host, LAN HTTPS endpoint and web installer are not implemented.

The web backend now includes a NestJS runtime, service-owned SQLite schema/migrations, health endpoint, initial administrator bootstrap/login/session API, and authenticated branch/device/manual-port inventory endpoints. These endpoints are an API foundation; they do not imply that the browser UI or LAN deployment is ready.

The existing Electron package is retained only as a migration reference. Its SQLite data must be preserved and imported safely. It is not the production web application. New Electron installer releases are disabled while the web migration is underway.

## Run the current UI prototype

Requirements: Node.js 22 and npm.

```bash
npm install
npm run dev
```

The Vite browser preview currently uses demo/browser storage for some workflows. It is not yet connected to the production web API. Run the backend build and automated tests with:

```bash
npm test
```

## Web migration

See:
- `guideline/MASTER_SPECIFICATION.md` — product requirements and acceptance criteria.
- `guideline/ARCHITECTURE.md` — current state, target topology and security boundaries.
- `guideline/ROADMAP.md` — migration sequence and phase status.
- `guideline/PHASE_1_CORE_BACKEND.md` — API, authentication and data migration contract.

## Branch policy

- `main`: stable baseline
- `beta`: beta validation
- `develop`: active development

Only these three long-lived branches are permitted. Keep at most one open pull request at any time.

## License

All rights reserved unless a license is added by the repository owner.

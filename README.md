# HyperFamily Infrastructure Management

A LAN-first infrastructure management platform for Hyper Family branches.

> **Current delivery: Phase 0 — UI Demo.** All device data and operational actions are simulated. No ICMP, SNMP, SSH, RDP, Winbox, TeamViewer, NVR API, or endpoint commands are executed in this phase.

## Quick start

Requirements: Node.js 22 LTS and npm.

```bash
npm install
npm run dev
```

## Build the Windows installer

Push to `develop` to trigger the Windows x64 demo installer workflow. The workflow builds the application and publishes an installable EXE as a GitHub Actions artifact. Stable releases are reserved for `main`.

## Repository workflow

- `main`: stable baseline and approved releases
- `beta`: beta validation
- `develop`: active development

Only these three long-lived branches are permitted. Keep at most one open pull request at a time.

## Documentation

See [guideline/](guideline/MASTER_SPECIFICATION.md) for the product specification, architecture, decisions, roadmap, and Phase 0 acceptance criteria.

## License

All rights reserved unless a license is added by the repository owner.

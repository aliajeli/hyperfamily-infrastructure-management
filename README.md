# HyperFamily Infrastructure Management

A LAN-first infrastructure management platform for Hyper Family branches.

## Current delivery: Phase 0 UI Demo — v0.2.0

The installable Windows x64 desktop UI prototype uses Electron, React, TypeScript and Vite. It includes a dashboard, branch overview, device inventory, logical topology preview, local notification inbox, simulated monitoring, local demo job center, demo device creation, local demo-data persistence and reset, motion and a visible DEMO mode disclosure.

**Important:** this is not yet the production infrastructure management service. All data is simulated. The Phase 0 app does not execute ICMP/Ping, SNMP, SSH/Telnet, RDP, Winbox, TeamViewer automation, Hikvision ISAPI, endpoint Agent deployment, remote commands, network discovery or external notification delivery. Demo inventory is stored in the local Electron browser profile, not the planned SQLite production database.

## Run locally

Requirements: Node.js 22 LTS and npm.

```bash
npm install
npm run dev
```

## Windows x64 installer

Pushes to `develop`, `beta` and `main` trigger the Windows x64 NSIS packaging workflow. The EXE is uploaded as a GitHub Actions artifact for CI/testing.

## Official GitHub Releases

Push a semantic-version tag to publish an official Windows x64 release. A develop preview uses a hyphenated pre-release tag:

```bash
git tag v0.2.0-demo.1
git push origin v0.2.0-demo.1
```

The `Publish Windows Release` workflow builds the tagged source and attaches `release/*.exe` to a GitHub Release. Tags containing a hyphen are published as pre-releases; plain stable tags are marked as the latest release. The workflow requires Actions to be allowed to write repository contents/releases; its workflow token has `contents: write`.

## Branch policy

- `main`: stable baseline
- `beta`: beta validation
- `develop`: active development

Only these three long-lived branches are permitted. Keep at most one open pull request at a time.

## Documentation

See [guideline/MASTER_SPECIFICATION.md](guideline/MASTER_SPECIFICATION.md), [guideline/ARCHITECTURE.md](guideline/ARCHITECTURE.md), [guideline/ROADMAP.md](guideline/ROADMAP.md), and [guideline/RULES.md](guideline/RULES.md).

## License

All rights reserved unless a license is added by the repository owner.

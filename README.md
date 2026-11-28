# HyperFamily Infrastructure Management

A LAN-first infrastructure management platform for Hyper Family branches.

## Current delivery: Phase 0 UI Demo

The current build is an installable Windows x64 desktop UI prototype built with Electron, React, TypeScript and Vite. It includes a dashboard, branch overview, device inventory, simulated monitoring checks, a local demo job center, demo device creation, local demo-data persistence and reset, a consistent motion system, and a visible DEMO mode disclosure. Motion includes page/card entrances, chart drawing, dialog/toast transitions and interaction feedback, with support for Windows reduced-motion accessibility settings.

**Important:** this is not yet the production infrastructure management service. All data is simulated. The Phase 0 app does not execute ICMP/Ping, SNMP, SSH/Telnet, RDP, Winbox, TeamViewer automation, Hikvision ISAPI, endpoint Agent deployment, or remote commands. The current demo stores its sample inventory in the local Electron browser profile, not in the planned SQLite production database.

## Run locally

Requirements: Node.js 22 LTS and npm.

```bash
npm install
npm run dev
```

## Windows x64 installer

Pushes to `develop`, `beta`, and `main` trigger the Windows x64 NSIS packaging workflow. The resulting EXE is uploaded as a GitHub Actions artifact. Open the repository's Actions tab, select the latest successful "Demo Windows Installer" run, and download the installer artifact.

## Branch policy

- `main`: stable baseline
- `beta`: beta validation
- `develop`: active development

Only these three long-lived branches are permitted. Keep at most one open pull request at a time.

## Documentation

See [guideline/MASTER_SPECIFICATION.md](guideline/MASTER_SPECIFICATION.md), [guideline/ARCHITECTURE.md](guideline/ARCHITECTURE.md), [guideline/ROADMAP.md](guideline/ROADMAP.md), and [guideline/RULES.md](guideline/RULES.md).

## License

All rights reserved unless a license is added by the repository owner.

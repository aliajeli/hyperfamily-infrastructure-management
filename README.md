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

Pushes to `develop`, `beta`, and `main` trigger the Windows x64 NSIS packaging workflow. The resulting EXE is uploaded as a GitHub Actions artifact for CI/testing.

## Official GitHub Releases

Push a semantic-version tag to publish an official Windows x64 release:

```bash
git tag v0.1.0
git push origin v0.1.0
```

The `Publish Windows Release` workflow builds the tagged source and attaches `release/*.exe` to a GitHub Release. Tags containing a hyphen (for example `v0.1.0-beta.1` or `v0.1.0-demo.1`) are published as pre-releases; plain stable tags (for example `v0.1.0`) are marked as the latest release. The workflow requires repository Actions to be allowed to write contents/releases; its workflow token has `contents: write`.

You can also run the workflow manually from Actions by supplying an existing tag. The tag must already exist in the repository.

## Branch policy

- `main`: stable baseline
- `beta`: beta validation
- `develop`: active development

Only these three long-lived branches are permitted. Keep at most one open pull request at a time.

## Documentation

See [guideline/MASTER_SPECIFICATION.md](guideline/MASTER_SPECIFICATION.md), [guideline/ARCHITECTURE.md](guideline/ARCHITECTURE.md), [guideline/ROADMAP.md](guideline/ROADMAP.md), and [guideline/RULES.md](guideline/RULES.md).

## License

All rights reserved unless a license is added by the repository owner.

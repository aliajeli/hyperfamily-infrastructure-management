# HyperFamily Infrastructure Management

A LAN-first infrastructure management platform for Hyper Family branches.

## Current delivery: Phase 0 UI Demo — v0.4.0

The installable Windows x64 desktop prototype uses Electron, React, TypeScript and Vite. It includes a dashboard, branch overview, device inventory, logical topology preview, local notification inbox, diagnostics, CSV reporting, editable local device inventory with compound filters, simulated monitoring and demo job center.

**Important:** this is not yet the production infrastructure management service. All device data and operational results are simulated. The Phase 0 app does not execute ICMP/Ping, SNMP, SSH/Telnet, RDP, Winbox, TeamViewer automation, Hikvision ISAPI, endpoint Agent deployment, remote commands, network discovery or external notification delivery. Demo inventory is stored in the local Electron browser profile, not the planned SQLite production database.

## Run locally

Requirements: Node.js 22 and npm.

```bash
npm install
npm run dev
```

## Windows x64 installer and automatic updates

Pushes to `develop` create a uniquely versioned GitHub Pre-release on the dedicated `develop` update channel. The release includes the NSIS installer, Electron updater metadata and blockmap assets required for in-app updates. Packaged Windows clients check the channel shortly after startup and every six hours while running, download updates in the background and prompt the operator to restart and install. No manual installer download is required for normal develop-channel updates.

The updater requires the client to reach GitHub Releases. If the workstation is offline or GitHub is blocked, the application continues to work on its installed version and retries on a later launch. `beta` and `main` builds remain artifact-only and do not enter the develop update channel.

The CI workflow creates the prerelease using electron-builder's GitHub publisher; it does not rely on a separate tag-triggered release workflow. The manual recovery workflow only builds a selected tag into a downloadable Actions artifact.

## Branch policy

- `main`: stable baseline
- `beta`: beta validation
- `develop`: active development and in-app preview updates

Only these three long-lived branches are permitted. Keep at most one open pull request at a time.

## Documentation

See [guideline/MASTER_SPECIFICATION.md](guideline/MASTER_SPECIFICATION.md), [guideline/ARCHITECTURE.md](guideline/ARCHITECTURE.md), [guideline/ROADMAP.md](guideline/ROADMAP.md), and [guideline/RULES.md](guideline/RULES.md).

## License

All rights reserved unless a license is added by the repository owner.

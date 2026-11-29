# HyperFamily Infrastructure Management

A LAN-first infrastructure management platform for Hyper Family branches.

## Current delivery: Phase 0 UI Demo — v0.5.22

The current development line is `0.5.22`. The installable Windows x64 desktop prototype uses Electron, React, TypeScript and Vite. It includes a dashboard, branch overview, device inventory, logical topology preview, persistent local notification inbox, diagnostics, CSV reporting, editable local device inventory with compound filters, IPv4 and duplicate-IP validation, selectable device types, and a persistent branch registry, simulated monitoring, demo job center, animated page transitions, a searchable command palette (Ctrl+K), the v0.5.7 readability redesign plus dedicated responsive Terminal, Remote Desktop and searchable Help Center workspaces in v0.5.8, a redesigned branch topology, compact navigation, settings center and byte-level update download progress in v0.5.9, narrow viewport and overflow corrections in v0.5.11, keyboard focus management for dialogs and the command palette in v0.5.13, accurate workstation runtime and updater details in Settings in v0.5.14, responsive branch connector paths in the logical topology preview in v0.5.15, release-tag provenance correction in v0.5.16, and flexible desktop window sizing with compact short-window navigation in v0.5.19, plus accurate dashboard sample-period labeling, a calculated sample average and removal of the misleading refresh affordance in v0.5.20, plus more reliable and spreadsheet-safer CSV report downloads in v0.5.21, and clearer dashboard activity, complete branch filtering, accessible filter states and more useful empty states in v0.5.22.

**Important:** this is not yet the production infrastructure management service. All device data and operational results are simulated. The Phase 0 app does not execute ICMP/Ping, SNMP, SSH/Telnet, RDP, Winbox, TeamViewer automation, Hikvision ISAPI, endpoint Agent deployment, remote commands, network discovery or external notification delivery. Demo inventory is stored in the local Electron browser profile, not the planned SQLite production database.

## Run locally

Requirements: Node.js 22 and npm.

```bash
npm install
npm run dev
```

## Windows x64 installer and automatic updates

Every code push to `main`, `beta`, or `develop` publishes a channel-specific GitHub release with the NSIS installer, update metadata and blockmaps. Documentation-only changes excluded by the workflow do not trigger a build. A manually dispatched run publishes only when `publish_release` is enabled. In Settings, choose Main (stable), Beta (preview), or Develop (latest), check manually, download on demand, and restart to install. Automatic checks run at startup and every 60 minutes when enabled. Channel choice and auto-check preference persist locally.

Before building, the workflow creates the release and Git tag against the exact triggering commit SHA. electron-builder then uploads the installer, update metadata and blockmap assets to that release. This prevents GitHub's default-branch commit from being selected as the tag target. `develop` and `beta` releases are prereleases; `main` releases are stable. The manual recovery workflow only builds a selected tag into a downloadable Actions artifact.

The updater requires the client to reach GitHub Releases. If the workstation is offline or GitHub is blocked, the application continues to work on its installed version and retries on a later launch. Each branch publishes only to its matching update channel.

## Branch policy

- `main`: stable baseline
- `beta`: beta validation
- `develop`: active development and in-app preview updates

Only these three long-lived branches are permitted. Keep at most one open pull request at a time.

## Documentation

See [guideline/MASTER_SPECIFICATION.md](guideline/MASTER_SPECIFICATION.md), [guideline/ARCHITECTURE.md](guideline/ARCHITECTURE.md), [guideline/ROADMAP.md](guideline/ROADMAP.md), and [guideline/RULES.md](guideline/RULES.md).

## License

All rights reserved unless a license is added by the repository owner.

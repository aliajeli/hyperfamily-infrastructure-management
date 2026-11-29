# HyperFamily Infrastructure Management

A LAN-first infrastructure management platform for Hyper Family branches.

## Current delivery: Phase 1 foundation — v0.6.1

The Phase 0 UI/UX implementation is complete for the current prototype: responsive dashboard and management workspaces, branch/device inventory workflows, topology and notification previews, diagnostics, reports, keyboard accessibility, motion preferences, and the three-channel Windows updater. CI has published a Windows x64 installer for 0.5.22-develop.73. Manual install and visual acceptance on a Windows workstation remain part of Phase 0.5 QA.

Phase 1 is now in progress. This increment adds a working SQLite branch registry with create, edit, delete, restart persistence, one-time import of existing branch records, duplicate protection, foreign-key safeguards and audit history. The branch registry is now backed by a persistent SQLite database in the packaged Windows app. Device records, monitoring results and operational jobs remain in demo mode; the complete schema is not yet wired to all runtime workflows.

**Important:** this is not yet the production infrastructure management service. Device data and operational results remain simulated. Branch registry records in the packaged app are stored in local SQLite. No ICMP/Ping, SNMP, SSH/Telnet, RDP, Winbox, TeamViewer automation, Hikvision ISAPI, endpoint Agent deployment, remote commands, network discovery or external notification delivery is active.

## Run locally

Requirements: Node.js 22 and npm.

```bash
npm install
npm run dev

Run the SQLite repository tests with `npm test` (Node.js 22). The packaged Electron app is required to exercise the persistent branch registry UI; browser preview retains demo storage. Native SQLite binaries are rebuilt for Electron by electron-builder during packaging, while `npm test` uses the Node.js ABI.
```

## Windows x64 installer and automatic updates

Every code push to main, beta, or develop publishes a channel-specific GitHub release with the NSIS installer, update metadata and blockmaps. Documentation-only changes excluded by the workflow do not trigger a build. A manually dispatched run publishes only when publish_release is enabled. In Settings, choose Main (stable), Beta (preview), or Develop (latest), check manually, download on demand, and restart to install. Automatic checks run at startup and every 60 minutes when enabled. Channel choice and auto-check preference persist locally.

Before building, the workflow creates the release and Git tag against the exact triggering commit SHA. electron-builder then uploads the installer, update metadata and blockmap assets to that release. develop and beta releases are prereleases; main releases are stable. The manual recovery workflow only builds a selected tag into a downloadable Actions artifact.

The updater requires the client to reach GitHub Releases. If the workstation is offline or GitHub is blocked, the application continues to work on its installed version and retries on a later launch. Each branch publishes only to its matching update channel.

## Branch policy

- main: stable baseline
- beta: beta validation
- develop: active development and in-app preview updates

Only these three long-lived branches are permitted. Keep at most one open pull request at a time.

## Documentation

See guideline/MASTER_SPECIFICATION.md, guideline/ARCHITECTURE.md, guideline/ROADMAP.md, guideline/PHASE_1_CORE_BACKEND.md, and guideline/RULES.md.

## License

All rights reserved unless a license is added by the repository owner.

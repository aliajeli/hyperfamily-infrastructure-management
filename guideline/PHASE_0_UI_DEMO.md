# Phase 0 — UI Demo

## Delivery goal
A Windows x64 installable desktop demo that allows the operator to navigate a coherent infrastructure management UI and exercise safe local sample-data interactions.

## Included now
- Electron desktop shell and Vite + React + TypeScript frontend.
- Brand-aligned dashboard, branch overview, device inventory, monitoring and local demo job center.
- Logical topology preview grouped by branch, with device selection and branch filtering.
- Local notification inbox generated from simulated device status and demo job records, with persistent read/unread state in the local application profile, unread filtering and mark-as-read controls.
- Inventory diagnostics for local IP syntax, duplicate identifiers/addresses and required fields.
- Device inventory CSV report export and status summary.
- Settings, add/edit/delete device dialogs, compound inventory filters, local demo-data reset and explicit Demo mode disclosure.
- Motion system respecting prefers-reduced-motion and visible keyboard focus.
- Windows x64 NSIS installer with selectable Main, Beta and Develop update channels; every channel release includes updater metadata and blockmap assets.
- Automatic update checks at startup and every 60 minutes when enabled; downloads require operator action and installation requires an explicit restart. Update checks fail safely when offline.

## Not included in this demo
No real ping/ICMP, SNMP, SSH/Telnet, RDP, Winbox, TeamViewer automation, Hikvision ISAPI, Agent installation, credential storage, remote execution, production backend, SQLite database, service lifecycle, network discovery or external notification delivery.

## Build
Run npm install, npm run build, then npm run dist on Windows. CI builds on a Windows runner and publishes branch-specific GitHub Releases with installer, metadata and blockmap assets; it also retains a workflow artifact.

## Acceptance checklist
- [ ] Clean dependency install succeeds.
- [ ] TypeScript and Vite production build succeed.
- [ ] Electron launches the built UI.
- [ ] Installer installs and launches on Windows 10/11 x64.
- [ ] Topology branch filtering/device selection and notification read-state work.
- [ ] Inventory diagnostics detect malformed and duplicate local records without network probes.
- [ ] Device inventory CSV export contains the current demo records.
- [ ] All simulated actions are clearly disclosed.
- [ ] No real network operation or external notification is invoked.

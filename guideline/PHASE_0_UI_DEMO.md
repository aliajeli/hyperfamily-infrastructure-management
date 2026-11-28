# Phase 0 — UI Demo

## Delivery goal
A Windows x64 installable desktop demo that allows the operator to navigate a coherent infrastructure management UI and exercise safe local sample-data interactions.

## Included now
- Electron desktop shell and Vite + React + TypeScript frontend.
- Brand-aligned sidebar, top bar, dashboard metrics, availability chart, branch health, activity feed and quick actions.
- Device inventory with text search and status filters.
- Monitoring overview with simulated ICMP, SNMP, Windows Agent and NVR check states.
- Job center with a local demo job queue and safe job-creation interaction.
- Branch overview cards.
- Settings view with central address/port and local demo reset.
- Add-device dialog that adds a local sample record.
- Explicit Demo mode disclosure.
- Windows x64 NSIS installer workflow on pushes to main, beta and develop.

## Motion and interaction quality

The UI uses a restrained motion system for page transitions, staggered dashboard cards, chart rendering, dialogs, toasts and hover/press feedback. Animations respect `prefers-reduced-motion` and keyboard focus remains visible.

## Not included in this demo
No real ping/ICMP, SNMP, SSH/Telnet, RDP, Winbox, TeamViewer automation, Hikvision ISAPI, Agent installation, credential storage, remote execution, production backend, SQLite database, service lifecycle, or real monitoring.

## Build
Run npm install, npm run build, then npm run dist on Windows. CI runs the same packaging command on a Windows runner and uploads the generated EXE as a workflow artifact.

## Acceptance checklist
- [ ] Clean dependency install succeeds.
- [ ] TypeScript and Vite production build succeed.
- [ ] Electron launches the built UI.
- [ ] Installer installs and launches on Windows 10/11 x64.
- [ ] Dashboard, device filters, branch navigation, add demo device and reset demo data work.
- [ ] All simulated actions are clearly disclosed.
- [ ] No real network operation is invoked.
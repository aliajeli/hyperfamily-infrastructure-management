# Roadmap

| Phase | Scope | Status |
|---|---|---|
| 0.1 | Project foundation and CI | DONE |
| 0.2 | Design system, application shell and motion system | DONE |
| 0.3 | Dashboard and core management pages, diagnostics and reporting | IN PROGRESS |
| 0.4 | Demo data, interactions and reset | IN PROGRESS |
| 0.5 | Quality assurance and Windows installer | IN PROGRESS |
| 1 | Core backend, SQLite and authentication | TODO |
| 2 | Monitoring engine and device integrations | TODO |
| 3 | Windows Agent and deployment | TODO |
| 4 | Remote management and terminal | TODO |
| 5 | Checkout operations, jobs and maintenance | TODO |
| 6 | Hardening, release channels and operations | TODO |

## Current development increment — v0.4.0 Demo

- Implement Electron in-app updates from the dedicated GitHub `develop` prerelease channel.
- Download updates in the background and prompt before restart/install; preserve local application data.
- Publish Electron updater metadata and blockmap assets alongside each develop installer.
- Keep beta/main builds isolated from the develop update feed.

- Add local device record editing and deletion with confirmation; changes remain in the browser demo inventory.
- Add compound inventory filtering by status, branch and device type, with a one-click filter reset.
- Keep device operations local-only and explicitly labelled DEMO; no agent, SNMP or remote configuration is invoked.

## Previous increment — v0.3.0 Demo

- Add an interactive logical topology view grouped by manually registered branch and device inventory.
- Add a local notification inbox derived from demo device states and job queue records.
- Support branch filtering, device selection, unread filtering and mark-as-read interactions.
- Keep topology and notification data explicitly simulated; no network discovery or external notification delivery.
- Add inventory diagnostics for IP syntax, duplicate addresses/IDs and required fields; do not send network probes.
- Add device inventory CSV export and status summary using local demo records.
- Consolidate automatic develop preview tag/release publication into the successful installer workflow; keep tag-based rebuild as manual recovery only.

A phase is DONE only after implementation, tests, documentation and acceptance criteria pass.

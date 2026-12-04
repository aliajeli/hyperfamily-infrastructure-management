# Decision 0002 — Browser-based production application

- Status: Accepted
- Date: 2026-11-29
- Context: The product requirement is a LAN-accessible web application hosted on the operator's Windows workstation. The Electron prototype and its installer do not satisfy that requirement.
- Decision: The production runtime is React/Vite in a standard browser, served by a NestJS modular monolith running as a Windows Service. SQLite remains local to the workstation. Authorized LAN clients access the host through HTTPS after authentication, origin/CSRF controls, rate limiting and firewall behavior are implemented and tested.
- Compatibility: Preserve the existing Electron SQLite database and provide a backed-up, idempotent import with reconciliation before cutover. Do not delete the source database automatically.
- Release policy: Disable automatic Electron installer publishing during migration. The old Electron recovery workflow is legacy-only. Do not call an Electron installer a web release.
- Consequences: The current Electron app remains a migration reference until the HTTP API, browser auth, frontend adapters, Windows Service host and web installer pass acceptance. LAN binding is prohibited before the security gates pass.
- Supersedes: Decision 0001 as the production product direction; Decision 0001 remains historically accurate for the Phase 0 prototype.

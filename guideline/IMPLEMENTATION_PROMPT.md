# Authoritative Implementation Prompt — Browser Web Product

This is the current authoritative brief for every developer and coding agent. It supersedes any earlier prompt that proposes Electron as the product, installer, test delivery or runtime. If another document conflicts, follow this brief and update the conflicting document.

## Mission

Build a reliable LAN-first infrastructure management web application for Hyper Family. Install it on one Windows x64 workstation. Backend services run unattended in the background. The user opens the application by entering a URL in Chrome, Edge or another supported browser. Authorized LAN clients may use the same URL after the LAN security gate passes.

**The application must never launch Electron or display an Electron window.** Do not create, repair, package, publish or test an Electron installer as a product deliverable. No desktop shell, embedded browser, tray process or interactive desktop UI.

## Required architecture

1. Frontend: React + TypeScript + Vite, built to static assets and served by the local web host.
2. Backend: NestJS modular monolith hosted as a Windows Service.
3. API: authenticated, versioned REST under /api/v1; same-origin browser requests.
4. Database: service-owned SQLite on local disk, WAL, foreign keys on every connection and versioned transactional migrations.
5. Host access: loopback for development and initial preview. LAN binding stays disabled until all security gates pass.
6. Browser: the only user interface. Monitoring, jobs and device operations execute centrally in the service, not in browser tabs.
7. Installer: Windows x64 installer installs/configures the service, web assets, runtime files, database/migrations, logs, backups and safe upgrade/uninstall behavior. It must not install or launch Electron.
8. No Docker, cloud-hosted runtime or separately administered database server.

## Scope and constraints

- Initial scale: 100–500 devices across branches.
- Initial user model: one administrator; keep schema extensible for future RBAC.
- Manual branch/device registration. Discovery is out of scope until a separately approved phase.
- Device families include branches, routers, switches, access points, NVRs, cameras, checkout/POS, clients, servers/VMs, scales, PDAs and printers.
- Operator-maintained switch-port notes remain manual; observed Cisco IOS-XE interface state is collected separately by Switch Manager.
- Supported network-switch scope is Cisco IOS-XE only. Structured SSH/Telnet CLI operations are operator-initiated; SSH host keys are pinned on first use and changed keys are rejected.
- Approved device integrations in the current implementation: registered-inventory ICMP reachability checks; operator-triggered read-only SNMPv3 authPriv (legacy SNMPv2c compatibility) for IF-MIB/IF-X-MIB; Cisco IOS-XE structured CLI operations; and Hikvision ISAPI camera reads.
- Keep network discovery, SNMP SET, MikroTik API/Winbox, RDP and endpoint-agent deployment out of scope until separate approval and implementation.
- Preserve all application data. Never delete or overwrite the legacy Electron SQLite database automatically.
- Create consistent online SQLite backups outside immutable release folders; verify integrity, foreign keys and SHA-256; retain a bounded set of recent snapshots. Restore must be an offline, service-stopped operation until fully tested.

## Security requirements

- Argon2id password hashes; opaque random server-side sessions; store only token hashes.
- HttpOnly, SameSite Strict cookies; Secure in production HTTPS.
- No passwords, credentials or session tokens in localStorage, source control, logs or URLs.
- Validate origin/CSRF behavior, DTOs, authorization and rate limits.
- Persist bootstrap and login attempt limits in SQLite per socket source address; use hashed bucket identifiers and do not trust forwarded headers. The generic API-wide throttle is still process-local and must be made durable or otherwise covered by an approved LAN abuse-control design before LAN exposure.
- Provide TLS certificate provisioning/renewal and restrictive Windows Firewall rules.
- Keep service loopback-only until the full LAN security acceptance checklist passes.
- Future device credentials belong in a Windows DPAPI-backed secret store, separate from ordinary inventory records.

## Verified implementation baseline

Implemented: NestJS and SQLite foundation; health endpoint; administrator bootstrap/login/logout/session API; origin validation and baseline security headers; persistent SQLite-backed bootstrap/login attempt limits (five/hour and five/15 minutes per socket source address); the generic API-wide request throttle remains process-local; authenticated branch/device/manual-port CRUD with audit events; typed browser API client and auth gate; browser inventory integration; backend unit/service and real HTTP integration tests; frontend type-check and production build.

Implemented foundation (Windows acceptance pending): .NET 8 Windows Service host supervises the NestJS Node child process, uses a ProgramData SQLite location, stages Vite assets on the same origin and includes a Windows CI smoke workflow. Incomplete: production installer, service identity/ACL hardening and full service recovery/reboot acceptance; durable API-wide abuse controls; complete DTO/security hardening; legacy database import/reconciliation; HTTPS/LAN/Firewall acceptance; remaining operational UI pages; production installer and upgrade/rollback tests.

Never describe the product as production-ready until these gaps are closed and verified on Windows.

## Required delivery order

1. Retire Electron installer workflows and Electron packaging as delivery paths.
2. Complete backend configuration, durable abuse controls, validation and security tests.
3. Serve built frontend and API from one same-origin local web host.
4. Implement Windows Service installation, automatic startup, stop/shutdown, crash recovery, structured logs and health checks.
5. Implement backup, idempotent legacy SQLite import and reconciliation. Preserve the source database.
6. Complete HTTPS certificate handling, LAN binding controls, origin/CSRF validation, firewall rules and security tests.
7. Convert remaining UI pages from mock/demo behavior to tested backend workflows; label anything still simulated.
8. Build the Windows x64 web installer. It installs services and web assets only, without Electron.
9. Test clean install, upgrade, rollback, reboot/recovery, backup/restore and uninstall preservation on Windows.
10. Publish a browser-only beta after host-local acceptance; enable LAN beta only after the security gate.

## Mandatory release acceptance

- Clean install on supported Windows x64.
- Backend service starts automatically and runs without an interactive user session or open console.
- Host browser opens the app at the documented URL.
- No Electron process/window is launched or required.
- Authentication and inventory CRUD work through browser and persist in SQLite.
- Service restart and Windows reboot preserve data and restore availability.
- Service logs and health checks make failures diagnosable.
- Legacy data is backed up and import reconciliation verified before cutover.
- Upgrade/rollback does not corrupt or delete application data.
- LAN access remains disabled until HTTPS, origin/CSRF, rate-limit and firewall checks pass; then verify a second LAN browser.
- CI tests backend, frontend, packaging and Windows service lifecycle; installer artifact is verified.
- README, roadmap, architecture and release notes accurately distinguish implemented, tested and accepted behavior.

## Repository workflow

- Work only on develop; promote through the existing develop-to-beta PR and agreed stable flow.
- Exactly three long-lived branches: main, beta, develop.
- At most one open PR. Keep PR #1 open; do not create a replacement.
- Never force-push. Read current branch SHA and use compare-and-swap expected SHA.
- Group related changes into coherent commits.
- Update README and relevant guidelines with behavior/architecture changes.
- A successful compile alone does not make a phase complete.
- Never claim an installer, release, service, LAN endpoint or feature exists until its runtime behavior is verified.

Proceed autonomously on routine reversible engineering decisions. Ask only for materially ambiguous, high-risk or irreversible decisions. Report exact commit, branch, CI and artifact status.


## Browser UI, design system and interaction requirements

- The product is a browser application first. Design against actual browser viewport sizes and responsive breakpoints, not a fixed desktop canvas.
- Keep the left navigation fixed to the viewport height and never add a sidebar scrollbar. At compact viewport heights, reduce vertical spacing and hide only decorative/help content; preserve access to every navigation destination.
- Support the seven persistent themes: HyperFamily Light, HyperFamily Dark, Midnight Blue, Graphite, Ocean, Emerald and Sandstone. The HyperFamily brand theme must retain the established teal/navy identity. Use semantic CSS variables; do not hardcode a light palette into page components.
- Keep typography, spacing, surfaces, focus rings, tables, forms, empty states, loading states, errors, dialogs, toasts and status indicators consistent across every page.
- Use Lucide React icons consistently and pair icon-only controls with accessible labels and tooltips.
- Use restrained, purposeful motion for page transitions, cards, dialogs, menus, progress and feedback. Respect `prefers-reduced-motion`; animation must never delay or block an action.
- Use modern thin scrollbars for scrollable content regions, prevent horizontal overflow at supported widths, and preserve clear focus-visible states for keyboard users.
- Every page/theme combination must be visually checked at desktop, compact-height laptop, tablet and narrow browser sizes. Automated build success is not a substitute for visual acceptance.
- Do not add a large UI framework or replace the current React/Vite architecture solely for visual styling. Prefer the existing design tokens and small accessible primitives; introduce dependencies only when they materially reduce complexity.


## Mandatory continuation handoff

Before starting or handing off work, read [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md). It contains the current verified commit/release baseline, implementation history, outstanding roadmap, dashboard ThrottlerException diagnosis and detailed next-release execution checklist. Continue directly on the existing `develop` branch only; never create another branch.

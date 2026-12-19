> Historical handoff: references below to the previous `/legacy` interface and its build are obsolete; it has been removed. The current frontend is `theme/`.

# Project Handoff — HyperFamily Infrastructure Management

> **Purpose:** This is the durable handoff document for the next coding agent. Read it together with [the master specification](MASTER_SPECIFICATION.md), [the authoritative implementation prompt](IMPLEMENTATION_PROMPT.md), [architecture](ARCHITECTURE.md), [engineering rules](RULES.md), and [roadmap](ROADMAP.md). Update this file whenever implementation status, release state, decisions, or blockers change.
>
> **Status snapshot:** 2026-12-19. Active branch: `develop` (delivered from the Arena work branch `arena/1938d024-hyperfamily-infrastructure-man`, merged to develop by PR; current platform version 1.1.14). The historical 0.6.15 baseline below is retained for release-history context only; re-check GitHub for the latest Develop commit, CI runs and prerelease before quoting a current version. The current switch-management increment narrows the product to Cisco IOS-XE and adds terminal input queuing, operation input locking, SNMPv3 settings and read-only interface counter snapshots. Automated CI and real IOS-XE workstation acceptance must be checked against the exact final commit before calling this increment complete.

## Increment delivered 2026-12-19 — agents, RouterOS reads, hourly update checks (1.1.14)

1. **Test registration fix** — `switch-vlan-change.test.cjs` (7 VLAN tests) is registered in `package.json` `test:unit` and now runs in CI.
2. **Hourly update checks** — the backend checks its release channel automatically one hour after boot and hourly afterwards (first run at two minutes; `HYPERFAMILY_DISABLE_UPDATE_CHECK=1` disables it). It never starts a check while a download, install or completed notice owns the status file, always records `lastAutoCheckAt`, and treats an offline network as a normal outcome. Covered in `tests/updates.test.cjs`.
3. **Scrollbars** — themed scrollbars (Firefox `scrollbar-color`/`scrollbar-width` plus WebKit pseudo-elements) and a global reduced-motion rule appended to `theme/src/index.css`.
4. **MikroTik RouterOS, read-only** — binary RouterOS API client (`backend/src/routers/routeros.client.ts`, plain TCP 8291 and optional TLS 8292, plain and legacy MD5-challenge logins, bounded replies), encrypted per-router credentials (migration `0028`), `/api/v1/routers` endpoints with audit events, and a read-only Router details dialog on the branch page (identity, resources, addresses, interfaces). Commands are restricted to `print`-class operations and `tests/routeros.test.cjs` (9 tests) speaks the real protocol against a local mock server, asserting no path can write.
5. **Endpoint agent foundation** — central registry (migration `0029`: hashed enrollment tokens with 24 h TTL, hashed agent bearer tokens, request queue), `/api/v1/agents` API (issue/revoke tokens, enroll, heartbeat with version comparison and GIG/OKCS environment reporting, poll/answer whitelisted requests) with `tests/agents.test.cjs` (7 tests), a Settings → Agents console, and the .NET 8 Windows Service agent under `agent/` (automatic startup, one-time enrollment, DPAPI-protected identity and administrative-account configuration, heartbeat/poll loops that only answer centrally requested work) plus `scripts/install-agent.ps1`, `scripts/uninstall-agent.ps1` and `scripts/protect-agent-credential.ps1`. The Windows CI workflow compiles the agent on every push. Agent routes are bearer-only; Origin-guard exemptions are limited to the two cookie-free agent mutations and agent polling is exempt from the browser throttle while operator routes remain throttled.

Verification: `npm run backend:build`, full `npm run test:unit`, `npm run test:integration`, theme `npm run build`, `npm run theme:build:single`, and the Windows workflow compile steps — run again on the merge commit in CI.

**Honest limitations:** no physical MikroTik router, no Windows client with the agent installed, and no live LAN were available in this environment; hardware behavior is covered by protocol-mock and unit tests only, and agent rollout on real GIG/OKCS machines remains an operator acceptance step. The server stays loopback-only until the HTTPS/firewall gate completes, which also bounds where agents can point their `centralUrl`. A prebuilt agent archive is not yet attached to releases; agents are built from source (documented in `agent/README.md`).

## Latest IOS-XE port telemetry increment (1.1.10)

- Added parsers for EtherChannel membership, per-VLAN STP role/state, PoE power/device/class, port-security summary rows, and CDP/LLDP neighbors.
- Read-only probes are independent and optional; unsupported commands preserve their previous observation, while accepted empty tables clear stale rows.
- Values are normalized to abbreviated/long IOS-XE interface names and stored in new additive fields; manually entered port notes are not modified.
- Parser fixtures are included. Live Catalyst model/firmware and cabling acceptance is still required.

## Current switch-management implementation increment (2026-12-18)

- Product scope: Cisco IOS-XE only. normaliseVendor pins persisted/incoming vendor values to cisco_iosxe; adapterFor exposes only the IOS-XE adapter; unknown banners use a read-only generic adapter. Legacy adapter implementations are not part of the production registry.
- Structured port changes remain validated and generated by the backend, but the UI no longer shows a separate Preview/Confirm page in the port action dialog. The selected action initiates the prepared operation and returns per-port verification details.
- Terminal: provider-side ordered WebSocket send queue for snippets, pane-side queue for keystrokes while CONNECTING, exponential reconnect backoff with jitter, one-line input no longer writes raw content into Audit JSON, per-user active sessions capped at 24, and borrowed-session input locks during structured changes.
- SSH: preserve existing host-key TOFU pinning and key-change rejection; the code and tests continue to cover first-use pin and changed-key rejection.
- Port model: switchport mode, native VLAN, allowed VLANs, voice VLAN and err-disabled state/reason columns are additive. IOS-XE switchport detail parsing reads show interfaces switchport; a separate read-only show interfaces status err-disabled read captures per-port causes when available.
- SNMP: encrypted per-switch SNMPv3 SHA/AES credential storage, optional legacy SNMPv2c community storage, read-only sysDescr/system and IF-MIB/IF-X-MIB interface data, 64-bit counter preference with 32-bit fallback, and counter snapshots in interface_snapshots. Per-switch automatic polling is opt-in, disabled by default, configurable from 30 seconds to 60 minutes and limited to three concurrent reads. SNMP SET is not implemented.
- Seven persistent global themes are available: HyperFamily Light, HyperFamily Dark, Midnight Blue, Graphite, Ocean, Emerald and Sandstone.

Automated tests/CI status, Develop release tag and Windows/physical-switch acceptance must be updated after the final commit, using current GitHub evidence. Do not label the increment complete based only on source changes.

## 1. Original product brief and initial prompt

The original request is to build a professional infrastructure-management system for HyperFamily retail branches. The user is the IT/informatics operator and needs one central application to manage branches, network equipment, endpoints and operational connectivity.

The product must be a **browser-only web application installed on one Windows x64 workstation**. It runs as a background Windows Service and is opened from Chrome, Edge or another standard browser. It must not depend on Electron, Docker, a cloud-hosted runtime or a separately managed database server. The host currently uses a loopback URL; LAN access must remain disabled until HTTPS, authentication, Origin/CSRF, rate-limiting and Windows Firewall acceptance are complete.

The initial scope and confirmed constraints are captured in:
- `MASTER_SPECIFICATION.md` — product goals, scope, constraints, architecture and acceptance requirements.
- `IMPLEMENTATION_PROMPT.md` — authoritative agent instructions; supersedes any earlier Electron-oriented prompt.
- `ARCHITECTURE.md` — system boundaries and implementation architecture.
- `RULES.md` — mandatory branch, security, documentation and release rules.
- `ROADMAP.md` — phased status and outstanding work.

### Initial functional requirements

- Manage branches with name/ID, warehouse ID, up to three links, manager/contact and deputy/contact.
- Manage routers, switches, access points, NVRs, cameras, Windows clients, checkouts/POS and other infrastructure devices.
- Store device vendor/model, management IP, VLAN, location and related inventory attributes where applicable.
- Switch-port inventory is manually maintained in this phase.
- NVR/camera integration, SNMP, Windows endpoint agents, remote access and device-specific APIs are future capabilities and must not be represented as complete unless actually implemented and tested.
- Target scale is approximately 100–500 devices across branches.
- Initial user model is one administrator; retain schema extensibility for future roles.
- Device discovery is explicitly out of scope for the current phase.
- Preserve data across upgrades/uninstall. Legacy Electron data must be backed up and imported through a controlled, idempotent process; never delete the source automatically.
- The application should be easy to update through Main/Beta/Develop release channels, preferring small verified delta updates and falling back to a complete payload.

## 2. User and repository workflow requirements

These are hard constraints, not suggestions:

1. Exactly three long-lived branches: `main`, `beta`, `develop`.
2. **All active development and fixes must be committed directly to the existing `develop` branch.**
3. Do not create any new branch, feature branch, temporary branch or replacement branch.
4. Keep PR #1 open from `develop` to `beta`; do not open a second PR and do not merge it without the user's explicit instruction.
5. Never force-push. Before every commit/ref update, fetch the current `develop` HEAD and use a compare-and-swap expected SHA with `force:false`.
6. The user expects the agent to work autonomously on routine, reversible engineering tasks, complete as much remaining work as practical, run tests/CI, and publish the next Develop prerelease installer.
7. Do not claim a fix, test, commit, CI run, release or installer exists until the repository/CI/release evidence confirms it.
8. Keep documentation current. Update README, roadmap, changelog, architecture and this handoff when applicable.
9. Clearly distinguish source implementation, automated test evidence, Windows CI evidence and real workstation acceptance.
10. Keep the product browser-only. Electron sources may remain only for legacy migration/compatibility; do not build or ship Electron.

## 3. Architecture and operational model

- Frontend: React + TypeScript + Vite; static assets served by the local service.
- Backend: NestJS modular monolith.
- Host process: .NET 8 Windows Service supervises the Node.js backend.
- Database: service-owned SQLite under ProgramData, with WAL, foreign keys and versioned migrations.
- API: authenticated same-origin REST under `/api/v1`.
- Runtime UI: standard browser only.
- Network listener: loopback-only until the full LAN security gate passes.
- Installer: Windows x64 Inno Setup installer; immutable versioned release directories, staging/validation/promotion, rollback to the previous known-good version.
- Updates: Main/Beta/Develop channels, SHA-256 verification, delta package when the installed base matches, otherwise full payload fallback. Helper runs outside the supervised service process tree using Task Scheduler.
- Backups: SQLite online snapshots under ProgramData, integrity/foreign-key validation, SHA-256 manifest and bounded retention. Restore remains an offline operator procedure.

## 4. Implemented capabilities at the current baseline

The following are represented in the current repository and/or documented CI workflows. The next agent must re-verify the current code and tests before changing status labels.

### Core application and inventory
- NestJS API and SQLite database foundation, migrations and health endpoint.
- Administrator bootstrap, login/logout and cookie-backed sessions.
- Authenticated branch, device and manually maintained switch-port CRUD.
- Audit events for inventory mutations.
- Typed browser API client and authentication gate.
- Browser inventory integration and production frontend build.
- Legacy Electron database import utility with backup, integrity checks, transactional import and repeat-import guard; real workstation reconciliation remains pending.

### Windows service, installer and updates
- .NET 8 Windows Service supervises Node.js backend, hosts static browser assets and stores persistent data under ProgramData.
- Windows CI exercises clean install, immutable release staging, deliberate rejection of a broken candidate, rollback, health recovery, child-process restart, graceful stop, service restart and uninstall data preservation.
- Versioned installer and release payload workflow exist.
- Update flow supports delta packages, SHA-256 verification, full-payload fallback, external Task Scheduler helper, durable status and stale-operation recovery.
- Real Windows workstation install/upgrade/rollback/reboot acceptance remains required.
- Installer is unsigned because no code-signing certificate is configured; SmartScreen or endpoint policy may warn.

### Backups and recovery
- Initial and daily 02:00 local-time automatic snapshots plus manual snapshots.
- Online SQLite backup, integrity/foreign-key validation, SHA-256 and manifest.
- Settings page can list, preview approved inventory tables and download snapshots.
- 30 newest valid snapshots retained.
- Automated isolated recovery rehearsal exists. Actual service-stopped restore/restart on a disposable Windows workstation remains open.

### Monitoring and dashboard
- Manual authenticated ICMP checks for registered management IPv4 addresses.
- Independent persistent schedules for routers and non-router devices, each configurable from 1 to 60 seconds.
- Router scheduler runs inside the Windows Service, independent of browser sessions; it selects registered routers with valid IPv4 management addresses only.
- Non-router schedule is opt-in and excludes routers.
- Router history is persisted in SQLite with configurable retention from 1 to 30 days.
- Dashboard branch cards display router trend sparklines; selecting a branch shows an expanded router history chart and latest equipment status.
- Each ICMP request is read-only. No discovery, port scanning, SNMP, SSH/Telnet, MikroTik API, Hikvision API or remote configuration is performed by these checks.
- Current backend implementation processes up to 25 targets per scheduled group and uses batches of at most five concurrent probes. Probe process timeout is currently 2.5 seconds. These are current code facts, not a guarantee that overall CPU/network/API load is optimal.

## 5. Recent verified changes and release baseline

### Monitoring fixes already committed

- `08138731618ed9f3561433866ea096e0d9fa5e5a` — `fix(monitoring): accept boolean schedule enabled flag`
  - Corrected controller/input handling so the schedule `enabled` value is accepted as a boolean rather than incorrectly requiring a string.
- `ebff58a70bba4fa89b7bb02f6836aefb389c837f` — `fix(monitoring): refresh router history incrementally`
  - Corrected the history query contract and added incremental history retrieval using the `after` timestamp.
  - Reduced the dashboard polling interval from 30 seconds to 1 second.
  - Preserved existing history and append-only updates rather than re-fetching all history on every poll.
  - Improved scheduler cadence calculation from the previous due time.
- `e230a72ac8bfea047c72eb54ce4055fe410ad59d` — `fix(monitoring): reset cadence when interval changes`
  - If an interval changes while a run is active, schedule the next run using the new interval from completion time.
  - Preserve the existing cadence when the interval has not changed.

### CI evidence recorded for the 0.6.15 baseline

Commit `a02cb4ea64420ccc3d414b159f5c49037e33573e` — four workflows, all successful:
- Web Application Validation, push: `46648976145`
- Web Application Validation, pull request: `46648982827`
- Windows Service Validation, push: `46648976100`
- Windows Service Validation, pull request: `46648983026`

The Linux job ran backend build, 84 unit tests, 2 HTTP integration tests and the frontend type-check/production build. The Windows job ran the same unit tests, published the .NET service and browser payload, installed an immutable release, rejected a broken upgrade, verified rollback, compiled the Inno Setup installer, validated delta-package generation, created the incremental package and published the prerelease.

Earlier baseline for reference: commit `e230a72ac8bfea047c72eb54ce4055fe410ad59d` with runs `46637755232`, `46637755022`, `46637750576`, `46637750509`.

### Current Develop release

- Version/tag: `0.6.15-develop.46648976100`
- Release: https://github.com/aliajeli/hyperfamily-infrastructure-management/releases/tag/0.6.15-develop.46648976100
- Installer: https://github.com/aliajeli/hyperfamily-infrastructure-management/releases/download/0.6.15-develop.46648976100/HyperFamily-Infrastructure-Setup-x64.exe
- Verified assets: `HyperFamily-Infrastructure-Setup-x64.exe` (54,330,773 bytes), `HyperFamily-Infrastructure-Payload-x64.zip` (87,732,920 bytes), `HyperFamily-Infrastructure-Delta-x64.zip` (313,429 bytes), `DELTA-INFO.json` (286 bytes), `SHA256SUMS.txt` (409 bytes) — all `uploaded`.
- The tag object resolves to commit `a02cb4ea64420ccc3d414b159f5c49037e33573e`, which was `develop` HEAD at publish time. Not a draft; marked pre-release.
- Because this handoff update is a later `develop` commit, the newest develop release will carry a higher `<run_id>`; verify with `gh release list` before quoting.
- PR #1 remains open, not merged, base `beta`, head `develop`.
- Before using any of these values as current, verify GitHub again with `gh release list` and `git ls-remote origin refs/heads/develop`.

## 6. Resolved issue: dashboard showed `ThrottlerException: Too Many Requests`

### Symptom (reported 2026-12-01)

The dashboard home page displayed `ApiError: ThrottlerException: Too Many Requests` near the top.

### Confirmed root cause

The code evidence pointed at excessive **dashboard API polling**, not at excessive ICMP subprocesses:

- `src/App.tsx` `DashboardOverview` ran an initial load of `latest`, `schedule`, `routerSchedule`, `historyRetention` and full router history per router, plus a second effect that re-fetched full history on device/retention change and a selected-router effect that fetched full history again.
- A polling effect ran every **1,000 ms**, issuing one `latest` request plus one `routerHistory` request per registered router in parallel.
- With four routers that is roughly five requests per second (~300/minute) from one dashboard tab.
- `backend/src/app.module.ts` configured `ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }])` with a global `ThrottlerGuard`, so the ceiling is 60 requests per 60 seconds.
- `@nestjs/throttler` sets a `Retry-After` header and throws `ThrottlerException` with the message `ThrottlerException: Too Many Requests`, matching the reported text.
- Backend ICMP execution was already batched at 25 targets and five concurrent probes; the browser polling loop never invoked the check endpoint. The 429 was a request-volume problem, not a Ping storm.

### Implemented remediation (0.6.15)

Security was not relaxed: the global throttle remains at 60 requests/60 seconds.

1. **Single batched read.** `GET /api/v1/monitoring/dashboard` (`MonitoringService.getDashboard`) returns `serverTime`, `latest`, both schedules, `retentionDays`, per-router `routerHistory` (bounded to 2,000 samples per router) and `probeMetrics` in one authenticated response. Request count per cycle is constant, independent of router count.
2. **One refresh at a time.** `DashboardOverview` uses a single self-scheduling timer with an `inFlightRef` guard, so initial load, periodic refresh and the manual Refresh button can never overlap. The refresh interval is 8 seconds and is independent of the 1–60 second ICMP schedules.
3. **Incremental history.** `src/services/dashboard-data.ts` provides `computeDashboardAfter` (earliest last-sample across routers, `undefined` for a full fetch), `mergeRouterHistory`/`mergeDashboardHistories` (de-duplication by sample id, chronological ordering, 2,000-sample cap). Full history is fetched only on first load or retention change.
4. **No probes from the UI.** Refresh is read-only; probes remain the Windows Service schedulers and explicit operator checks. A regression test asserts `getDashboard()` never calls `probe()`.
5. **429 handling.** `ApiError` carries `status` and `retryAfterMs`. The dashboard applies `nextBackoffMs` (exponential, ±20% jitter, `Retry-After` honoured, floor 2 s, cap 60 s), keeps the last known results and shows "Monitoring data is temporarily rate-limited…" with a toolbar rate-limited state instead of a raw error.
6. **Shared probe queue.** `MonitoringService` now owns one bounded queue used by manual and both scheduled runs: `MAX_CONCURRENT_PROBES = 5`, `MAX_PROBE_QUEUE = 250`, per-device `inFlightDevices` de-duplication (claimed while queued too, so overlapping runs skip instead of double-probing), exponential error backoff `PROBE_ERROR_BACKOFF_BASE_MS = 5000` → `PROBE_ERROR_BACKOFF_MAX_MS = 60000` applied to scheduled runs only, guaranteed `releaseProbeSlot` on success/failure, child-process cleanup in `onModuleDestroy`, and metrics (`getProbeMetrics`) exposed via `GET /api/v1/monitoring/probe-metrics` and the dashboard "Probe engine" card.
7. **Preserved settings.** Router interval 1–60 s, non-router interval 1–60 s, router history retention 1–30 days, completion-based next-run calculation (no catch-up bursts), per-scheduler overlap flags.
8. **Live diagnostics.** `GET /api/v1/system/status` (session-guarded) returns measured uptime, runtime, memory, SQLite `quick_check` integrity, foreign-key state, journal mode, query latency, page usage, applied migrations, record counts and latest verified backup metadata — no filesystem paths. The Diagnostics page now runs four inventory checks plus five live service checks every 30 seconds instead of a demo checklist.

### Evidence

- `tests/dashboard-data.test.cjs` — 7 tests: refresh cadence vs. budget, cursor semantics, de-duplication, bounded window, router removal, backoff/`Retry-After`/jitter.
- `tests/monitoring.test.cjs` — 6 new tests: same-device de-duplication across overlapping runs, bounded concurrency, scheduled error backoff vs. manual availability, batched dashboard payload with router-only history, incremental `after` cursor, read-only dashboard.
- `tests/dashboard-http.integration.test.cjs` — HTTP coverage of the authenticated batched endpoint, `days`/`after` validation, 20 refresh cycles without throttling, live system status, and proof that a request flood is still rejected with `429` + `Retry-After`.
- `npm test`: 84 unit tests (83 pass, 1 skipped by design) and 2 HTTP integration tests pass. `npm run build` type-checks and builds.

### Still required

- Real Windows workstation acceptance: multi-branch dashboard under a 4-branch/16-till baseline, 100–500 device probe load, CPU/process-count measurement, and confirmation that no orphan `ping.exe` processes remain.
- Durable API-wide rate limiting: the global throttle is still process-local, so LAN exposure remains blocked.

## 6c. Dashboard layout revision (0.6.17)

Follow-up on user feedback after 0.6.16:

- Removed the redundant dashboard heading block (date eyebrow, "Infrastructure overview", description). The dashboard now renders only a slim toolbar; other pages keep their heading and Add buttons.
- Replaced the draggable widget board with a fixed three-row CSS Grid layout: statistics at exactly 25% each, Probe engine and Monitoring policy side by side, Branch connectivity underneath.
- Branch connectivity fits at least eight cards without page scrolling (4 columns x 2 rows, `minmax(0,1fr)` auto rows). More than eight branches scroll inside the panel; the page does not grow.
- Compact mode below 820 px viewport height keeps the three rows inside a short laptop viewport.
- Removed drag/resize entirely, along with the `react-grid-layout`, `react-resizable` and `@types/react-grid-layout` dependencies and `src/services/dashboard-layout.ts`. Layout tests moved to `tests/dashboard-charts.test.cjs` (chart helpers only).
- Removed the Quick actions card; those destinations stay in the sidebar and command palette.

## 6b. UI increment: widget board, branch pages, latency charts, full-page editors (0.6.16)

Requested and implemented in this increment:

1. **Branch cards must not look like the page background.** Dashboard branch cards now use an elevated teal-tinted gradient surface with a border and shadow (`.widget-branch-card`).
2. **Remove page bulk so scrolling is unnecessary.** Notifications and Reports replaced four stacked metric cards with a single compact summary strip; report tables are height-capped; list/diagnostic rows are tightened.
3. **Widgets behave like mobile app widgets.** The dashboard is a `react-grid-layout` board with drag handles, resize corners, per-breakpoint layouts saved in browser storage and a Reset Layout action. Library choice: `react-grid-layout@1.5.4` (stable 1.x line with `@types/react-grid-layout`); it was preferred over hand-rolled drag logic because it already provides collision handling, responsive breakpoints and resize constraints.
4. **Selecting a branch opens its own page.** `src/branch-page.tsx` provides a routed branch view with Overview/Equipment/Ping history/Contacts tabs and a branch-scoped ICMP check.
5. **Charts show ping in milliseconds.** `buildLatencySeries`, `summarizeLatency`, `latencyDomain` and `sparklinePath` in `src/services/dashboard-data.ts` plot measured latency, keep true gaps for no-reply samples and scale the branch sparkline by latency instead of reachable/no-reply.
6. **Adding a branch or a device opens its own page.** `src/inventory-page.tsx` provides `BranchEditorPage` and `DeviceEditorPage` with grouped fields, inline validation, summary sidebars and delete protection. The previous inventory modals were removed.

Files: `src/dashboard.tsx`, `src/branch-page.tsx`, `src/inventory-page.tsx`, `src/types.ts`, `src/inventory-options.ts`, `src/services/dashboard-layout.ts`, `src/services/dashboard-data.ts` (latency helpers), `src/App.tsx` (routing), `src/features.tsx` (compact strips), `src/styles.css` (widget/page/editor styles), `vite.config.ts` (0.0.0.0 preview host), `tests/dashboard-layout.test.cjs`.

Status: IMPLEMENTED IN SOURCE AND AUTOMATED-TESTED. Layout persistence/merging and the latency chart helpers have unit tests; `npm test` reports 93 passing unit tests (1 intentionally skipped) and 2 HTTP integration tests. No headless browser is available in the development sandbox, so drag/resize behavior, the branch page and the editors were verified by API contract and build only — **visual acceptance across seven themes and multiple viewports is still required on a real workstation.**

## 6d. Theme workspace prototype (isolated, not shipped)

Started from user feedback that the whole look should be rebuilt on a ready-made
dashboard template. Source: `Tailwind-Admin/free-tailwind-admin-dashboard-template`
(MIT). Nothing here changes the shipping app.

- Location: `theme/` — own `package.json`, `tsconfig.json`, `vite.config.ts`,
  `node_modules` and `dist`; ignored by the root build and CI.
- Stack: React 19.2, Vite 7, Tailwind CSS 4 (`@tailwindcss/vite`), shadcn/ui-style
  primitives over Radix, `@tabler/icons-react`, `recharts`, `cva` + `tailwind-merge`.
- Ports: dev server `5273`, proxies `/api` and `/health` to `127.0.0.1:4317`.
- Built: dark-first token system with light mode, 16 UI primitives, collapsible
  grouped sidebar, header with search/theme/notifications/account, dashboard
  (4 x 25% statistics, probe + policy side by side, branch panel showing eight
  cards without page scroll), sign-in gate against the real `/api/v1/auth/*`.
- Data: `src/lib/api.ts` maps the service's snake_case rows once at the edge;
  no backend change. Without a session or reachable service the dashboard shows a
  clearly labelled demo dataset.
- Root `package.json` gained only three helper scripts (`theme:install`,
  `theme:dev`, `theme:build`). Root dependencies, sources and tests untouched:
  `npm run build` still passes and `npm test` is unchanged.
- Template licence kept in `theme/LICENSE-TEMPLATE.md`.

Delivery path (0.6.19): the **publishing** workflow is
`windows-service-validation.yml` (not `windows-release.yml`, which 0.6.18 patched
by mistake). It runs `npm install --prefix theme`, `npm run theme:build:single`,
then requires `theme/dist-single/index.html` and copies it to
`staging/wwwroot/theme/`. The service serves it at `/theme/` from the same origin,
so the theme signs in and loads live data there. `/` stays the current app.
`preview/theme-preview.html` is the same file for offline, demo-only review.

Payload evidence for 0.6.19 (`46898485267`): the zip grew from 87,740,454 to
87,984,435 bytes (+243,981), which matches the gzip size of the 842,505-byte
theme file (242,266 bytes) within archive overhead. Staging also hard-fails when
the theme file is absent, so a release cannot silently ship without it.

Next: port Branches, Devices, Monitoring, Reports and Settings one page at a time,
then decide whether to adopt the theme in the shipping app (React 18 -> 19
upgrade would be a separate, explicitly approved increment).

## 6e. Console adoption: the new theme is the application (0.7.0)

The user approved the theme and asked for every page to be rebuilt with it.

### Delivery layout
- `theme/` builds the application now served at **`/`**.
- The previous interface is still built by the repository root and staged at
  **`/legacy/`** for one release, so a rollback needs no reinstall.
- `windows-service-validation.yml` (the publishing workflow) stages
  `theme/dist-single/index.html` as `wwwroot/index.html`, the same file as
  `wwwroot/theme/index.html`, and `dist/*` as `wwwroot/legacy/*`.

### Pages ported (all reachable from the sidebar)
Dashboard, Branches, Branch details with Overview / Equipment / Ping history /
Contacts tabs, Branch editor, Devices, Device editor, Monitoring (policies,
retention, latest probe results), Topology, Diagnostics, Reports (CSV export),
Notifications, Settings (updates, service runtime, backups), Terminal, Remote
desktop, Help centre.

### Boundaries kept
- Backend, schema, endpoints, rate limiter and Windows service untouched.
- Product contract preserved: router and other devices 1-60 s independently,
  retention 1-30 days.
- Validation preserved: unique branch name, IPv4 format, duplicate management IP.
- Demo-labelled pages stay demo-labelled (Topology, Terminal, Remote desktop).

### Verification performed in-sandbox
- `tsc` and `vite build` clean for the theme; root `npm test` (87 unit + 2
  integration) and `npm run build` still pass.
- Live service: all read endpoints used by the pages returned 200; branch create,
  device create/update/delete, monitoring schedule and retention writes all
  succeeded, then the QA records were deleted and the policy restored
  (4 branches, 16 devices verified afterwards).
- Deployed-layout rehearsal with `HYPERFAMILY_WEB_ROOT`: `/` served the new
  console, `/legacy/` served the previous app, `/legacy/assets/*` resolved, and a
  same-origin login plus `GET /api/v1/branches` returned the four real branches.

### Not verified
- Visual inspection in a real browser (no headless browser in the sandbox) and
  the installed Windows service on the user's machine.

## 6f. Cameras (Hikvision ISAPI) and session handling (0.7.1)

### Camera layer (new backend module)
- `backend/db/migrations/0008_camera_credentials.sql`: per-device credentials,
  AES-256-GCM ciphertext + iv + tag. Cascades when the device is deleted.
- `backend/src/cameras/`:
  - `camera-crypto.ts` - seal/open with a key derived from
    `HYPERFAMILY_SECRET` (fallback: database path), so credentials survive
    restarts. Passwords are never returned by any endpoint.
  - `hikvision-parse.ts` - pure ISAPI XML and digest parsers (unit-tested).
  - `hikvision.client.ts` - read-only ISAPI GET with digest auth, 6 s timeout,
    512 KB body cap. TLS is only HTTP today; `secure` is carried for later.
  - `cameras.service.ts` / `cameras.controller.ts` - `GET sources`,
    `GET sources/:id/probe`, `POST probe` (batched, 4 at a time),
    `PUT|DELETE sources/:id/credentials`. All guarded by `SessionGuard`.
- Only two read-only endpoints are called: `/ISAPI/System/deviceInfo` and
  `/ISAPI/ContentMgmt/InputProxy/channels`. No snapshots, no streaming, no writes.
- Device errors are surfaced verbatim (`network`, `auth`, `protocol`); camera
  rows are never fabricated.

### Sign-in repair
- The theme now installs a global 401 handler in `lib/api.ts`
  (`setUnauthorizedHandler`, opt-out via `skipAuthRedirect` for the auth calls
  themselves). Any 401 from any page returns to the sign-in card.
- `main.tsx` revalidates `/auth/me` on window focus and every 120 s while signed
  in, so an expired cookie is caught before the operator hits a dead page.
- The sign-in card distinguishes 401/403 (wrong password), network error
  (service stopped) and the bootstrap (first-run) case.

### Verified in-sandbox
- `npm test`: 96 unit tests pass (1 intentionally skipped) plus 2 integration;
  9 of them cover camera encryption, tamper detection, digest headers and the
  ISAPI parsers.
- Live service: `GET /cameras/sources` returns only NVR/camera devices and is
  401 without a session; saving a password stores ciphertext only (verified by
  reading the database directly); an unreachable host reports
  `The device refused the connection.` with kind `network`; deleting the device
  removes the credential row.
- Session expiry: expiring `auth_sessions.expires_at` turned `/auth/me`,
  `/branches` and `/cameras/sources` into 401 and a fresh login restored access.

### Not verified
- A real Hikvision NVR: no device is reachable from this sandbox, so the digest
  handshake and XML shapes are verified against fixtures, not hardware. The user
  must confirm against their NVR.

## 6g. Sign-in root cause and settings restructure (0.7.2)

### Root cause of "stays on the page and shows Unauthorized"
`theme/scripts/inline.mjs` injected `window.__THEME_PREVIEW_FILE__ = true` into the
single-file build. That same file ships as `wwwroot/index.html`, so the deployed
application evaluated `isFilePreview === true`, the Boot component returned early
before installing the 401 handler, and the shell kept rendering demo data while
requests failed with 401. The legacy app has no such flag, which is why it
behaved correctly.

Fix: the flag injection is removed and `isFilePreview` is now
`window.location.protocol === 'file:'` only. Verified that the built artifact
contains zero references to the flag and that `protocol==="file:"` survives
minification.

### Settings restructure
- `theme/src/views/settings-view.tsx` is now tabbed: Monitoring, Camera accounts,
  Updates, Backups, Service.
- `theme/src/views/settings/monitoring-settings.tsx` owns both probe cadences and
  retention (1-60 s per device class, 1-30 days), unchanged contract.
- `theme/src/views/settings/camera-credentials.tsx` owns NVR username/password
  and tests the device right after saving.
- `Monitoring` now only shows the latest probe results and the manual check.

### Verified in-sandbox
- Deployed rehearsal (`HYPERFAMILY_WEB_ROOT` -> single-file at `/`, old build at
  `/legacy`): login 201, `/auth/me`, `/branches`, `/cameras/sources` and
  `/monitoring/schedule` all 200; after expiring `auth_sessions`, the same cookie
  returned 401 for every endpoint, which is the condition that now renders the
  sign-in card.

## 6h. Update console, ISAPI coverage and the dependency matrix (0.7.3)

### Why "update / install" felt broken
1. `views/settings-view.tsx` read `updates/status` once on mount and never again.
   The themed shell has no update poller (the legacy `src/App.tsx` does), so after
   Download or Install the screen stayed frozen on its first snapshot.
   Fixed by `views/settings/updates.tsx`: polls every 2 s while
   `downloading|installing|completed`, renders a progress bar with bytes and rate,
   gives up with a clear message after 8 min, and reloads once on `completed`.
2. The Install button was enabled from a *check* result, but `startInstall()`
   requires `state === 'downloaded'`. It is now gated on the verified download.
3. The channel list offered `stable` while the service only accepted
   `main`; `normalizeChannel` maps it and rejects everything else.
4. Channel matching was an inline filter with no test. It is now
   `releaseMatchesChannel`, covered by unit tests, so `main` cannot match a
   `-develop.` tag.
5. Upstream failures (GitHub unreachable, DNS, proxy) surfaced as HTTP 500
   "Internal server error" because Nest maps unknown errors that way.
   `withUpstreamErrors` converts them to 503 with the redacted cause.
6. `scripts/apply-update.ps1` called `Get-Process` inside `Set-UpdateStatus`
   without a `try`. A denied process query would abort the helper before the
   first phase. Diagnostics are now non-fatal.
7. `apply-update.ps1` is resolved from `cwd` or the active release, so the helper
   is found when the service does not run from the package root.

### Hikvision ISAPI coverage
| Endpoint | Purpose | Read-only |
| --- | --- | --- |
| `/ISAPI/System/deviceInfo` | model, serial, firmware | yes |
| `/ISAPI/ContentMgmt/InputProxy/channels` | channel ids and names | yes |
| `/ISAPI/ContentMgmt/InputProxy/channels/status` | online / isStreaming | yes |

Digest auth only (the devices do not enable Basic), 6 s timeout, 512 KB body cap,
`redirect: 'error'`, and TLS verification is skipped only for the device's own
self-signed certificate. `online` is `boolean | null`; `null` means the firmware
publishes no status collection and the UI shows `?` rather than a false alarm.
`tests/isapi.test.cjs` exercises this against a loopback server that performs
real digest authentication.

### Dependency matrix (disclosure owed since 0.7.0)
Both manifests are on the newest release that their peer ranges allow; the only
available in-major upgrade was applied.

| Package | Installed | Newest | Decision |
| --- | --- | --- | --- |
| argon2 | 0.45.2 | 0.45.2 | **upgraded** from 0.41.1; hash/verify re-tested |
| better-sqlite3 | 11.10.0 | 13.2.0 | held: native rebuild, DB-gate risk |
| @nestjs/{common,core,platform-express} | 10.4.22 | 12.6.3 | held: two majors |
| react / react-dom (legacy app) | 18.3.1 | 19.3.1 | held: theme already runs React 19 |
| vite (root) | 6.4.6 | 8.4.1 | held: theme builds on its own Vite 7 |
| typescript | 5.7.3 | 7.0.2 | held |
| recharts | 2.15.4 | 3.11.3 | held: chart API changed |
| lucide-react | 0.468.0 | 1.87.0 | held: icon renames |
| @types/{node,react,react-dom,better-sqlite3} | current | newer | held with their runtime |

Theme workspace (`theme/`, React 19.2 + Vite 7.3.8 + Tailwind 4.1.13, 12
`@radix-ui/*`, cva, clsx, tailwind-merge, `@tabler/icons-react`, recharts 2.15.4,
lucide-react 0.544): every Radix package, tailwind, cva, clsx, tailwind-merge and
tabler is already newest. Held: `vite` 8, `typescript` 7, `recharts` 3,
`lucide-react` 1, `@vitejs/plugin-react` 6 — all breaking majors that would put
the shared single-file build at risk for no functional gain.

## 6i. Release pipeline defects found and fixed (0.7.3)

Three independent faults had been failing `Windows Service Validation` on every
`develop` push. All are fixed and the workflow is green end to end (fix commit
`185e85d`, release `0.7.3-develop.47090524403`).

1. **`dist/` does not exist on CI.** `.gitignore` excludes `dist/`, and the
   legacy interface served at `/legacy` is built from `src/` into `dist/`. The
   staging step copied `dist/*`, so it threw `Cannot find path ...\dist`. Both
   Windows workflows now run `npm run build` and assert `dist/index.html`.
2. **The lockfile was Linux-only.** It had been written by an install performed
   in this sandbox, so it recorded only `@rollup/rollup-linux-*`. On Windows,
   `npm install` therefore never fetched `@rollup/rollup-win32-x64-msvc` and
   `npm run build` failed with `MODULE_NOT_FOUND` inside rollup. The lockfile is
   regenerated (338 packages, all four rollup Windows packages present) and all
   workflows use `npm ci`.
3. **Diagnosis was impossible from here.** `gh run view --log` fails against
   `results-receiver`, so a bare "exit code 1" was all the evidence available.
   Every build and test step now echoes its output inside a group and emits a
   `::error title=...` annotation containing the failing command or the last
   lines of output. This is how the two faults above were found; keep the pattern
   for new steps.

Staging now copies `node_modules` with `robocopy` (`/E /R:2 /W:2`, exit < 8 is
success) and verifies the payload (`HyperFamily.Service.exe`, `runtime/node.exe`,
`backend-dist/main.js`, `wwwroot/index.html`, `wwwroot/legacy/index.html`,
`0001_core.sql`, `scripts/apply-update.ps1`) before the installer runs.

## 6j. Cameras on DVRs and standalone cameras (0.7.4), and the pull-request reset

### Why "the model is detected but no cameras appear"
`fetchChannels` only ever requested `/ISAPI/ContentMgmt/InputProxy/channels`.
That document belongs to **NVRs**. A **DVR** answers
`/ISAPI/ContentMgmt/StreamingProxy/channels`, and a **standalone IP camera**
answers the legacy `/ISAPI/Streaming/channels`. Device info is served at
`/ISAPI/System/deviceInfo` on every family, which is exactly why the model and
serial appeared while the channel list stayed empty.

`fetchChannels` now walks `CHANNEL_CANDIDATES` in order and stops at the first
answer that contains at least one channel. It returns
`{ channels, discovery }`, where `discovery.attempted` records the reply from
every path tried, and `discovery.source` names the winning family. Notes for
future work:

| Family | Path | Element | Name field | State field |
| --- | --- | --- | --- | --- |
| InputProxy (NVR) | `ContentMgmt/InputProxy/channels` | `<InputProxyChannel>` | `name` | `online` |
| StreamingProxy (DVR) | `ContentMgmt/StreamingProxy/channels` | `<StreamingProxyChannel>`, `<DVRChannel>`, `<DVRChannelEntry>` | `channelName` | `enabled` |
| Streaming (camera) | `Streaming/channels` | `<StreamingChannel>`, `<VideoInputChannel>` | `channelName` | `enabled` |

Network failures abort immediately (they are not endpoint problems), 401/403 on
a path moves to the next candidate but is remembered, and if every candidate
fails with auth the auth error is raised. A device that answers but lists nothing
is reported as `errorKind: 'unsupported'` with the per-path explanations.

### Diagnostics endpoint
`GET /api/v1/cameras/sources/:deviceId/diagnose` performs read-only GETs against
`deviceInfo`, `InputProxy/channels`, `InputProxy/channels/status`,
`StreamingProxy/channels` and `Streaming/channels`, returning `{ok, status,
excerpt}` for each. The Cameras page's **Diagnose** button renders those rows.

When a device lists no cameras, check in this order:
1. Every path answers 401/403 → the account lacks **Remote: Configure** /
   **Camera Management** permission on the device.
2. `StreamingProxy/channels` answers but is empty → the recorder has no inputs
   enabled (analogue channels are disabled in the device's own menu).
3. Every path answers 404 → the firmware moved the document; add the new path to
   `CHANNEL_CANDIDATES` and a test to `tests/isapi.test.cjs`.

### Pull requests
- **#1 (`develop → beta`, 252 commits) was closed without merging.** Its content
  is fully contained in `develop`; a 252-commit review is meaningless and would
  make a beta failure untraceable.
- **#2 (`develop → beta`) replaces it** and carries the validated 0.7.x line.
  All checks pass on its head commit (`service-smoke`, `validate`).
- Rule still in force: never merge to `beta`/`main` without explicit approval.
  The maintainer has approved merging once the real-Windows gates below pass.

## 6k. DS-7732NI-K4: every endpoint answered 200 and no cameras appeared (0.7.5)

### The defect
`parseChannelsXml` located records with
`new RegExp('<' + name + '>[\\s\\S]*?</' + name + '>')`. K4 firmware (V4.32.116)
emits `<InputProxyChannel version="2.0">` and, on some pages,
`<ns:InputProxyChannel>`; the pattern requires the closing `>` immediately after
the name, so **no record ever matched** and every document parsed to an empty
array. Because the code had no way to report *why* a document produced nothing,
the console said "the device answered but listed no channels" for a recorder full
of cameras.

Never parse ISAPI XML with a name-anchored regex. Use `findElements`, which
accepts `(prefix:)?Name( attributes)?>` and walks to the matching close tag.

### What the parsers guarantee now
| Concern | Behaviour |
| --- | --- |
| Namespaces / attributes | `<ns:X>`, `<X version="2.0">` both match |
| Duplicate element names | depth-walked, never truncated at a nested `<id>` |
| Empty body | `ParseReport.error = 'The device returned an empty body.'` |
| Invalid XML | element census is empty, error says so, excerpt is kept |
| 401 / 403 | `HikvisionError` kind `auth`, 403 names the missing permission |
| Timeout / DNS | kind `network`; aborts discovery without touching stored rows |
| Empty 200 | `authoritative: false`, `source: ''`, per-path report retained |
| Unknown state | `online: null` end to end; UI renders `?`, never "offline" |

### Endpoints, by role
| Role | Path |
| --- | --- |
| Primary (IP cameras behind an NVR) | `ContentMgmt/InputProxy/channels` + `…/status` |
| Primary (the NVR's own video inputs) | `System/Video/inputs/channels` |
| Supplementary only | `ContentMgmt/StreamingProxy/channels`, `Streaming/channels` |

Streaming documents never determine the camera count: one camera exposes several
streams, so counting them invents cameras.

### Persistence (migration 0009)
`cameras` holds one row per `(device_id, channel_id)` with name, IP, port,
`state`, `detect_result`, `listed_by`, `first_seen_at`, `last_checked_at`.
Rules, all covered by `tests/cameras-persistence.test.cjs`:

1. A successful probe upserts; running it repeatedly never duplicates a row.
2. A camera missing from a listing is set to `unknown`; it is never deleted.
3. A failed probe writes nothing, so an outage cannot mark anything offline.
4. Deleting a device cascades its cameras; other NVRs are untouched.

`GET /api/v1/cameras/stored[?deviceId=]` returns them; the Cameras page renders
them inside the recorder that reported them, so they survive refreshes and
device outages (see §6l for the 0.7.6 layout).

### If the K4 still lists nothing
Open **Cameras → Diagnose**. Read the census line for
`ContentMgmt/InputProxy/channels`:
- root `<InputProxyChannelList>` with `InputProxyChannel×N` and N still 0 in the
  UI → a parser bug; add the fixture to `tests/isapi.test.cjs`.
- root `<ResponseStatus>` → the device refused that document; check the
  permission note on the same panel.
- `InputProxyChannelList×1` only → the recorder genuinely has no inputs
  configured (all channels disabled in its own menu).
- `chanDetectResult` values are the device's own words about each input.

## 6l. Cameras page layout and re-check policy (0.7.6)

Four field requests drove this, from a deployment with more than one site on the
Cameras page:

1. remembered cameras must appear under the recorder that reported them,
2. recorders must be grouped by branch,
3. the counts must be large and model/serial/firmware small,
4. every page open must re-check, and a manual re-check must exist.

Layout in `theme/src/views/cameras-view.tsx`:

| Level | Content |
| --- | --- |
| Header | recorder count, branch count, "checked HH:MM:SS", **Reload**, **Check all now** |
| All cameras card | page-wide `renderCounts(totals, 'lg')` in a 4-cell grid |
| Branch `<section>` | branch name, recorder count, branch online/offline/unknown/total |
| Recorder `Card` | name, one-line `host · model · firmware`, 4 large counts, `SN …` at 9 px, the camera rows this recorder reported, then Check now / Diagnose / password actions |

`renderCounts(counts, 'lg' | 'sm')` is the single place numbers are rendered
(`text-2xl xl:text-3xl` for the page total, `text-lg` per recorder) so the four
cells CAMERAS / ONLINE / OFFLINE / UNKNOWN can never drift apart in wording or
tone. There is no global remembered-cameras table any more.

Data resolution per recorder is `channelsFor(deviceId)`:

1. a live probe that returned `reachable` **and** at least one channel,
2. otherwise the rows from `cameras/stored` for that device, flagged
   `fromMemory` so the card can say it is showing the last reported state.

A refresh therefore never blanks the page, and a blank card never means
"offline": the counts derive from `state`, where `unknown` is its own bucket.

Re-check policy: a `useRef` guard (`autoChecked`) runs `probeAll()` once per
mount, when the sources are loaded and at least one has credentials. React's
double effect run in development cannot fire it twice. The manual paths are
**Check all now** in the header and **Check now** on each card; both refresh
`cameras/stored` and the `checkedAt` timestamp.

## 6m. Measured device status and channel releases (0.8.0)

### Device status moved from the form to the probe

The device editor used to offer a status dropdown, so `devices.status` recorded
what an operator believed rather than what the network measured. The contract is
now:

| Value | Owner | Rule |
| --- | --- | --- |
| `online` | probe | last check received an echo reply |
| `offline` | probe | last check completed with no reply |
| `warning` | probe | the probe itself failed (no ping utility, spawn error) |
| `unknown` | nobody | never measured: no management IP, or not probed yet |
| `maintenance` | operator | explicit pin; the probe records but does not overwrite |

Implementation points, all covered by `tests/device-status.test.cjs`:

1. `backend/src/inventory/device-status.ts` holds `statusForProbeResult`,
   `DEVICE_STATUSES`, `isOperatorSettableStatus` and `validIpv4`. It is the only
   place a probe result becomes a status, and it imports nothing, so both the
   inventory and the monitoring service can use it without a cycle.
2. `MonitoringService.checkRegisteredDevices` writes
   `UPDATE devices SET status=?, last_checked_at=? ... WHERE status<>'maintenance'`
   inside the same transaction as the `monitoring_checks` upsert and the audit
   row. The audit `details_json` carries the derived status.
3. `InventoryService.createDevice` accepts only `maintenance` or `unknown` from
   the client and fires `queueInitialProbe` (`setImmediate`, result ignored) when
   the management address is a valid IPv4. `InventoryMutationService.updateDevice`
   enforces the same rule.
4. `runScheduledCheck` filters malformed addresses **before** calling
   `checkRegisteredDevices`, because that method throws on the first bad address
   and would otherwise abort the whole run.
5. Migration `0010_device_status_automation.sql` adds `devices.last_checked_at`,
   resets previously typed statuses to `unknown`, and enables the non-router
   schedule at 30 seconds — the reason the two "monitoring defaults off"
   assertions in `monitoring.test.cjs` and `dashboard-http.integration.test.cjs`
   were updated rather than "fixed".
6. The browser polls `GET /api/v1/devices` every 10 seconds
   (`STATUS_POLL_MS` in `console-provider.tsx`), pauses on `visibilitychange`
   while hidden, and refreshes immediately on return.

Never reintroduce a status field in the device form: `Status` there is a
read-only badge. If a device must be taken out of monitoring, pin it to
`maintenance`; do not write `offline`.

### One workflow, three channels

`.github/workflows/windows-service-validation.yml` now triggers on push to
`develop`, `beta` and `main`, and on pull requests into `beta` and `main`.

| ref | channel | tag | release |
| --- | --- | --- | --- |
| `develop` | develop | `X.Y.Z-develop.<run_id>` | prerelease |
| `beta` | beta | `X.Y.Z-beta.<run_id>` | prerelease |
| `main` | stable | `vX.Y.Z` | full release |
| pull request | validate | none | nothing published |

Two scripts own the mechanics so all channels behave identically:

- `scripts/resolve-release-tag.ps1` reads `package.json` and writes `tag`,
  `version`, `prerelease` and `channel` outputs. A pull request sets
  `channel=validate` and exits without a tag, which is what keeps PRs from
  publishing.
- `scripts/publish-release.ps1` compiles the installer, zips the payload, builds
  the delta against the previous release **on the same channel**, writes
  `SHA256SUMS.txt`, then creates the release with `gh release create`, or
  updates it with `gh release upload --clobber` when it already exists. Retrying
  a failed publish is therefore safe.

`deltaBaseAccepts` in `updates.service.ts` only accepts a delta whose
`baseVersion` equals the installed version (ignoring a leading `v`). A delta is a
file-level diff; applying it to any other payload is undefined. Do not
"helpfully" widen that comparison to a version range.

Version collisions are rejected: merging to `main` fails when the
`package.json` version is already published from a different commit.

## 6n. The three reported update failures and their real causes (0.8.1)

The operator reported: *sometimes it does not download*, *sometimes it does not
install*, *sometimes it downloads the full installer instead of the changes*.
Each symptom had a distinct cause. Do not "simplify" any of the following back
to the previous shape.

### 1. "Sometimes it does not download"

`download()` performed one `fetch`, piped the body to a file and returned. There
was no timeout, no retry and no resume: a dropped TCP connection, a half-open
socket or a CDN hiccup ended the transfer permanently, and the bytes already
received were discarded.

Replaced by `backend/src/updates/download.ts` (`downloadResumable`):

- five attempts, each an HTTP `Range` request continuing from `<dest>.part`;
- 45 s no-bytes stall timeout — the abort signal is passed to the **stream
  pipeline**, not only to `fetch` (aborting `fetch` does not destroy a web
  stream already handed to a pipe, so the stall timer did nothing until the
  pipeline was given `{ signal }`);
- **the stall timer must not be `unref()`d** — an unref'd timer does not keep
  the event loop alive, so the stall was never detected in a quiet process;
- backoff `min(30 s, 2 s · 2^(n-1))` with ±25 % jitter;
- `416` means the partial file is already complete: hash and accept it;
- `200` in answer to a `Range` request means the server ignored it: truncate and
  restart rather than append;
- content-length and SHA-256 are both verified before the file is renamed into
  place; a rejected body deletes the partial so it is never resumed;
- `resolveUrl()` is a callback called **per attempt**, because GitHub's signed
  asset URL expires within minutes.

If a resumed transfer then stalls, its partial file is deleted: the appended
bytes cannot be distinguished from corruption.

### 2. "Sometimes it does not install"

**Correction — a first, wrong diagnosis.** An early attempt "fixed" the task XML
by adding `<UserId>S-1-5-18</UserId>` and `<LogonType>ServiceAccount</LogonType>`
to the principal. That is wrong for this workflow: `schtasks /Create /XML … /RU
SYSTEM` fills the principal itself, and spelling it out made the **Windows CI job
fail for real** with *"The task XML contains a value which is incorrectly
formatted or out of range."* The definition was already valid — the CI job
registers and runs this task on a real Windows host. Never add those elements;
the assertion in `tests/updates.test.cjs` enforces their absence.

- **Recovery declared every live install dead.** The service restarts *during*
  the install, so the new process sees an `installing` record written by the
  helper. `refreshPersistedState()` called
  `recoverPersistedUpdate(state, false)` — hard-coding "the helper is not
  running" — which turned a healthy install into *"the installation failed"*.
  It now checks the helper PID with `isProcessRunning()`. Regression test:
  *an install survives the service restart it causes* in `tests/updates.test.cjs`.

Supporting hardening: transient Task Scheduler sharing violations are retried
three times, staging retries to survive antivirus locks, free space is checked
before staging (512 MB, named error), abandoned `.staging-*` directories are
removed, and the verified package plus its `.part` file are deleted **only**
after a completed install (they previously stayed in `ProgramData` for ever,
about 90 MB per update).

### 3. "Sometimes it downloads the full installer instead of the changes"

The first cause was in the **publisher**, not the updater. `publish-release.ps1`
looked only at the same channel for a base payload, so the first release on a
channel (the first `beta`, for example) was published full-only — and every
workstation that installed it could never be offered a delta. It now falls back
to the nearest older channel (`beta` → `develop`, `main` → `beta` → `develop`).
That is safe because those payloads are the same sources promoted forward, and
`selectUpdatePackage` still requires the installed version to equal the delta's
base exactly.


`packageFor()` silently fell back to the full payload on any delta-info or
checksum problem, and on an installed version that is not the delta's base
version. The operator saw a large download with no explanation.

Every fallback now records a human reason in `pendingDeltaFallback`, surfaced as
`deltaFallback` on both the check and the status, and shown in the Updates page.
`POST /api/v1/updates/download?full=1` ("Download the full package instead") is
the explicit way to ask for the full payload. `DELTA-INFO.json` is parsed after
stripping a UTF-8 BOM.

### Verification

`tests/update-download.test.cjs` (12 tests) covers resume after a drop, the
partial file surviving a failure, stall abort and retry, a server ignoring the
range request, checksum rejection, content-length mismatch, the 416 path,
backoff bounds, exact manifest matching, progress messages, delta-to-full
selection with its reason, and `discardPartial`. `tests/updates.test.cjs` covers
the task XML principal and the restart recovery.

**Still requires a real workstation:** an actual end-to-end upgrade through Task
Scheduler, and the install acceptance gate in section 7.

## 6o. Switch ports and the reload loop (0.9.0)

### Switch ports had a table, an endpoint and no way to reach either

`device_ports` has existed since `0001_core.sql`, `POST /devices/:id/ports`
worked, and the console had nothing. A switch's ports therefore could not be
defined at all. `0.9.0` adds the **Ports** action and two paths into the same
table.

Both paths are required; do not "simplify" to SNMP only. The manual row is where
the patch-panel label and note live, and no switch knows them.

- **`backend/src/snmp/snmp.client.ts`** — hand-written SNMPv2c over `node:dgram`
  with a BER encoder/decoder. Written rather than added as a dependency because
  the installer is already 54 MB and needs one PDU type only. Tests build real
  packets; the `int()` helper in the test file must encode full 4-byte request
  ids or replies are rejected as "a different request" (that failure is correct
  behaviour and cost an hour to find).
- **`backend/src/snmp/switch-ports.service.ts`** — the coexistence rules:
  - a `manual` row keeps its `name` and `details` for ever; a probe updates only
    `status`, `vlan_id` and `updated_at`;
  - a row is deleted only when `source='snmp'` and the switch no longer reports
    it;
  - a failed probe writes nothing, so a flaky network cannot empty the inventory;
  - only `ifType` 6 (ethernetCsmacd) becomes a port — `Vlan1` and loopback are
    not patch-panel ports.
- **`ifAlias` wins over `ifDescr`** for the name, and the VLAN comes from
  `dot1qPvid`, not from a guess that an unnamed port is VLAN 1.
- **The community string is never stored** — per request only, absent from the
  database, the log and browser storage.
- `HYPERFAMILY_SNMP_PORT` (or `port` in the request) overrides 161, which is how
  the test agent on an unprivileged port is queried.

### The Updates page reloaded itself for ever

The helper writes `state: completed` to `update-status.json`. Nothing cleared it,
so each visit read a finished installation, showed *“Installed — reloading”* and
reloaded; the "already reloaded" flag was a `useRef`, which the reload discards,
so it looped and Check/Download were unreachable.

Three independent guards now exist — keep all three:

1. `POST /api/v1/updates/acknowledge` clears `completed` to `idle` and persists
   it (`acknowledgeCompleted()` in `updates.service.ts`), so the loop is broken on
   disk even if the tab closes;
2. `localStorage['hf-update-reloaded-version']` survives the reload, so a reload
   happens at most once per installed version;
3. a stale `completed` found on first load is acknowledged immediately, so an
   install that finished while the tab was closed does not trap the page.

## 6p. Publishing to `main` for the first time (1.0.0), and why it failed three times

`main` had never had a release, so the first stable publish was the first time
this code path ran. It failed three times at **Resolve release channel and tag**,
with every later step skipped and only `Process completed with exit code 1` as
evidence. Two of the three fixes were aimed at the wrong layer. Recorded here so
it is not re-diagnosed from scratch:

1. **Wrong diagnosis #1 — "the 404 throws".** The guard's `gh release view` was
   wrapped in `try`/`catch`. PowerShell never threw, so nothing changed.
2. **Wrong diagnosis #2 — "the step hides its reason".** The step was made to
   print exit codes and output and to downgrade failures to warnings. Still failed,
   because the step itself was returning 1.
3. **Actual cause — the wrapper's exit code.** GitHub's `pwsh` shell writes the
   step to a file ending in **`exit $LASTEXITCODE`**. The guard intentionally asks
   for `v1.0.0`, which does not exist yet, and `gh` exits 1 for a missing release.
   PowerShell succeeded and the script reached its end, but the step exited 1.
   `develop` and `beta` never hit this because their guards do no lookup at all.

The fix is `$LASTEXITCODE = 0; exit 0` at the end of that step, after the guard
has decided. The guard still throws for the one case that must stop a release: a
version already published from a **different commit**.

**Rule for any future pwsh step that runs a command allowed to fail:** end the
step with an explicit `exit 0` (or a deliberate non-zero), never rely on the
wrapper. `$ErrorActionPreference='Stop'` does not cover native exit codes, and
`2>$null` does not reset `$LASTEXITCODE`.

Result: `v1.0.0` published with five assets — installer, payload (88,459,327 B),
delta (283,182 B, 0.3 % of the payload), `DELTA-INFO.json` and
`SHA256SUMS.txt` — and 1.0.0 is the baseline the next stable delta is built from.

### Pull request rules

`arena/* or feature -> develop -> beta -> main`, pull request **into** the branch
being promoted to. `.github/pull_request_template.md` requires the symptom, the
verification commands with real output, the risk and the rollback.
`.github/CODEOWNERS` covers workflows, packaging, scripts, migrations, the
updater and the inventory service.

## 6q. Switch Manager and integrated terminal (1.1.0)


Delivered on `arena/cc9f419d-hyperfamily-infrastructure-man` from `develop`
@ `6a792b5`. Migration `0011_switch_manager`; new backend module
`backend/src/switch-manager/`; new console pages `/switches`, `/switches/:id` and
`/terminal`.

### What exists now

- **Inventory-driven switch list.** Every row is a device already registered with
  type `Switch`. Branches, search, sorting and port counts; the count comes from
  the device once read (`portSource: 'device'`), from the operator's `device_ports`
  rows before that (`'manual'`), or is zero (`'none'`). A vendor chosen explicitly
  for the connection wins; otherwise the free-text inventory vendor is mapped
  (`vendorFromInventory`), and an unknown vendor stays `generic` rather than
  guessing a command set.
- **Details page.** Header, four stat cards, six tabs (Port map, Port list, VLANs,
  Statistics, Settings, Activity). The port map is generated from the identifiers
  the device reported and grouped by module, so it is a logical grid, not a model
  drawing.
- **One selection model** (`theme/src/lib/port-selection.ts`) for the map and the
  list: click, Ctrl/Cmd-click, Shift-click over the visible order, right-click that
  preserves an existing selection or replaces it. Count plus a clear control are
  always visible.
- **Change flow.** Preview returns the exact command list, execute runs it,
  then the service **re-reads the device** and compares. A command the CLI accepted
  that did not change state is a failure. A bulk change reports each port.
- **Capability gating.** Capabilities are measured on read; an action the adapter
  cannot build is disabled with the reason rather than failing after confirmation.
- **Adapters.** `cisco_ios`, `cisco_iosxe`, `hp_comware`, `hp_procurve`,
  `aruba_os`, `mikrotik_routeros`, `generic` (read-only). Detection uses the
  banner; an explicit choice never silently falls back.
- **Credentials.** AES-256-GCM at rest (shared helper with camera credentials),
  never returned by an endpoint. SSH host keys are pinned on first use and a
  changed key is refused; the pin can only be cleared deliberately.
- **Terminal.** SSH sessions per registered switch by device id (the browser never
  receives a password) and local PTY sessions gated by
  `HYPERFAMILY_LOCAL_SHELL=1` **and** a non-empty
  `HYPERFAMILY_LOCAL_SHELL_ALLOW`. Tabs, split, resize, search, copy, themes,
  full screen. Server-side audit log at mode 0600; a session belongs to the account
  that opened it; sessions left `open` by a restart are closed at start-up with
  that reason, so the list never shows a process that does not exist.
- **Websocket.** The session cookie and a matching `Origin` are validated **during
  the upgrade**. `TerminalGateway` carries `@Injectable()` — without it Nest emitted
  no `design:paramtypes`, built the gateway with zero arguments, and every upgrade
  was denied with a generic 401.
- **Host binding.** `backend/src/common/host-policy.ts`: loopback by default; a LAN
  address requires that address plus `HYPERFAMILY_ALLOW_LAN=1` exactly (not
  `'true'`); wildcards are refused with or without the flag. No TLS is added, so the
  default remains loopback.

### Tests

`tests/switch-adapters.test.cjs` 24, `tests/switch-manager.test.cjs` 42,
`tests/switch-selection.test.cjs` 14, `tests/switch-vendor-map.test.cjs` 3,
`tests/host-policy.test.cjs` 6, plus `tests/switch-manager-http.integration.test.cjs`
(real HTTP through the app plus a raw websocket upgrade). Root `npm test` runs
`backend:build`, then unit, then integration.

### Not verified here — do not claim otherwise

- **No physical switch.** Every SSH path runs against
  `tests/support/mock-ssh-server.cjs`, a real SSH server returning recorded CLI
  output. Vendor syntax and parsers are verified against fixtures, not hardware.
  A first acceptance run on real Cisco IOS/IOS-XE, Comware, ProCurve, ArubaOS-Switch
  and RouterOS hardware is outstanding.
- **No Windows host and no ConPTY.** The local shell is exercised on Linux only;
  `node-pty` on Windows and the PowerShell/`cmd.exe` spawn paths are unverified in
  this environment.
- **No LAN acceptance.** A LAN bind and a second-machine browser were not tested;
  plain HTTP over LAN is a deliberate, documented, opt-in limitation.
- Enabling a firewall rule, TLS, and a durable rate limit remain P2 work.

### 1.1.1 follow-up: the reported SSH negotiation failure

An installed build answered every connection with "SSH negotiation failed; the
device does not accept this client configuration." The transport died before
authentication, so the password was never tried: ssh2 offers only modern suites by
default and the device offered only legacy ones. `backend/src/switch-manager/
ssh-algorithms.ts` now appends the legacy suites after the modern ones, filtered by
what the installed ssh2 can execute, and `ssh.client.ts` passes them on every
connection (probe, operations and terminal alike). `tests/ssh-algorithms.test.cjs`
runs a server offering **only** `diffie-hellman-group14-sha1` / `ssh-rsa` /
`aes128-cbc` and completes an exec through it; the same server fails with the
previous client settings.

If a device still refuses, the error now carries its own reason in parentheses
(e.g. "(no matching host key format)"), which names the suite the firmware
insists on. That is the value to report.

SNMP and FTP settings are stored per switch in `device_services` (migration 0012),
sealed with the camera credential helper, editable on the switch Settings page, and
used by port discovery. Secrets are never returned by the API.

### 1.1.2 follow-up: why SNMP read nothing while SSH worked

Discovery sent one GET per column per port: six columns x `ifNumber`, as six serial
chains. 144 round trips on a 24-port switch, 3 s timeout each, so a device that is
slow or filters SNMP between hosts failed part-way while a single GET answered.
`walkTable` in `snmp.client.ts` now walks each column with GETBULK (a `per-column`
walk, because agents disagree about multi-column bulk layout), falls back to
GETNEXT when GETBULK is refused, stops at the column's end, and records the
instance suffix so a string-indexed table is not misread as port numbers. The saved
SNMP port is honoured (it was ignored, always 161). `tests/snmp-walk.test.cjs`
pins the walker; it was also run against a real `net-snmp` agent with a 24-port
IF-MIB table, and a full discovery through the REST API returned 24 ports.

If a real switch still returns nothing, the honest next step is a capture of what
the device answers a GETBULK on `1.3.6.1.2.1.2.2.1.2`; some firmware only serves
tables under a private MIB or requires SNMPv3.

### 1.1.3 follow-up: "terminal works, reading does not" and a bare `generic`

Two separate causes, one report.

**The transport.** The terminal uses an interactive shell; the probe and every
write used the SSH exec channel. Firmware that implements only a shell refuses
exec, so reads failed on a device whose terminal was fine. `device-session.ts`
opens the connection once, tries exec, falls back to driving a shell (waiting for
the device's own prompt), and the measured mode is stored in
`device_credentials.exec_mode` (migration 0013) so it is not re-probed. Operations
use the same runner, so writes work too. Settings exposes the mode.

**The detection.** The banner was preferred and `show version` was only read when
the banner was empty. A device that greets with just `switch>` matched nothing and
became `generic`. `show version` is now always read, and the banner text is stored
in `device_capabilities.detection_banner` so the UI can show what detection saw
instead of only its verdict.

`generic` also reads the port table now (three common CLI shapes) while still
claiming no write capability.

Verified against a real SSH server that rejects exec: `cisco_ios` detected, 24
ports read, `shell` remembered, and a disable operation verified on the device.

### 1.1.4 follow-up: the switch has an `enable` password

Reported a third time: still fails. The switch has an admin account and `enable`
asks for a password. That was the missing piece: logging in over SSH only reaches
`Switch>`, and an IOS in that mode refuses **every** command, so reads returned
nothing and the app could only describe it as "no interfaces".

`enterEnableMode()` in `ssh.client.ts` drives `enable`, waits for `Password:`
(also `passwd:`/`secret:` and their full-width forms), sends the secret once and
confirms privilege **only** by the `#` prompt. A wrong secret surfaces as
`% Bad secrets`; with no secret stored `enable` is never sent, because the device
would sit at `Password:` forever. The secret is sealed in
`device_credentials.enable_ciphertext` (migration 0014) with the same AES-GCM
helper as the SSH password, is settable via
`PATCH …/switches/:id/credentials { enableSecret }`, and is exposed only as
`hasEnableSecret` (both on the connection payload and on each switch summary).

`device-session.ts` enters privileged mode once per connection, before
`terminal length 0` and before the first command; the same `privileged` state
covers reads, operations and the command box. The probe returns `privileged` and
`enableOutput`, and `theme/src/lib/switch-privilege.ts` turns that into one
sentence naming the actual cause, so "not privileged" can never be mistaken for
"the device has no ports".

A second, quieter bug was fixed on the way: an ssh2 shell channel emits its
banner immediately, and a handler attached later saw nothing — the enable step
silently no-op'd and the first command ran first. The channel now buffers (64 KB,
replayed on subscribe).

Verified against an SSH server that requires the enable step and refuses exec:
`privileged: true`, 24 ports read, and a description change applied, read back
and verified (`succeeded`, `verified: "prueba-enable"`).

### 1.1.5 follow-up: "every capability is green, the read still fails, and nothing says why"

Reported with screenshots: capabilities all green except `macTable`, the SSH
terminal working, and the read failing with no message anywhere and an empty
Activity tab. The settings showed Command transport = **SSH exec channel** — that
was the whole problem.

An exec channel cannot answer `Password:`, so a session that needs `enable` can
never become privileged over it. `onlyExec` in `device-session.ts` hardcoded
`privileged: true`, ignored the enable secret, and treated an empty answer as a
successful read. The read therefore returned nothing, stored nothing, and looked
like a switch with no ports while every chip stayed green from the earlier
detection. Two secondary causes made it invisible: the probe's explanation lived
in a mutable field on the singleton service (one shared box for every device and
concurrent request), and a connection failure was recorded only as an activity
row, which nothing on the details page reads.

Fixes: `onlyExec` settles privilege on a short-lived shell and reports what it
proved; a `DeviceRunner` now carries `verification` (`prompt` | `exec`), and an
empty answer over exec is returned as a named failure. `withSession` returns
`SessionDiagnostics` instead of writing shared fields. The outcome, message,
detail and device output are stored in `device_capabilities`
(`last_result/last_message/last_detail/last_output/last_probe_at`, migration
0015) by the probe *and* by `recordConnectionFailure`. The details payload gained
`lastRead` and `connection.execMode`; the page renders a banner naming the actual
cause, and Settings warns that exec cannot answer an enable prompt.

Ordering matters in `describeReadProblem`: **what the device answered is checked
before the privilege flag**, because a switch with no enable step reports
"unknown privilege" on exec while having read every port perfectly. A test caught
that exact regression.

Verified live: a device with exec remembered and enable required returns
"The connection stayed unprivileged… the switch never asked for a password — it
answered "switch>"", stored as `lastRead.result = incomplete` and still visible
after a reload; the same device reads 4 (mock) ports with the transport set to
shell, `lastRead.result = ok`.

### 1.1.6 follow-up: "0 interfaces, 10 VLANs, 63 seconds, and Activity shows nothing"

Reported on a WS-C3560-48PS. Three independent causes.

**The pager.** `terminal length 0` was sent by the service *after* the adapter had
run its first command, so `show interfaces status` was printed with the pager on:
one screen, `--More--`, then silence until the wait expired. `show vlan brief` fits
a screen, which is why the VLANs came back and the ports did not. The runner now
sends `terminal length 0` itself before its first command (`prepareCommands` is
passed by `withSession`), `runInShell` answers any pager token with a space and
reports `paged: true`, and a wait that ends without the prompt returns
`failed: 'timeout'` instead of an empty success.

**The table shape.** `ciscoInterfaces` assumed port-then-status. A 3560/3750 puts
`Name` between them, and a name longer than its pad glues the status to the next
column. Both dropped every row silently. The parser now locates the status word
anywhere in the row, ignores a `Name` heading cell, and re-splices a glued status.
Because a single layout is a single point of failure, `commands.interfacesFallback`
(`show ip interface brief`) and `parseInterfacesFallback` are tried when the
primary table yields no rows; the probe reports `portSourceCommand` and a
`portNote` describing what each command said.

**Activity.** A read wrote only an audit event, and the tab lists
`switch_operations`, so it looked like nothing had happened; a failed read wrote
nothing. The probe now inserts a `probe` row with its outcome, reason, the command
that produced the ports and the ports themselves; `recordConnectionFailure` uses
the same action so both appear together. The UI shows a failed row's message in
the message column (it was the last fallback, so failures looked blank) and prints
`(none read)` for a read that collected nothing.

`RunnerSession.exec` now returns `ExecResult` (with `failed`, `paged`,
`durationMs`) rather than `{ output, exitCode }`, so a caller cannot confuse a
truncated answer with an empty device.

Verified live: 48 interfaces in 1.4 s with the pager on and the 3560 layout,
`portSourceCommand: "show interfaces status"`; the read appears in Activity, and a
failed read appears with its reason.

### 1.1.7 follow-up: "the MAC table still does not work"

It never had. `macTable` was in the capability set so the UI could grey it out, no
adapter had a command for it, and `listInterfaces` was attaching rows from
`device_ports` (the operator's port notes) under a `manual` key that looked like
MAC data. No connection fix could satisfy it, which is why it survived four
releases of repairs to everything else.

Implemented in `adapters.ts`:
- `ciscoMacTable` for `show mac address-table`, anchored on the address rather than
  on a column position, handling multi-port rows, self/CPU rows with no port,
  port-channels and long names.
- `columnMacTable` for Comware (`display mac-address`) and ProVision
  (`show mac-address`), which reads the column order from the table's own heading —
  the two vendors disagree about whether VLAN or port comes first, and guessing
  files every address under the wrong port.
- `normalizeMac` reduces the dotted, dashed, colon and bare forms to one key.
- `MAC_PORT_PATTERN` matches interface names by shape; a bare number is accepted as
  a port only when the heading says the port column is numeric (ProVision prints
  `Port 5`).

Storage is `switch_mac_entries` (migration 0016), deleted and rewritten per device
on each read: a forwarding table is a snapshot, and a merged one would keep
addresses that aged out and claim both ports for an address that moved. The API is
`GET .../mac-table` (filter by interface, VLAN, type-agnostic MAC fragment, limit)
and `GET .../mac-summary` (counts per port for the map). A fragment search matches
anywhere in the address, not only at the start.

UI: a **MAC table** tab, per-port counts on the port map, and a device count in the
port details panel.

Verified live: 48 interfaces and 5 MAC rows in one session, repeated address on two
ports preserved as two rows, self entry kept, fragment lookup `4c5f` resolving to
`Gi1/0/3`, and a second read replacing the snapshot.

### Known gaps

- `terminal_sessions` list payload shape and activity/statistics field casing were
  checked only through the UI/HTTP responses, not pinned by a contract test.
- Running-config backup is implemented (`config-recorder.ts`) but no page surfaces
  it yet.
- MAC table is implemented for the Cisco, Comware and ProVision adapters;
  RouterOS and the `generic` adapter still advertise none.

---

## 6r. Round of 13 reported UI/behaviour fixes (1.1.8)

Operator report after 1.1.7, verbatim in substance: the port map does not look like
the switch; ports must be odd-on-top/even-on-bottom, two rows, RJ45 shaped, VLAN
coloured, one click; changes must always `en` with the stored enable password; the
port list must sort by group then number; the MAC table must sort 1, 2, 3, 10…
not 1, 10–19, 2; VLANs must be creatable/editable/deletable; Statistics shows
nothing; remove "run a command" from Settings; snippets must be global for the
Terminal; the terminal must not open on the switch page.

**The port drawing** (`theme/src/views/switch-details/switch-port-icon.tsx`)
- The operator pasted the vector itself (body, metal face, jack opening, detail line,
  eight contact pins). The paths are used verbatim; **only fills are data**:
  - the **socket face** is metal (`#94A3B8`); the VLAN colour is **not** on the socket
    — see the second review below, where the operator moved it onto the number;
  - a **selected** port fills body and face with selection blue (`#2563EB`);
  - the **jack opening** is the link state: `#16A34A` online (the vector's green),
    `#94A3B8` offline, `#D97706` disabled, `#64748B` unknown;
  - **no text inside the SVG** — the operator wants the drawing untouched.
- `flipped` rotates the drawing 180°. The operator reported that **both** vectors need
  the flip relative to what was shown, so the correction is applied to the whole pair:
  the **top row is rotated** (`flipped`) and the **bottom row keeps the drawing's own
  orientation** — 180° + 180° = 0°. Swapping this is a two-word change in one call site
  (`row(rows.top, true, …)` / `row(rows.bottom, false, …)`); it is driven by the
  operator's eyes, not by anything guessable from the SVG.
- Contact pins at full strength only when the link is up.
- Figma (`figma.com/design/M0qpq…`) cannot be opened without a session; the pasted SVG
  is the reference.

**Port map** (`theme/src/views/switch-details/port-map.tsx`)
- `splitRows()` puts odd numbers on the top row and even on the bottom, derived from
  the port number in the identifier — no model is hard-coded.
- Exactly **two rows per group**, one grid, `repeat(columns, minmax(0,1fr))`, with a
  **column gap of 6px** for the spacing between sockets (the gap is not repeated per
  cell, so neighbours do not get double spacing).
- `columnCountOf()` measures the widest row **across all groups**, so every group draws
  its sockets at the same size — opening a different group never resizes the ports.
- **One group open at a time** (`openKey`), the first group open by default.
- The **number is outside the socket**: above the top row, below the bottom row, and
  it carries the port's **VLAN colour** (muted or success when the port has no VLAN).
- The **selected** socket is filled blue (`SwitchPortIcon selected`), and the cell gets
  `bg-primary/5`; the old ring around the tile is gone — the socket itself says it.
- **The socket is themed, not painted with a hex.** `--socket`, `--socket-face`,
  `--socket-edge` and the selection triple `--socket-selected*` live in `index.css` for
  both themes; the SVG fills them with `var(...)`. The VLAN palette is `--vlan-1…8`,
  again per theme, and it colours the **number**, not the socket.
- **The VLAN key is clickable** (`emphasis` state inside `PortMap`): pressing a VLAN dims
  the ports outside it (`opacity-30`) instead of selecting them, and pressing it again
  clears the highlight. It is deliberately local to the map; nothing outside reads it.
- The `viewBox` is cropped to the drawing (`17 30 126 100`, not `0 0 160 160`), which
  makes every socket bigger **without** widening the grid: the margin the vector
  arrived with was being paid for out of the column width. The crop is symmetric about
  (80, 80), so the 180° rotation centre did not move.
- A **VLAN key** above the map lists every VLAN as colour + number + port count.
- **Speed is only in the details**, not on the map.
- **View details is a pop-up** (`PortDetailsDialog`, same body as the old side panel).
  It is opened by the context menu's "View details" and by a double-click on a socket.
  The side panel is gone so the map gets the full card width.
- The context menu records **which port it was raised on** (`menuSelection`): "View
  details" used to show the first port of a Ctrl-built selection instead of the one
  right-clicked. It also opens at the real pointer position (it was `{x:0,y:0}`).

**Transports** (`transport.ts`, `telnet.client.ts`, migration `0017_switch_telnet.sql`)
- `device_credentials.protocol` is `ssh` or `telnet`. The 0011 check constraint only
  allowed `ssh`; SQLite cannot alter a check in place, so 0017 rebuilds the table and
  copies the rows. **Do not add `PRAGMA foreign_keys = OFF`** to that migration: the
  runner executes each file inside a transaction, where the pragma is a no-op and the
  DROP then fails with a foreign-key error. Renaming the new table into place is what
  keeps the references intact.
- `openTransport()` returns the same `{ exec, shell, close }` shape for both protocols,
  so the probe, both change paths (`openStoredSession`) and the terminal never branch on
  protocol. Telnet sessions expose `privilegedOnConnect` and a masked `transcript()`.
- `telnet.client.ts` implements IAC negotiation (WILL/DO answered, unsupported options
  refused) and drives **login + `enable` in one state machine** — `Username:`,
  `Password:`, `Switch>` → `enable`, `Password:` → the enable secret, `Switch#`. That is
  deliberate: telnet has one stream and one reader, so doing the enable step there makes
  the privileged prompt a fact instead of a race between two writers. The session reports
  `privilege: { connected, enableAttempted, output }` and the runner (`device-session.ts`)
  **skips `enterEnableMode` when telnet already did it**, so a refused secret is never
  retried (account lockout). A wrong secret opens the session unprivileged; a wrong login
  password fails the connection with the device's words.
- Command framing (`execOnStream`) finds the echo *anywhere* in the buffer, not only as a
  suffix — a device that echoes the command and prints the first answer line in one chunk
  used to make the wait time out. There is a 2.5 s fallback for echo-off devices, a
  `settling` guard for a prompt left over from the previous command, and the same
  anywhere-in-buffer echo rule was applied to `runInShell` in `ssh.client.ts` (shell mode
  had the identical defect).
- Tests: `tests/telnet-transport.test.cjs` against `tests/support/mock-telnet-server.cjs`
  (5 tests: login + command, rejected password, enable step order, wrong secret, echo-off
  device). The fixture answers an empty line with its prompt only when logged in and idle,
  which is what a real device does.
- SSH keeps host-key pinning; telnet has none, and the settings say so.

**Port details and per-port addresses** (`switch-details/port-details.tsx`)
- `PortDetailsDialog` is `max-w-3xl` with a two-column body (`md:grid-cols-2`): facts on
  the left, counters + *Devices on this port* + actions on the right.
- *Devices on this port* calls `macTable(deviceId, { interfaceName, limit: 5000 })` on
  demand and lists MACs. There is no IP on a switch's forwarding table, so the pop-up
  says so and points at the manual note / an ARP lease instead of inventing one.

**Selection bar** (`theme/src/views/switch-details-view.tsx`)
- The bar is **inside** `<Tabs>`, rendered as a flex row with `<TabsList>`: it spans the
  width of the tab strip and the content below it, not the whole page.
- Its height is **reserved** (`h-9`, the tab strip's own height, transparent text "no
  ports selected") so selecting the first port does not push the tabs and the map down.
  It used to be a `sticky top-0` block above `<Tabs>`, which moved everything when it
  appeared.
- Its width is capped at the **measured natural width of the tab strip**
  (`ResizeObserver` on the strip wrapper, `barMaxWidth`): the bar scrolls inside itself
  (`overflow-x-auto`) instead of growing, because a growing bar steals width from
  `TabsList` and wraps the tabs onto a second line — the page grew exactly when a port
  was selected.

**Settings tab order** (`SettingsTab` in `switch-details-view.tsx`)
- Card order is *Device and connection* → *SNMP and FTP* → *Capabilities* in the same
  `lg:grid-cols-2` grid: Capabilities is the third card, i.e. **under** SNMP and FTP, and
  its left edge lines up with *Device and connection* (it used to span the full width).

**Privileged mode** (`switch-manager.service.ts`)
- `executePreview` and the new `applyVlanChange` both open the runner with
  `{ enableSecret, prepareCommands: ['terminal length 0'] }` and abort with a
  400 quoting the switch's own answer when `!runner.privileged`. Nothing is sent.
- The preview adds a warning (not a block) when no enable secret is stored.
- Incident worth remembering: the abort was first written **without**
  `runner.close()`, so a failed enable left the SSH client open and tests hung
  instead of failing. Both abort paths close the session.

**VLAN CRUD**
- `VlanChange` + `buildVlanCommands?` on the adapter type; Cisco (`configure
  terminal`, `vlan N`, `name X`, `exit`, `end` / `no vlan N`) and Comware
  (`system-view`, `vlan N`, `name X`, `quit`, `quit` / `undo vlan N`).
- `applyVlanChange()` validates the name against `^[A-Za-z0-9][A-Za-z0-9 ._-]*$`
  before it can reach a command, refuses a duplicate create, a missing
  rename/delete, and a delete while ports still belong to the VLAN (naming them),
  then reads `show vlan brief` back and reports what the device says.
- Routes: `POST /switches/:id/vlans`, `PATCH /switches/:id/vlans/:vlanId`,
  `DELETE /switches/:id/vlans/:vlanId`. Client: `api.switchManager.createVlan /
  renameVlan / deleteVlan`, UI in `switch-details/vlan-dialog.tsx`.

**Ordering**
- `compareInterfaceNames()` (exported from the service) compares digit runs as
  numbers and empty interface names last; used for the MAC table and for a VLAN's
  member port list. The port list sorts group-then-number in the view.

**Statistics** — the tab now explains itself and has a **Collect counters now**
button; the probe only writes snapshots when `refreshStats` is true, which is why
the tab was permanently empty.

**Settings / Terminal** — the "Run a command" card and the per-vendor snippets card
are removed from Settings. Snippets live on the Terminal page (global list, copy to
clipboard, delete). `openSwitchSession(deviceId, { silent: true })` opens the pane
without revealing the panel; the switch page uses it and navigates to `Terminal`.

**Tests** — `tests/switch-vlan-change.test.cjs` (7 tests: create/rename/delete
against a mutable mock VLAN table, refusals, "nothing is sent without privileged
mode", both ordering rules). `tests/support/mock-enable-switch.cjs` gained a
mutable VLAN table, `exit`, `vlan N`, `no vlan N`, `name X` and a `show vlan brief`
rendered from state. `tests/support/mock-ssh-server.cjs` gained `shellPrompt`, so a
fixture can be a device whose account lands in privileged mode; every operation
fixture in `switch-manager.test.cjs` and the HTTP integration fixture now sets
`shellPrompt: '<host># '`, because a change against a `switch>`-only shell is
correctly refused and would no longer exercise the operation.

**Dev-server cookie fix** (`theme/src/lib/api.ts`) — every request now uses
`credentials: 'include'`. The theme dev server proxies `/api` to another port, so the
API origin differs from the page origin and `same-origin` sent no cookie: the preview
always showed the sign-in card even with a valid session. Production serves the app
from the backend's own origin, so nothing changes there.

**Deep links** (`theme/src/state/console-provider.tsx`) — `?device=<id>` opens that
switch's detail page and `?page=SwitchManager|Terminal` opens those pages, so a screen
can be linked to directly (and reviewed without clicking through the console).

Baseline: `npm test` **301 tests, 300 pass, 0 fail, 1 skipped**; HTTP 3/3; both
type checks clean; `theme:build` succeeds.

## 6s. Round of six reported fixes (1.1.8, fifth review)

**Telnet login** (`switch-manager/telnet.client.ts`) — every step of the login state
machine now reads only what arrived *since* the previous answer (a `consumed` cursor),
because a device that prints `% Login invalid` once keeps it in the buffer and the old
"look at the tail of the whole stream" test re-read it as a fresh rejection. The user
prompt also matches `User Name:`, `Username:`, `Login:` and `User:`. `terminal.service.ts`
passes `TelnetError`/`SshError` messages through verbatim instead of flattening them to
"TELNET connection failed.". The mock telnet server gained `options.userPrompt`, and
`tests/telnet-transport.test.cjs` is 7 tests.

**IP per port** (`snmp/switch-ip-bindings.{service,controller}.ts`, migration 0018) — a
switch only knows `port → MAC`, so an address is resolved from a second source, chosen
per switch and stored on `device_services`: `arp` sweeps a subnet from the console
(bounded to 4094 hosts, 64 concurrent pings, fire-and-forget) then reads the machine's
ARP cache; `snmp` walks `ipNetToMediaPhysAddress` (1.3.6.1.2.1.4.22.1.2), whose instance
is `<ifIndex>.<a>.<b>.<c>.<d>`. Both produce `MAC → IP`, which is tied to a port through
`switch_mac_entries`. Results land in `switch_ip_bindings` (kept when they age, so "last
seen" is honest), are joined into `SwitchPortsService.list` (a typed address wins over a
resolved one) and shown in the port details pop-up. Settings UI lives on the old
Switch Ports page ("IP address per port"), with the local subnets offered as one-click
fill-ins. `tests/switch-ip-bindings.test.cjs` (12 tests) covers subnet arithmetic, ARP
parsing for `ip neigh` and Windows `arp -a`, storage and port tie-in.

**Updates** (`updates/download.ts`, rewritten) — a large package is fetched as byte
ranges over up to 16 connections (default 4, threshold 1.5 MB, ≥1 MB per worker), each
writing at an absolute offset of one pre-allocated `.part` file; a `.ranges` sidecar
records each worker's progress so a cancelled run resumes only the missing slices. A
one-byte range probe decides whether the server honours ranges at all — a proxy that
answers 200 to everything falls back to a single stream instead of corrupting the file.
Stall detection now cancels the body reader (aborting `fetch` alone did not stop a body
already handed over — that was the "hangs for ever" trap), and a stream that ends early
is retried with a Range instead of being accepted and rejected at the size check.
Progress is coalesced to ~5 samples/s and monotonic; the page eases the bar towards the
reported value, so it cannot sit at 0 and jump to 100. `purgeOldPackages()` removes
every `package-*.zip(.part|.ranges)` except the one being installed, called at the start
of `startDownload`. `scripts/apply-update.ps1` streams the archive out of one open
`ZipArchive` (replacing `Expand-Archive`, which re-scans per entry) and uses one .NET
recursive copy for a delta base. `tests/update-download-parallel.test.cjs` (8 tests).

**Socket tokens** (`theme/src/index.css`) — `--socket` is `var(--card)` in both themes
(the section's own surface) and `--socket-edge` is the opposite theme's `--background`
(`#f4f7fb` on dark, `#0b1120` on light).

**Selection bar** (`switch-details-view.tsx`) — `justify-between` with the buttons in a
`ml-auto` group: the text starts at the left edge, the buttons sit at the right.

Baseline after this round: `npm test` **325 tests, 324 pass, 0 fail, 1 skipped**; HTTP
3/3; both type checks clean; `theme:build` succeeds.

## 6t. Round of two reports (1.1.8, sixth review)

**Telnet still refusing correct credentials** (`switch-manager/telnet.client.ts`) — three
causes, each with its own trap:

1. A device that only accepts a bare CR drops every CR LF line and reprints its prompt.
   The handshake now treats "asked the same question again" as a dropped line, switches
   ending once, resends, and remembers the ending in `lineEndingByHost` so later commands
   use it. `exec` writes through `writeLine`, so the adaptation is not login-only.
2. A device that stays *silent* produces no event at all (the prompt may have been
   swallowed by the consumed cursor), so an **answer watch** fires 2.5 s after each write,
   retries with the other ending, re-arms, and after that reports a silent device as a
   timeout — never as a bad password.
3. `PROMPT_LINE` is matched as a line and only the last one counts (`#` vs `>`), the login
   prompts are matched anywhere in the new text, and `REJECTION` is classified before the
   prompt so `% Login invalid` cannot be read as a prompt. State is `step`-based
   (`user | password | prompt | enable-secret | enable-prompt | done`), so a repeated
   prompt is answered instead of being mistaken for success.

Tests: `tests/telnet-transport.test.cjs` is **9**; #8 is a hand-written silent bare-CR
server, because that failure mode is silence.

**IP per port is part of "Read device"** — `SwitchManagerService.probe` calls
`SwitchIpBindingsService.resolveQuietly(deviceId)` after the port/MAC rows are stored (they
are what tie an address to a port), returns `addresses: {method, observed, matched, message}`
in the probe result, and never fails the read. `listInterfaces` joins `switch_ip_bindings`
per interface, the port map prints the first address under the port number, and the port
details list all of them. The separate card on the old ports page is removed; the method and
subnet moved into the switch's **SNMP and FTP** card. `SwitchManagerService` now takes
`SwitchIpBindingsService` in its constructor, so both unit-test fixtures construct it with
`new SwitchIpBindingsService(db)`.

Baseline: `npm test` **327 tests, 326 pass, 0 fail, 1 skipped**; HTTP 3/3; type checks and
`theme:build` clean.

## 6u. Round of four reports (1.1.8, seventh review)

**1. Telnet still says `% Authentication failed`.** Two changes, both about the account
rather than the wire:

- `telnet.client.ts` gained `options.alternatePassword` (wired from
  `target.enableSecret` in `transport.ts`). On a rejection during login, when the
  alternate exists and differs from the password in use, the client answers the *visible*
  prompt with it (`passwordUsed`, `triedAlternatePassword`, `passwordAnswers`), re-arms
  the answer watch, and only then gives up — with a message that says two passwords were
  tried and names `transport input telnet` / `all`. Both secrets are redacted.
- `switch-manager.service.ts` `withSession` catches a telnet `auth` error and opens the
  session over **SSH once** with the same credentials, logging *"Telnet refused the login;
  the session was opened over SSH instead."* The host-key pin branch is now guarded by
  `!credentials.hostKey && session.hostKey`.
- Trap: the retry breaks if the alternate is *also* `enableSecret` — after the swap, the
  `enable` step reuses the wrong `options.enableSecret`. The swap test therefore has **no**
  `enableSecret` (test #10), and #11 covers both being refused.
  `tests/telnet-transport.test.cjs` is **11**.

**2/3. The IP behind a port, and the cameras.** The read no longer guesses at SNMP: it runs
`show ip arp` in the *same session* as the forwarding table (`commands.arpTable` +
`parseArpTable`/`genericArpTable` in `adapters.ts`), so `IP → MAC` and `MAC → port` are one
snapshot. `SwitchIpBindingsService.ingest(deviceId, {arp, macs, cameras, method})` joins
them and ties each address to a port three ways: the camera's own MAC, the MAC the ARP
table holds for a camera address the NVR reported, and — with no MAC at all — the name on
the patch panel (`device_ports.name` ↔ `switch_interfaces.port_index`). A read that
produced pairs skips the SNMP sweep; only an empty result falls back to
`resolveQuietly`. Migration `0019_switch_ip_bindings_source.sql` adds `source`
(`arp|snmp|sweep|camera|name`) and `label`, so a camera address is never presented as the
switch's own evidence; `listInterfaces` and `list()` return both.

**View details → Port IP** was empty because it read only `entry.manual.ip_address`. It now
uses one pure function, `theme/src/lib/port-address.ts` `primaryAddressOf`/`addressLine`:
typed address → address from the last read → stored binding → a dash. The map, the pop-up
and the tests call the same function.

**4. The port map is a card per port** (`theme/src/views/switch-details/port-map.tsx`):
status bar and dot, the number at 13px, a VLAN chip in the VLAN's colour with the same
colour as the card's top edge, the IP on its own monospaced line (or the words *no
address*), and the state in words. A summary row counts ports, online, VLANs and ports
with an address. **The socket vector is deleted** (`switch-port-icon.tsx` removed; the
palette constants moved to `port-palette.ts`) — the operator permitted it. The physical
order (odd above, even below, one group open) is unchanged.

Tests: new `tests/switch-port-map.test.cjs` (**10**) bundles the real `port-map.tsx` with
esbuild and renders it with `react-dom/server`, asserting on the markup — a lost field is
exactly what it catches. It is part of `npm run test:unit`.

Two traps this test cost a CI run to learn:

- The bundle is written into `node_modules/.hf-port-map-*` and **root React is used by
  both** the bundle and the renderer. Rendering with the theme's React while the bundle
  resolved the root's gives `Cannot read properties of null (reading 'useState')`.
- `clsx`, `tailwind-merge` and `@tabler/icons-react` are **theme-only installs**; CI runs
  `npm ci` at the root and never installs the theme, so the test replaces them with
  `tests/support/stub-{clsx,tailwind-merge,tabler-icons}.cjs` through an esbuild
  `onResolve` plugin. Stubbing them is also why the test uses `esbuild.build` (async)
  rather than `buildSync`, which refuses plugins.

Baseline: `npm test` **332 tests, 331 pass, 0 fail, 1 skipped**; HTTP 3/3; type checks and
`theme:build` clean.

## 6v. Round of two reports (1.1.8, eighth review)

**Telnet: `% Authentication failed` with a correct password — the line-password vty.**

The device asks only `Password:` — the shape `line vty 0 4` + `password …` + `login`
produces, with no `login local` — and `telnet.client.ts` was waiting for a username prompt,
so it answered the *password* prompt with the *username*. The device refused it and said
`% Authentication failed`, which reads as a wrong password. Fixed with `askedUser`: a
`Password:` prompt seen while `step === 'user'` **and no username was ever asked for** is a
line password, and the password is sent. Nothing is guessed — when the device did ask for a
username, the username is still what is sent. The refusal message now also states which
login style it saw.

Fixture: `tests/support/mock-telnet-server.cjs` takes `linePasswordOnly: true` (no username
prompt, `% Authentication failed` on a wrong line password). `tests/telnet-transport.test.cjs`
is **13**: #12 logs in through a line-password vty and asserts the device received only
`['line-pass', 'show version']` — proof the username was never sent as a password; #13
reports a wrong line password as `kind: 'auth'` rather than a timeout.

**Port map: designed as a data view** (`theme/src/views/switch-details/port-map.tsx`).

The constraint that shapes it: 48 ports in 2 × 24 within ~1100px is **23px per port**, and an
IPv4 address needs ~85px. So two densities, remembered in `localStorage`
(`hf.portMap.density`):

- `detail` (default) — `repeat(auto-fill, minmax(96px, 1fr))`, physical order (odd row, then
  even row), every field legible;
- `face` — `repeat(columns, minmax(0, 1fr))`, the exact 2 × 24 face, number/VLAN/state only.

One `PortCard` component draws both (`variant: 'detail' | 'face'`), so selection, the context
menu and the tooltip cannot drift. Card anatomy: VLAN band on the top edge + tinted `V##`
chip, status rail on the left + dot + the word, port number at 16px monospaced, address on its
own line (`no address` when absent). Above the grid: four counts, a proportional status bar
with an `aria-label` sentence, a search (`matchesQuery`, exported and tested over number,
description, `vlan N`, VLAN id and address), and the VLAN key.

`design/port-map-design.html` is a shareable drawing of the new map — it renders the **real**
component twice with a 48-port fixture and inlines the theme's compiled CSS. Regenerate with
`node scripts/design-port-map-preview.cjs` after `npm run theme:build`.

Baseline: `npm test` **348 tests, 347 pass, 0 fail, 1 skipped**; HTTP 3/3; `tsc` and
`theme:build` clean.

## 6w. Round of one report (1.1.8, ninth review)

**The port map, redesigned from scratch** (`theme/src/views/switch-details/port-map.tsx`).
The operator set aside every earlier rule for this screen, so the constraints below are the
new ones — they are *design* decisions, not preferences to preserve.

Two layers, one selection:

- **`Faceplate`** — 24 columns of **pairs** (odd above even, as the silkscreen reads). Each
  `FaceplatePort` is a jack housing with a link LED (glow on `--success`/`--warning`), the
  port number at hardware size, and a hairline of the VLAN colour. Hovering an inspection row
  rings its jack (`focusedPort`), so the two layers act as one control.
- **`InspectionRow` / `InspectionHeader`** — a table. Both use the *same*
  `gridTemplateColumns: '32px 84px 44px minmax(120px, 1fr) minmax(0, 1.2fr) 58px'`, so number,
  state, VLAN, address, description and speed can be compared down the page. This is where
  the address lives; the faceplate is not asked to show one (a 23px cell cannot).
- **`Overview`** — four counts plus a proportional bar whose segments are **buttons** that
  isolate a state across both layers (`stateEmphasis`). Each segment has an `aria-label`
  sentence.
- Filtering (`query`, `stateEmphasis`, `vlanEmphasis`) narrows the **table only**; the
  faceplate always draws the whole group.

Design decisions that are easy to undo by accident, and should not be:
1. the faceplate is a *map*, the table is the *data* — do not merge them back into one widget;
2. do not add an address to a jack: there is no room, and a truncated address is worse than a
   tooltip;
3. the odd/even pairing is per **column** (1 above 2), not two separate rows (all odds, then
   all evens) — the silkscreen pairs 1 with 2;
4. state is never colour alone (rail + dot + word everywhere).

`design/port-map-design.html` is regenerated by `scripts/design-port-map-preview.cjs`
(it renders the real component with a 48-port fixture and inlines the theme's compiled CSS).

**Also fixed: a flaky SNMP walk test.** `tests/snmp-walk.test.cjs` detected GETBULK with
`request.includes(0xa5)` — a byte scan over a buffer that contains a **random request id**, so
~0.6% of runs misclassified a GETNEXT as a GETBULK and the walk ended early. Measured 243
misreads in 40 000 requests. Both occurrences now use `snmp.parseRequestMeta(request).pduTag`.

Baseline: `npm test` **349 tests, 348 pass, 0 fail, 1 skipped**; HTTP 3/3; `tsc`,
`theme:build` clean.

## 6al. Cisco `#` at privilege 8 now escalates to 15 before port changes (1.1.8, twenty-eighth review)

The user supplied decisive live evidence from `FMR-SWA-05-074`: the automatic Telnet login showed `FMR-SWA-05-074#`, but `show privilege` returned **8**. Manually running `en` and the enable password changed the result to **15**, after which configuration worked. The earlier scrollback/prompt fix did not address this: IOS can display `#` at a privilege level below 15, and the old helper treated `#` alone as proof of sufficient access. The Telnet prologue also printed `en` / `[enable password sent]` even when the handshake had skipped them because the prompt was already `#`.

**Fix:** `ensureCiscoPrivilege15()` issues `show privilege`, and if the level is below 15 it forces `enable` even from a `#` prompt, sends the stored enable secret, then reads `show privilege` again and requires level 15 before configuration. Borrowed Cisco operations use this check before any change commands. For saved Cisco Telnet sessions, the terminal checks privilege after login settles; it also redraws the prompt after the login transcript so the first keypress need not be Enter. The Telnet handshake implementation (`telnet.client.ts`) remains untouched. Telnet prologue claims `en` was sent only when the handshake actually attempted it.

**Follow-up from the user's test:** the switch showed `Password:` then `% Access denied`; the secret appeared only after the failed operation. Cause: Telnet `onData` replays recent screen text at subscription. `enterEnableMode()` could see the current `#` in that replay, send `enable`, and then unconditionally send its initial blank-Enter nudge. IOS treated that second write as the empty enable password before the stored secret arrived, exhausting/refusing the attempt. The nudge is now conditional: if subscription replay already contained a prompt, no blank line is sent. The regression asserts exactly one enable-secret attempt while elevating level 8 to 15.

**Regression proof:** mock Telnet now supports an initial privilege level and `show privilege`. The integration fixture starts at level 8 with prompt `#`, verifies the initial terminal reports level 8 and displays the prompt without manual Enter, then stores the secret and executes a port change. The device must receive `show privilege`, `enable`, the enable secret, a second privilege check reporting 15, and only then the configuration/verification chain. A focused `device-session` test also asserts the level-8-to-15 sequence.

Validation: backend build clean; Switch Manager HTTP integration **1/1**; `device-session` **17/17**; Telnet autologin **12/12**; Telnet transport **23/23**. No hardware was available; the user should retest release after this correction is merged and published.

## 6ak. The telnet screen types, the switch's own refusal is named, and both port menus land in the side terminal (1.1.8, twenty-seventh review)

Reported as one round (verbatim intent): the telnet connection is fixed — **do not touch it in
any way**; SSH terminal typing works fully, but on **telnet only one character can be typed and
then the screen freezes** (pressing Enter instead of the first character makes it work); port
enable/disable fails on both paths — right-click: `[previewing enable on Fa0/37]`, three
`terminal length 0`, `Command authorization failed.`, then `show running-config`,
`configure terminal`, `interface Fa0/37`, `no shutdown`, `end` each answered
`% Invalid input detected at '^' marker.`, closing "The device did not accept the change";
selection bar: also `% Invalid input detected…`; for port operations **both cases must run in
the side Terminal**; the side-terminal open/close effect is **not beautiful at all** — improve
it.

**Issue 2 — one character, then freeze (fixed in `deliver`; `telnet.client.ts` untouched).**
The handshake settles and the screen rests at `#`; the first keystroke is written, the device's
own **per-character echo** (`Switch#a`) then breaks the screen's prompt match, and every later
keystroke fell into the login's note-input path — which **dropped settled input** (`noteInput`
returned early once the login settled). One character typed, then silence; SSH never shared the
path. Fix: in `deliver`, a settled login whose screen is not asking for an account writes
straight to the switch (mid-handshake still hands bytes to the pump, the re-ask after a settle
still goes to the pump, `failed`/`manual` unchanged); `noteInput` no longer drops anything — it
buffers for `pump` only. The mock gained **`charEcho`** (per-keystroke echo + CRLF on Enter — a
real vty's line editing; default echo unchanged so existing transcripts stand), and the new
integration test types `show` as five separate `terms.input` calls against a settled telnet
session: on the old code the device saw nothing after the login (verified by temporarily
restoring the drop — the test failed with `["admin","switch-pass","enable","enable-secret"]`),
with the fix it sees `show`.

**Issue 3 — the refusal is the switch's AAA, and the app now says so.** Byte-level capture of a
borrowed change (`state.wire`) proved the wire pure ASCII — `terminal length 0`, `show
running-config`, `configure terminal`, `interface …`, `no shutdown`, `end`, then the verify
command — so hunting invisible bytes was stopped. `% Invalid input detected at '^' marker.` on
valid commands **plus** `Command authorization failed.` is the documented IOS answer when the
account's **AAA/TACACS command set** does not include the command (or the session's privilege
is below it); `show interfaces status` staying permitted is the asymmetry that proves it.
`authorizationRefusal()` in `switch-manager.service.ts` now composes the execute-failure
message: the device's own line, the AAA explanation, and the fix (extend this account's command
set — `configure terminal`, `interface …`, `no shutdown`, `show running-config` — or use an
account that may configure the switch). `Command authorization failed.` was added to
`genericErrorPatterns` in `adapters.ts`, and the borrowed runner's prepare line is announced
once (the outer note next to `runner.exec`'s own note printed `terminal length 0` three times).

**Issue 4 — both menus land in the side terminal.** The divergence: the selection bar called
`setDialogAction` directly (dialog route) while the right-click menu called `handleAction`
(sidebar route). The selection bar's Enable/Disable/VLAN now call `handleAction` too;
`commandFor` became `{ ports: string[]; action }` — `handleAction` passes `[menuSelection]`
for a right-click and every selected entry for the bar — and the sidebar's form carries
`ports[]`: a single port keeps the picker, a multi-entry selection shows "N ports selected" and
`runChange` previews `interfaces: change.ports.filter(Boolean)` on the one `terminalSessionId`.
The dialog stays for the non-port actions (`speed`/`duplex`/`poe`/…).

**Issue 5 — the panel settles.** `<aside>` keeps one transform + visibility flip: easing
`cubic-bezier(0.16,1,0.3,1)` over `380ms` (expo-out — the panel arrives instead of slamming),
and the normal-flow contents are wrapped in a fade layer (`opacity` 0→1 with a short delay on
open, out first on close) — depth without a second transform. The tab's `transition-colors`
became `transition-[colors,box-shadow]`. `motion-reduce:transition-none` kept on both layers.

**Untouched, by instruction:** `telnet.client.ts` (connection/login) — zero changes; the five
round-34 handshake fixes stand as-is, `tests/telnet-autologin.test.cjs` 12/12 and
`telnet-transport` 23/23 green.

Baseline: `npm run test:unit` **361 tests, 360 pass, 0 fail, 1 skipped**; Switch Manager HTTP
integration green (both new telnet regression tests included); `tsc` backend + theme,
`theme:build` clean.

## 6aj. The switch speaks first: automatic telnet login that answers the greeting, the re-ask, and the refusal it provoked itself (1.1.8, twenty-sixth review)

Reported as one round (verbatim intent): the internal Switch Terminal **cannot log in
automatically** — the telnet connection to the Cisco switch opens, but the operator must enter the
username and password **by hand** before the terminal is usable; the same credentials typed by hand
work. Required process: inspect the current telnet implementation, identify why manual works and
automatic fails, trace how credentials are retrieved and passed, and **classify the fault**
(negotiation / prompt detection / credential handling / session state); then map ten acceptance
tests onto the suite (username+password, password-only, no-auth, automatic enable, wrong username,
wrong password, wrong enable secret, connection timeout, negotiation, login + sequential
commands) and support every Cisco login shape (A username→password, B password-only, C `login:`
wording, D direct prompt with no authentication, E `enable` after `>`).

**Classification: prompt detection.** The credential path was traced end to end and is correct
(dialog → `api.terminal.create` → `POST /terminal/sessions` → `create` → `openSsh` → `deviceInfo`
→ `openTelnetForTerminal` → `openTelnetSession`; no fetch timeout in the theme's `request()`, no
field dropped by the controller), negotiation was proven clean by test, and session state was
proven correct by the integration test — so the fault was inside the handshake's *prompt
answering*, on two device shapes the suite had never spoken to:

- **The client spoke first.** `openTelnetSession` opened every connection by writing
  `lineEnding` immediately (the line-protocol nudge). On a device that **counts an empty line at
  a login prompt as a failed attempt**, that byte is answered `% Login invalid` — before any
  configured credential exists to refuse — and the whole automatic login failed on the client's
  own opening line, while a hand-typed session (which never sends such a line) walked in. Fix:
  the nudge is a `setTimeout(1_000)` guarded by `if (settled || raw) return` (cleared in
  `settle()`/`fail()`): silence is the signal, the device's own greeting cancels it, a
  line-protocol server still gets its line.
- **The re-ask was the answer the timer waited for.** The ending flip (`lineEndingByHost`,
  `\r\n` ⇄ `\r`) only fired from `armAnswerWatch` after **2.5 s of device silence** — but a device
  that drops a wrongly-ended line **keeps talking**: it re-asks `Username:`. The re-ask re-armed
  the watch (`armAnswerWatch()` on every answer), so `triedAlternateEnding` never flipped; the
  account was sent five times with the same wrong ending and `userAnswers >= 5` failed with
  "sent five times … press Log in by hand" — correct credentials, wrong sync. Fix: the prompt
  itself flips the ending once, data-driven — in `atUser` (re-ask = `userAnswers > 1`), the login
  `Password:` branch (`passwordAnswers > 1`), and the enable secret branch
  (`step === 'enable-prompt'` re-entry) — before the resend; the silence watch stays as the
  fallback for a device that says nothing (silent-CR test unchanged).
- **Rejection matched text that was not about a credential.** `REJECTION.test(tail)` ran before
  the prompt branches and matched **anywhere** in the accumulated stream: a banner mentioning
  `access denied`, or the refusal of the opening line, failed the login and blamed the stored
  account (the refusal also fed the alternate-retry, which swapped the **enable secret** in as
  the password and poisoned the retry). Fix: `rejected = REJECTION.test(tail) &&
  (userAnswers > 0 || passwordAnswers > 0 || sentEnableSecret)` — a rejection counts only
  against an answer this handshake actually sent; everything downstream (enable-scoped refusal,
  alternate retry, restart-login) is unchanged for real credential refusals.
- **The password had no bound.** `userAnswers >= 5` failed loudly; `passwordAnswers` was
  unbounded, so a re-asking `Password:` rode the whole ready timeout to an unrelated "went
  quiet". Fix: mirror bound at `passwordAnswers >= 5` → `fail('auth')` with the same
  "press Log in by hand" message.
- **Scenario D+E gap: a no-login shell never enabled.** The settle branch for a prompt that
  arrived *before* credentials (`step === 'user' || 'password'`) settled immediately, so a
  direct `Switch>` with an enable secret on file rested unprivileged and the operator typed `en`
  by hand. Fix: that branch now runs the enable cycle first
  (`!privileged && !sentEnable && !enableRejected && options.enableSecret && !promptIsPrivileged`)
  → `enable` → `Password:` → secret → `Switch#`, same as any other path.
- **The silence watch answered the wrong prompt at a slow enable.** With `lastAsked === 'enable'`
  the watch resent `enable` — but if the secret line was the one dropped, the device is waiting
  at `Password:` and reads `enable` as the secret (`% Bad secrets`) on a device that was merely
  slow. Fix: when `sentEnableSecret`, the watch resends `options.enableSecret` and sets
  `step = 'enable-prompt'`.

**Tests.** `tests/telnet-autologin.test.cjs` (new): the ten acceptance scenarios mapped onto
conversations with the mock (1 username/password + enable + exec, 2 password-only line password,
3 no-auth device that still enables, 4 automatic enable, 5 wrong username, 6 wrong password, 7
wrong enable secret → unprivileged with the reason, 8 connection timeout naming the silence, 9
negotiation bytes stripped from screen/transcript/output, 10 sequential commands on one session)
plus two diagnostics for the field shapes (11 re-asking CR-only device, 12 `rejectEmpty` device —
the `% Login invalid` on an empty line). Mock additions: `noAuth` (greeting = banner + `Switch>`,
no login prompts) and `rejectEmpty` (empty line at a login prompt → `% Login invalid` + prompt);
the re-ask diagnostic (11) is an inline `node:net` fixture that must model the device's **full**
conversation (including the enable stage when a secret is on file) or it rejects `enable` as a
wrong password. All 12 pass.

**Verification.** `npm run backend:build` exit 0; `npm run build` exit 0; unit
**349/348 pass, 0 fail, 1 skipped** (includes `telnet-transport` **23/23**); autologin
**12/12**; integration **3/3** (83 s).

## 6ai. The tab rides the panel, a restarted login answers itself, and a change configures itself in one go (1.1.8, twenty-fifth review)

Reported as one round (verbatim intent): (1) the terminal open/close button must be on the **left
side of the side panel** and **move with the panel** as it opens/closes — not fixed to the viewport
edge; (2) give the open/close a **beautiful, professional animation**; (3) telnet **still broken** —
after the terminal opens the screen shows `Username:[logging in over TELNET] [password sent] en
[enable password sent] % Authentication failed`, the switch asks for the username again, and typing
the account **freezes** (nothing shows, Enter sends it); (4) port enable/disable is too slow for
every switch — why does it first take `show running-config`, why does it send each line and only the
next after a wait, why does it take a long time, and why must the operator type `en` + the password
first or it errors — **make it faster**; (5) standing rule: when it's telnet, watch what the switch
asks — **Username: → stored username, Password: → stored password, granted `>` → `en`, enable
Password: → stored enable secret** — pursued proactively as a network/programming expert, not per
report.

- **Sidebar A (frontend).** `theme/src/views/switch-details/switch-terminal-sidebar.tsx`: the
  `return` is now the `<aside>` itself (always mounted), classes
  `transition-[transform,visibility] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none`
  + `open ? 'translate-x-0 visible' : 'translate-x-full invisible pointer-events-none'`; the
  **Terminal tab button moved inside the aside** at
  `absolute left-0 top-1/2 z-50 -translate-x-full -translate-y-1/2` (keeps `rounded-l-lg border
  border-r-0`, chevron rotation, xterm effect keyed on `open`), with
  `open ? '' : 'visible pointer-events-auto'` so the tab stays usable while the panel is hidden;
  `pr-9` dropped (the tab no longer floats over the gutter). No `aria-hidden` on the panel —
  `invisible` already removes it from the accessibility tree and the tab's override keeps the
  control visible to AT. `npx tsc --noEmit` (theme) exit 0.
- **B (telnet post-settle answering).** `backend/src/switch-manager/telnet.client.ts`: state
  `postSettleConsumed`/`postSettleStep`/`postSettleLogins`/`postSettleEnableSent`/
  `postSettlePasswordAnswers`; `settle()` records `postSettleConsumed = consumed`; `push()` calls
  `answerAfterSettle()` when `loggedIn` — **sequentially after `answerLogin()`**, because a settle
  inside `answerLogin` (rejection + fresh `Username:` in one chunk) can leave prompts in that same
  chunk unanswered and no next chunk ever comes. `answerAfterSettle()` (after `answerLogin`):
  tail-anchored prompts only (`LOGIN_PROMPT`/`PASSWORD_PROMPT` end-anchored, CLI prompt via
  `/(?:^|[\r\n])[^\r\n]{0,64}?[>#][ \t]*$/` — a banner that mentions `Login:` mid-text is not
  an ask); `Username:` → stored account (bound `postSettleLogins >= 4` → `waitingForTypedAccount`,
  never loops); `Password:` → answered **only for questions the console set up**:
  `postSettleStep === 'login-password'` (the login it restarted → `passwordUsed`, bounded by
  `postSettlePasswordAnswers >= 6`) or `'enable-password'` (the enable secret, unless
  `enableRejected`); a **bare `Password:` with `postSettleStep === 'idle'` is left to whoever
  asked** — this is the race that broke the borrowed runner: the console answered the runner's
  enable prompt with the login password, the loser line hit the fresh `#` as a command
  (`% Invalid input detected`), and `enterEnableMode` read that as a failed enable. `>` → `en`
  once unless `enableRejected`/already sent; `#` → `privileged`; `REJECTION` while
  `postSettleStep === 'enable-password'` → `enableRejected = true`. Never `fail()`, never
  `armAnswerWatch` post-settle. Pre-settle `atUser` answers any step (bound `userAnswers >= 5` →
  `fail('auth')`); enable re-ask branch covers `enable-secret`/`enable-prompt`; `lastAsked`
  includes `'enable-prompt'`.
- **B glue (`terminal.service.ts`).** `deliver()` non-manual: `failed` → write-through;
  `atCli` → mark `login.done`/record username when not settled, write; else → `login.noteInput`
  (held). `pump()` flushes `pendingWire` when `SCREEN_AT_PROMPT` matches the fetched tail
  **before** the `waitingForAccount` gate (clears `bridge.typed` too). `readTarget`/`loginAccount`:
  `settled = (loginSettled || atPrompt || login.done) && !SCREEN_AT_LOGIN`.
- **C (the change flow).** `switch-manager.service.ts`: borrowed runner is async — when the recent
  screen is not `#`, `enterEnableMode(borrowed, enableSecretOf(credentials), promptFromScreen,
  12_000)` → `redactSecret` → `enableOutput`, prompt re-read after. Config loop:
  `shellBlock = borrowed && runner.mode === 'shell' && commandsForPort.length > 1` → notes per
  line, then ONE `runConfigLines(lines, prompt, 20_000)`; `commandFailed` per split line sets
  `rejected`; else the per-command loop (both in one try/catch). Running-config timeout 15 s.
  `if (!runner.privileged)` refusal unchanged (quotes the screen's answer).
- **`runConfigLines` (ssh.client, exported).** One write `lines.join('\r\n') + '\r'`;
  completion = prompt-count (pattern = prompt source with trailing `$` stripped, `/g`) ≥
  `lines.length` AND (the last line was never echoed OR a prompt follows its last echo); history
  skip from `channel.recent().length`; pager ≤64 spaces; timeout/`no output` → `failed:'timeout'`.
  Never batch inside exec mode (CR in an SSH exec command is unsafe); `runInShell`'s echo-prime
  cannot complete on a block (responses interleave between echoes) — that is why this helper
  counts prompts instead.
- **Unsubscribes.** ssh + telnet `onData`/`onClose` return `() => void` (splice-out; the ssh shell
  keeps its `queueMicrotask` snapshot replay with a `detached` guard — dropping that replay broke
  every `device-session` test, the banner/prompt arrives before the handler attaches). `runInShell`
  and `enterEnableMode` capture the unsubscribes and call them in `finish`; telnet `shellChannel`
  keeps its synchronous `recent()` replay (ordering: replay must precede live chunks).
- **Mock (`tests/support/mock-telnet-server.cjs`).** Option `enableFailRestartsLogin` (wrong enable
  → `% Authentication failed` + `Username:`, resets `awaitingUser`/`linePasswordOnly`); `end` →
  prompt; `show running-config` → `Building configuration...`…`end` + prompt.
- **Tests.** `tests/switch-manager-http.integration.test.cjs`: (1) restart-login block — stored
  `enableSecret: 'wrong-secret'` against a device expecting `enable-secret` → `state.input` deep
  equals `['admin','switch-pass','enable','wrong-secret','admin','switch-pass']` (exactly six:
  the refused enable is never re-sent), `privileged === false`, a typed `show version` still
  reaches the switch, a read over the same session → 201/`problem:''`/2 interfaces, replay matches
  `% Authentication failed`; (2) borrowed auto-enable block — session created **without** a stored
  secret (settles at `>`), secret PATCHed in afterwards, preview+execute `enable` over
  `terminalSessionId` → `result === 'succeeded'`, `state.input` includes `enable` +
  `enable-secret` + `configure terminal`/`interface Gi0/1`/`no shutdown`/`end`/the verification
  read, `state.privileged === true`.
- **Verification.** Backend `npx tsc -p tsconfig.backend.json` exit 0 after every batch; theme
  `npx tsc --noEmit` exit 0; `npm test` → unit **349/348 pass, 0 fail, 1 skipped** + integration
  **3/3**; `npm run build` exit 0.

## 6ah. The terminal is a terminal: typed on the screen, and the login that could not finish (1.1.8, twenty-fourth review)

Reported round: beautify the sidebar terminal; commands typed **inside** it (xterm keyboard, not a
separate input row); width dragged with the mouse; closed by the same tab that opens it (no ✕);
`mini-terminal-dialog` deleted so the header/port-map reads, the right-click port actions and the
connection pop-up's typed read all run on the sidebar session; and the telnet fault where a login
done by hand left every command refused with *"still at its login prompt"*.

**1. One delivery path for typed bytes (`backend/src/switch-manager/terminal.service.ts`).**
`input()` no longer refuses watch sessions — that rule was the mini terminal's, and it deadlocked
the reported flow. `input()` and `typeLine()` both call `deliver(runtime, data)`:

- **hand-typed** (`login.manual`): `noteTypedCommand` then every byte straight to the device; while
  the screen tail matches `SCREEN_AT_LOGIN = /(?:user\s*name|username|login|user)\s*[:：]\s*$/i`
  and the data completes a line, the first line is captured into `login.username` — a manual
  handshake never parses prompts (`loginUsername` stays `''`), so this capture is what *Save
  account* stores;
- **console-driven, unfinished**: the line goes to `login.noteInput` (the pump) *unless* the screen
  proves otherwise — `atPrompt()` tests `SCREEN_AT_PROMPT = /(?:^|[\r\n])[^\r\n]{0,64}?[>#][ \t]*$/`
  over `channel.recent().slice(-400)`. At a prompt the login is marked `done` and the bytes go
  through; `loginSettled()`/`loginFailure()` keep their meaning for the ordinary handshake.
  `promptFromScreen` cannot be this evidence: it falls back to DEFAULT_PROMPT and always returns a
  RegExp;
- **settled**: straight through.

`typeLine` pre-checks the same evidence and, when the login is genuinely open (not settled, not
failed, not waiting for the account, no prompt on screen), refuses with the step rather than holding
the line behind an echo that had already claimed it was sent.

**2. The account typed live (the `openTelnetForTerminal` pump).** While `SCREEN_AT_LOGIN` matches
the screen tail and `waitingForAccount()` is true, every buffered byte is written to the device
immediately — the device's own echo paints the account as it is typed (the reported *"nothing
appears until Enter"*) — and accumulated in `bridge.typed`; a line ending calls
`noteTypedAccount(line)`, which answers the password with the stored one and lets the handshake
finish `en` + the enable secret by itself. Otherwise the original whole-line buffering stands.

**3. Reads and saves trust the screen.** `readTarget` and `loginAccount` both settle when
`loginSettled()` **or** `atPrompt()` (manual sessions are skipped in `readTarget`: the console never
logs them in), and `loginAccount`'s account is `loginUsername || login.username` (the bridge
capture). The refusal strings are unchanged — *"…still at its login prompt: finish the login…"* —
and now only appear when the screen really rests at `Username:`/`Password:`.

**4. The sidebar is the terminal (`theme/src/views/switch-details/switch-terminal-sidebar.tsx`,
rewritten).** Per-character keystrokes over the session socket (`{type:'input', data}`, the same
messages the Terminal page sends) with **no local echo** — the device's echo is the paint. Enter
sends `'\r'`; after a history recall (↑↓, painted locally with a `painted` count) it erases the
painted line and backs the switch's line buffer out (`deviceLine`) before sending the whole visible
line, so what runs is what is shown; a paste runs line by line; Ctrl+C clears both sides. xterm is
`disableStdin: false`, `cursorBlink: true`. The panel has a header (name, transport, live badge,
**Read**, **Reconnect**), the screen, the change form (preloaded from a right-click, **Send** gated
on the prompt, its own small dismiss ✕) and one status line (prompt pill, **Send en**, hint,
scroll-to-bottom); the no-session states are honest — *opening…*, failure → *Try again* / *Log in by
hand*, nothing stored → *Set the connection* / *Log in by hand*. The width drags from the left edge
(handle `cursor-col-resize`), clamped 340–900 px, persisted as `hf-terminal-sidebar-width`; the right-edge
**Terminal** tab pill (`fixed right-0 top-1/2 z-50`) is the *only* open/close control (the ✕ is
gone) and sits in the panel's right gutter (`pr-9`) so it never covers content. A read requested
before the screen attaches is queued (`readRequest` counter + `readQueued`) and run once the socket
is open.

**5. One terminal on the page (`switch-details-view.tsx`, `switch-manager-view.tsx`).**
`mini-terminal-dialog.tsx` is deleted. The header's and the port map's *Read device* (and *Read
again*) call `openRead()` → `sidebarReadRequest` bump + sidebar opens; the sidebar runs
`api.terminal.readSession` over its own session. Right-click port actions set `commandFor` and open
the sidebar (the form lives there now). `OperationDialog` keeps `terminalSessionId`. The connection
pop-up's typed *Read switch* → `runTypedRead(login)`: one short-lived session created with the typed
credentials, read, closed — the documented exception (those credentials exist only inside the
pop-up). The Switch Manager's copy of that pop-up calls the exported `queueTypedRead(login)` and
navigates to `SwitchDetails`, which consumes the queue once on mount (the queue is emptied before
StrictMode's second pass). With nothing stored, the sidebar's **Log in by hand** sets
`sidebarManual`; the session effect then creates `{manual: true, watch: true}` (telnet only —
`manualAvailable = detail.connection.protocol === 'telnet'`), and saving a connection resets it and
bumps the attempt. Effect deps stay `[deviceId, hasPassword, sidebarAttempt, sidebarManual]` so
`load()` identity churn never recreates the session.

**Proof (fixture only, no hardware, no browser automation).** In
`tests/switch-manager-http.integration.test.cjs`:

- the watching block now asserts a typed `show version` **reaches** the fixture (the round-29
  refusal assertion is inverted — it contradicted this round's instruction);
- new block (device `b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2`): credentials with `username: ''`
  against a default mock (greets `Username: `, expects `admin`/`switch-pass`) → probe over the
  session before the login → `400` `/login prompt/` → `input()` the account character by character
  plus `\r` → fixture input starts `['admin','switch-pass']` and is privileged → a typed
  `show version` reaches the device → `POST sessions/:id/read` → `201`, `problem: ''`, 2 interfaces
  → `POST login-account` → `username: 'admin'`.

Baseline: `npm test` **349 tests, 348 pass, 0 fail, 1 skipped**; HTTP 3/3; root `npm run build`
(`tsc --noEmit` + vite) green.

## 6ag. The switch has a terminal sidebar, and everything goes through it (1.1.8, twenty-third review)

Reported flow: clicking a switch in Switch Manager opens a session to it, shown as a terminal in a
right-hand sidebar — **closed by default**, one click to open or close — and every command sent to
the switch runs on that session, printed there, with a hand-typed line possible inside it.

**1. The session belongs to the page.** `SwitchDetailsView` opens it with the page
(`api.terminal.create({ kind: 'ssh', deviceId, watch: true })`, only when a password is stored) and
closes it in the effect cleanup, keeping the id in `sidebarIdRef` so the cleanup closes exactly what
was opened — including the race where the page is left while the login is still running
(`cancelled` flag). `watch: true` because the console performs the login and `en` and writes every
step into the transcript, which is what the sidebar replays. A retry (failure, or a dead session)
bumps `sidebarAttempt`; the cleanup closes the old one first.

**2. The sidebar is its screen.** `theme/src/views/switch-details/switch-terminal-sidebar.tsx`:
closed → a slim fixed tab on the right edge (`Terminal`, vertical text); open → a fixed panel below
the header (`top-16`, matching the `h-16` header) with the xterm screen, a prompt-state line
(privileged `#` / user `>` / waiting, with **Send en** while at `>`), a command input + **Send**, a
**Read device** button, and the honest states for "opening…", "opening failed" (*Try again*), and
"no stored password" (*Set the connection*). The xterm follows the same rules as the mini terminal
(created when the holder has a size, `paintNow` after every write, replay replaces the screen).

**3. Every command runs on that session.** The dialog gained `sessionId`: with one it attaches
(replay carries the login lines, so it prints none of its own) and never closes the session
(`ownsSession` ref) — without one (a login typed in the connection pop-up, a hand-typed telnet
session) it opens and closes its own, exactly as before. The selection bar's `OperationDialog` gets
`terminalSessionId` (its prop already existed). The counters collection — the last flow with a
connection of its own — now passes `terminalSessionId` to `probe`: the endpoint accepts it
(`PROBE_FIELDS`), and with it the controller runs `readFromTerminal` over that session with the same
`note` echo the change path uses, answering in the terminal read's shape (both shapes carry
`problem`, which is all the caller checks). Unlike `sessions/:id/read` it deliberately does **not**
honour `closeAfterRead`: collecting counters must not close the session the operator is working in.
A session belonging to a different switch is refused (`400`) rather than sent to the wrong device.

Not on that session, deliberately: VLAN create/rename/delete and the passive lookups (MAC table,
live per-port statistics) are structured endpoints with their own verification, not terminal
commands.

**4. Hand-typed lines.** The sidebar sends one whole line per `POST sessions/:id/type`
(`typeLine`) — the narrow door a watching session accepts — echoed into the transcript before the
device answers; a pasted block goes line by line. The input is disabled while a read is running or
the socket is down, and the state line says which it is.

**Proof.** New block in `tests/switch-manager-http.integration.test.cjs`: a watch session on a
telnet fixture, then `probe` with `refreshStats: true, terminalSessionId` — the response reports 2
ports with no problem, the session's transcript contains `terminal length 0`, `show interfaces status`
and `show interfaces Gi0/1` (announced by `note` before they were sent), the fixture's own
`state.input` contains all three on that connection, and the same session pointed at another device
answers `400`.

Baseline: `npm test` **352 tests, 351 pass, 0 fail, 1 skipped** (349 unit + 3 HTTP); `backend:build`,
`theme:build`, `tsc --noEmit` clean. Fixture-tested only — no hardware, and no browser automation,
so the sidebar's rendering is covered by types and build, not by a UI test.

## 6af. The login and the enable step happen before any command (1.1.8, twenty-second review)

The report was an order: SSH → account, `en`, enable password; telnet → username, password, `en`,
enable password; *then* the commands. Telnet satisfied it by construction and now proves it; SSH
claimed it and did not do it.

**1. The fault.** `prologue()` printed `en` and `[enable password sent]` for both protocols, but only
the telnet login ever wrote those lines — on SSH the account is handed over during authentication and
the shell is opened afterwards, so nothing was left to send `en`. The transcript therefore documented
a step that had not happened, and every command ran at `switch>` where the device refuses them.

**2. The fix.** `openSsh()` runs `enterEnableMode(runtime.channel, target.enableSecret, /#\s*$/, 12_000)`
immediately after the shell opens and before anyone attaches — the same helper the runner uses — when
`watch` is set and the device is not telnet:

- success appends `[in enable mode]`;
- refusal appends a yellow line saying the session is not privileged and that the operator can type
  `en` on the screen (allowed there: the login on an SSH session is already finished, so `input()` is
  not in the login branch).

**3. The proof.** `tests/switch-manager-http.integration.test.cjs` gained two blocks:

- *SSH*: `startMockSwitch({ enableSecret })` (new option) makes the fixture answer `switch>`, wait at
  `Password:` for `en`, and only move to `switch#` for the right secret. The test asserts the fixture
  received `enable` then `enable-secret` before anything else, that `state.enableAsked` is true, and
  that the transcript names the account and carries neither secret on the console's own lines.
- *telnet*: the fixture's `state.input` is asserted as `['admin', 'switch-pass', 'enable']` with
  `privileged === true` and the secret present.

Secret-free transcripts are asserted on the console's own coloured lines only: a telnet vty with echo
on prints what it was sent, and that text is the device talking.

Baseline: `npm test` **352 tests, 351 pass, 0 fail, 1 skipped** (349 unit + 3 HTTP); `backend:build`,
`theme:build`, `tsc --noEmit` clean. Fixture-tested only — no hardware, no browser.

## 6ae. The Terminal page is tabs, snippets are names, and Send is a step (1.1.8, twenty-first review)

The round's lesson: a terminal page is a *place*, and three things had been put at the edge of it
instead of inside it — the switcher, the snippets and the last step of a port command.

**1. `TerminalView` is a tab strip, and the first tab is the workspace.** `showHome` is still the
state, but the first tab is now `WorkspaceTab`: the old hero card (figures from the inventory, host
shells, theme, font size) on top, *Terminal — Workspace* below it with every switch grouped by branch
from `api.switchManager.list()`. `openSwitch(deviceId)` reuses the pane of a session that is already
open for that switch (`revealTab`) and otherwise calls `openSwitchSession(deviceId, { silent: true })`;
`openLocal(shell)` does the same for the host shells. Props are all callbacks — the tab owns no state
of its own except the vendor label.

**2. Snippets are a name, and applying one is a write.** `SnippetList` renders `snippet.name` only,
with a pencil and a bin; `compact` makes the name row *apply* instead of *edit*. `SnippetEditor` is a
modal over `{ id, name, body }` (`id === ''` means new) that calls `createSnippet` or
`updateSnippet` (`PATCH /api/v1/switch-manager/snippets/:id`, added this round in
`switch-manager.service.ts#updateSnippet` with audit `snippet.updated`, `SNIPPET_FIELDS` on the
controller). The switch tab's right-hand drawer is `drawerOpen` state, and `applySnippet` writes the
snippet's lines through `terminal.send(sessionId, line + '\r')` — a provider method added this round
that keeps one websocket per session and posts `{type:'input'}` on it, because the xterm pane of a
backgrounded tab may not be mounted at all.

**3. A port command is a preview, then `en`, then Send.** `handleAction` in
`switch-details-view.tsx` routes `enable | disable | description | vlan` to `setCommandFor({ port,
action })` instead of `OperationDialog`; that opens the **same** `MiniTerminalDialog` with
`initialAction`, which prefills the port and the action. Inside, `promptMode` is read off the stream
(last non-empty line of each `data` frame, colour codes stripped: `…$` = user, `…#` = privileged),
and **Send** is disabled until `promptMode === 'enabled'` — the device's own prompt, not the console's
belief. `enablePrompt()` sends `en` through the new `POST /api/v1/terminal/sessions/:id/type`
(`TerminalService.typeLine`): one line, ≤200 chars, CRLF stripped, echoed onto the screen by `echo()`,
audited as `terminal.line`. That route exists because `input()` refuses keystrokes on a `watch`
session on purpose (the console is mid-read) and a deliberate button press is not a keystroke.

**4. Telnet falls back to a hand-typed login on the page.** `openSwitch` on the Terminal page, when
the automatic session fails and the switch's protocol is telnet, opens a second session with
`manual: true`, reveals it, and sets `manualFor` so the tab says the automatic login did not get in.
A *Log in by hand* button sits on every telnet tab. `openTerminal` on the switch page now always
navigates to `Terminal` — a failure there is a screen with something to type into.

Baseline: `npm test` **352 tests, 351 pass, 0 fail, 1 skipped** (349 unit + 3 HTTP; the HTTP suite
grew two blocks — snippet edit and `typeLine`); `tsc --noEmit`, `backend:build`, `theme:build` clean.
Fixture-tested only: no hardware, no browser automation.

## 6ad. A screen that is actually on the switch, and ports that stay their size (1.1.8, twentieth review)

The lesson of this round is that a terminal is two things — a buffer and a renderer — and every test
written so far asserted the buffer.

**1. The mini terminal's screen was never created.** `mini-terminal-dialog.tsx` created xterm in an
effect gated on `if (!open || !holder.current) return;` with `[open]` as the only dependency. The
holder is inside a portalled `DialogContent`, so on the render where `open` flips it is still null;
the effect returned, never re-ran, and `terminal.current` stayed null for the life of the pop-up while
the transcript assertions (backend-side) all passed. It is now created by a frame-poller that waits
for `element.isConnected && element.clientWidth > 0`, `write()` queues into `pending` when there is no
screen yet and flushes in order on creation, and a `replay` frame clears the queue (the replay already
contains the console's own greeting).

**2. `1fr` is not a size.** The faceplate used `repeat(N, minmax(28px, 1fr))`; `1fr` distributes the
row between *this* group's columns, so a group of one drew a single jack across the whole chassis.
`JACK_WIDTH = 30` is exported from `port-map.tsx` and the grid is `repeat(N, 30px)`; the chassis
scrolls horizontally when the page is narrower than 24 columns. `tests/switch-port-map.test.cjs`
asserts a one-port group and a 48-port group have the same column width, and that 48 ports are 24
columns.

**3. Three independent faults made a terminal pane blank and unusable** (`terminal-pane.tsx`,
`terminal-view.tsx`):

- the wrapper was `<div className="h-[…]">` and `TerminalPane` is `flex-1`; a non-flex parent gives it
  no height, so the absolutely-positioned xterm holder was 0px tall. It is `flex … flex-col` now.
- `onMouseDown` called `onFocus()` (tab selection) but not `term.focus()`, so the keyboard never
  reached the screen. A click focuses the screen.
- xterm blanks its renderer when it becomes visible and reloads the rows from the buffer inside a
  `requestAnimationFrame`; React's effect cleanup runs before that frame, and the pane unmounts on a
  tab switch, so the reload wrote into removed elements. `paintNow(term)` (in both `terminal-pane.tsx`
  and `mini-terminal-dialog.tsx`) calls `_core._renderService.refresh(0, rows)` after `write()` and
  after connect, so the buffer is painted while the renderer exists.

**4. The read pop-up keeps its session.** It no longer sets `closed` after a clean read: the screen is
the record of the read, and `closeAfterRead` (kept for the console's own reads) closed the very thing
the operator was looking at.

**5. A real websocket test.** `tests/switch-manager-http.integration.test.cjs` now opens the socket a
browser opens (`ws` with the session cookie and the origin), asserts the `ready` frame, the `replay`
frame carrying the login and `en`, and the **live** `data` frames a read pushes while it runs
(`show interfaces status` among them). That is the closest thing to the reported fault that can be
asserted without a browser; the DOM-rendering half is still not covered by a test, and this round is
the second one where that gap let a blank screen ship — worth a headless-browser step in CI.

**6. The Terminal page's first tab is a dashboard.** `terminal-view.tsx` keeps `showHome` state; the
strip always renders *Home* first and the session tabs after it, and `TerminalHome` draws the figures,
the switch list and the host shells in the terminal's own chrome.

Baseline: `npm test` **352 tests, 351 pass, 0 fail, 1 skipped** (349 unit + 3 HTTP); `tsc --noEmit`,
`backend:build`, `theme:build` clean. Fixture-tested only — no hardware, no browser.

## 6ac. The read happens on screen, and the terminal has a page of its own (1.1.8, nineteenth review)

Reported as eleven changes, one of them a fault in the previous round: *I press Read device and the
data arrives, but nothing appears in the mini terminal.*

**1. Why the screen was empty, and what replaced it.** A login performed by the transport never
reaches a terminal: `openSshSession()` authenticates before a shell exists, and the telnet login
hands the session over only once it has finished. A screen attached to that session therefore shows
the *result* of a login it never witnessed — and on a device that then stays quiet, nothing at all.
The pop-up now opens a session with `watch: true`:

- `TerminalService.create({ watch })` → `openSsh(..., watch)` sets `runtime.watch`;
- `prologue(target, manual)` builds the lines — `[logging in over TELNET]`, the username,
  `[password sent]`, `en`, `[enable password sent]` — and `append()`s them into the scrollback
  *before* the session row is written, so the first attach replays them. Passwords are never in that
  string; the secret cannot leak through the session log either.
- `input()` refuses keystrokes on a watching session, on the screen: the console is the only writer
  while a read is in flight, and a key would land inside a command whose answer is being awaited.
- `readFromTerminal` takes an optional `note(line)`; the controller passes
  `(line) => terminals.echo(id, actorId, line)`, and `switch-manager.service.ts` calls it for
  `show version`, every `prepareCommands` entry and every command the adapter runs. `echo()` writes
  into the scrollback and to every attached listener, so the commands are on screen even on a device
  that does not echo.

**2. A change on one port runs over that session.** `previewOperation(deviceId, input, overTerminal?)`
stores `overTerminal` (the terminal's `SshShellChannel`) and `note` on the preview; `executePreview`
uses them: `rawSession` is `null`, and the runner is built from the borrowed channel instead of
`openDeviceRunner`. Its prompt is `promptFromScreen(channel.recent())` (moved out of
`readFromTerminal` into `device-session.ts` so both use one copy), the `#` on the last line decides
privilege, `runner.close()` is a no-op (the session belongs to the terminal), and
`hostKey` is `null`. `PREVIEW_FIELDS` gained `terminalSessionId`; `SwitchManagerController` now takes
`TerminalService` to resolve it (`readTarget(id, actor).channel`). The theme's `OperationDialog` and
`api.switchManager.preview` pass it through, and `MiniTerminalDialog` has its own port/change/value
form that calls the same preview → execute path.

**3. The port map's defaults.** `defaultHiddenGroups(groups)` (pure, exported) hides everything but
the group with the most ports — ties keep the switch's own first group. The component stores
`hiddenChoice: string[] | null` and derives `hiddenGroups = hiddenChoice ?? defaultHiddenGroups(groups)`,
because the ports arrive after the first render and a frozen `[]` would never apply the rule.
Collapsing needed a third state too: `openKey` is `string | null | undefined` (`undefined` = follow
the default, `null` = all collapsed). The faceplate grid is `minmax(28px, 1fr)` with `overflow-x-auto`
on the chassis, so a 48-port group is 24 legible columns.

**4. The Terminal page.** `terminal-view.tsx` was rewritten: a hero (the H logo, a drawn terminal
window — no image to load — and PowerShell/Command Prompt buttons), the switches as cards per branch,
a tab strip, and an inline `TerminalPane` for the active tab. `app.tsx` no longer renders
`TerminalPanel` on every page; `TerminalLauncher`, the small "sessions running" notice, now hides
itself on the Terminal page and *navigates* there instead of unfolding a panel. Snippets: a
`<textarea>` (one command per line), a `<pre>` in the list, a line count.

**5. Local shells on Windows.** `localShellPolicy()` returns `allowAll` and enables the feature when
`process.platform === 'win32' && HYPERFAMILY_LOCAL_SHELL !== '0'`; `HYPERFAMILY_LOCAL_SHELL_ALLOW`
still restricts it to named accounts, and other platforms keep the old two-variable rule. This is what
made the PowerShell/Command Prompt buttons "available but not active".

**6. One vendor.** `SWITCH_VENDOR_ID = 'cisco_iosxe'` / `SWITCH_VENDOR_LABEL = 'Cisco IOS-XE'` and
`normaliseVendor()` live in `switch-manager.service.ts`; `saveCredentials` and `createSnippet` fold
any value to it instead of refusing (`const SWITCH_VENDOR_IDS` was deleted — it was unused), and
`GET /api/v1/switch-manager/vendor` reports it. The snippet form no longer offers a list.

Tests: `tests/switch-port-map.test.cjs` **20** (the default-hidden rule, pure and rendered);
`tests/device-session.test.cjs` **16** (three new for `promptFromScreen`); `tests/switch-manager.test.cjs`
**50** (the vendor fold replacing the refusal, the capability assertions now IOS-XE's, the ciphertext
test re-written to send an empty password); `tests/switch-manager-http.integration.test.cjs` (the
watching session end to end: the transcript carries the login and `en`, `[password sent]` /
`[enable password sent]` instead of the secrets, a keystroke is refused, a port change previewed with
`terminalSessionId` really sends `configure terminal / interface Gi0/2 / shutdown / end` and the same
lines are replayed on the screen, `GET …/vendor`, and the Windows local-shell rule asserted on both
platforms).

Baseline: `npm test` **348 tests, 347 pass, 0 fail, 1 skipped** (345 unit + 3 HTTP); `tsc --noEmit`,
`backend:build`, `theme:build` clean. Fixture-tested only — no hardware, and no Windows host, so the
PowerShell/Command Prompt rule is asserted where it is decided rather than by opening a shell.

## 6ab. The card opens the switch, and the read is a pop-up on the port map (1.1.8, eighteenth review)

Reported as eleven separate changes, all on the switch screens. Nothing here needed new device
behaviour; what needed care was keeping the read rules from earlier reviews — the hand-typed login,
the borrowed screen, the learned command names — intact while the buttons moved.

**1. The port list is gone; the MAC address is a column of the port map.** `theme/src/views/
switch-ports-view.tsx`, its `SwitchPorts` route in `app.tsx` and its state in `use-console.ts` were
deleted; Devices' *Ports* button navigates to the switch's details instead. The map's
`InspectionRow` grid is now `32px 84px 44px minmax(110px,1fr) minmax(120px,1fr) minmax(0,1.1fr)
58px` with a `MAC` column that shows the newest address, a `+N` badge, and every address in the
cell's `title`. `macSummary()` answers `macsByInterface` (≤24 per port, newest first,
`captured_at DESC`) so the column never depends on the address table's own paging.

**2. Hiding a group is a display concern.** The chips row builds from `groups`, `hiddenGroups` is
component state, and `shownGroupsOf(groups, hiddenKeys)` (exported, pure) is what the sections
render from. The old group *selector* decided what the read collected; that is unchanged — the read
still collects every group, and hiding only stops drawing a section. `MacOnPort`, the `+N` badge
and `shownGroupsOf` all have unit tests in `tests/switch-port-map.test.cjs` (19).

**3. The card, the gear, and what each opens.** The card is `role="link"` with click and Enter →
`SwitchDetails`; the gear is a button that stops propagation and opens `ConnectionDialog`
(connection type, username, password, enable password; Save persists, a blank secret keeps the
stored one, *Read switch* uses them without persisting). The old *Manage*, *Read device* and
terminal buttons came off the card, along with the `busy` state that only served them.

**4. The read is a session with credentials of its own, closed on success.**
`POST /api/v1/terminal/sessions` accepts `protocol`, `username`, `password`, `enableSecret`
(grouped into `credentials`, **never persisted**) and `closeAfterRead`. `TerminalService.create()`
forwards them to `deviceInfo()` and `openTransport()` — `enableSecret` reaches both the SSH and the
telnet login, which is what makes `en` answerable on a session opened from the pop-up.
`closesAfterRead(id)` / `closeQuietly(id)` live next to the session map; `POST /sessions/:id/read`
is `async` and calls `closeQuietly()` only when `result.problem` is empty. A failed read keeps its
session on purpose: that screen is the only copy of the device's answer.

Sequence, unchanged for both protocols: SSH — username/password, `en`, enable secret, read, close on
a clean read; telnet — connect, username, password, `en`, enable secret, read, close. Both are
driven by the mock-switch fixtures; **no hardware was available**, so the line order is proven
against the fixtures' recorded input, not against a real vty.

**5. The mini terminal shows every line it sends.** `mini-terminal-dialog.tsx` (xterm) opens the
session on mount and writes each command it sends into the terminal before sending it, redacting
passwords, then replays the device's output. The *Read device* button inside the dialogue reads on
the session that is already open rather than opening a second one.

Tests: `tests/switch-port-map.test.cjs` **19** (MAC column, `+N`, a port with no MAC, the chip row,
`shownGroupsOf`); `tests/switch-manager.test.cjs` **50** (a typed login used for one session and not
stored; the typed protocol beating the stored one; an SSH login typed with a password and no account
refused; `closeQuietly`/`closesAfterRead` as the closing mechanism);
`tests/switch-manager-http.integration.test.cjs` (a pop-up-style session: the mock receives exactly
`['admin','switch-pass','enable']`, a clean read closes the session, and the stored row is unchanged
afterwards). Two traps worth remembering: a unit test must create its own `app_users` row rather
than rely on a sibling suite's fixture (a `FOREIGN KEY constraint failed` from the session table),
and a `local` shell needs `HYPERFAMILY_LOCAL_SHELL=1` plus an allow-list, so the closing mechanism
is tested directly instead.

Baseline: `npm test` **344 tests, 343 pass, 0 fail, 1 skipped** (341 unit + 3 HTTP); `tsc --noEmit`,
`backend:build`, `theme:build` clean. Fixture-tested only — no hardware.

## 6z. Log in by hand, then one button reads the session (1.1.8, seventeenth review)

Reported, verbatim: *“It says `Username :`, then `%Authentication faild`, and after a few seconds
`session closed: the device closed the session`.”* Root cause: the console drove the login with a
stored credential the device did not accept, retried `alternatePassword`, and the `enable` that
followed ended the TCP session. No amount of prompt-matching fixes that; the login had to be taken
out of the console's hands.

**1. A session with no login machine at all.** `openTelnetSession({ manualLogin: true })` returns a
`TelnetSession` with `manual: true` on connect — before any prompt arrives — sends nothing, and
`handle()` returns immediately after the `waitingForTypedAccount` branch, so every prompt is answered
by keystrokes. `transport.ts` forwards `manualLogin` and exposes `CliSession.manual`;
`TerminalService.create({ manual })` refuses it for SSH ("A hand-typed login needs telnet…"),
`deviceInfo(deviceId, manual)` skips the stored-credential requirement, readiness is 120 s,
`input()` writes raw, and `readTarget()` skips the login-settled guard for a manual session.

**2. The read borrows the operator's screen, exactly.** `switch-manager.service.ts`
`readFromTerminal()` used to build `session.exec` over `runInShell(…, DEFAULT_PROMPT)` and
`stripCommandEcho`. Three defects only appeared on a session that was not fresh:

- the prompt was not the device's. It is read off the screen now (`promptOf(channel.recent())`,
  falling back to `DEFAULT_PROMPT`), and `SshShellChannel` / `TelnetShellChannel` gained
  `recent()` so the read can see it.
- `runInShell` matched the **first** echo of the command in a buffer that replays history. On a
  session where the operator had typed the same command, that put the answer's start at their old
  line and returned the whole tail of their session. `lastMatch()` is used now.
- the channel's replay was delivered twice when a chunk arrived between attaching and the
  `queueMicrotask` (the snapshot is taken at attach time now), and the replay itself is history:
  `runInShell` drops everything already on the screen before the command is sent, so a stale
  `% Invalid input` can never be read as this command's answer. `restAfterEcho()` takes the answer
  from the last line that echoes the command, as a second guard for telnet.

**3. Learned commands.** `terminal.service.ts` `noteTypedCommand()` records a line the *device
accepted* (regex `^(show|display|sh)\s+…`, ≤80 chars, not answered with `% Invalid input`), keyed by
the first two words, at most 40 per device, in `device_services.learned_commands_json`
(migration `0020`). `switch-manager.service.ts` `learnedFor()` / `extraNames()` try them **after**
the adapter's own names — same leading verb, exact family first, at most 4, each candidate only used
if it parses. This is what makes a release whose port table has a name no adapter lists readable
after the operator has typed that name once.

**4. SNMP removed outright.** `snmp.client.ts` and `tests/snmp-walk.test.cjs` deleted;
`switch-ip-bindings.service.ts` is ARP-only (`saveSettings` refuses any method but `arp`,
`getSettings` always answers `arp`, `hasSnmpCommunity: false`); `switch-ports.service.ts`
`discover()` is now an explanatory refusal; `snmp/` was **renamed `switch-tables/`** (module
`SwitchTablesModule`) since it no longer speaks SNMP at all. `switch-manager.service.ts` lost
`snmpCommunity()` and the SNMP columns from `serviceRow`/`saveServices`/`getServices`
(`snmp: { supported: false }`); the controller's `SERVICE_FIELDS` no longer accepts
`snmpCommunity` / `snmpPort` / `clearSnmp`, so an old client is told rather than silently ignored.
Theme: the SNMP card and its community state are gone, the Settings tab is FTP-only, the address
copy says “the switch's ARP table”, and a stored `snmp` source label reads “ · switch”.

Bug found by the rewritten IP-binding test: an `ingest` row used `source === 'camera' ? 'snmp' :
method` as the method key, which made the camera row a second row for the same address and lost the
camera's `label`. The key is just `method` now (provenance stays in `source`).

Tests: `tests/telnet-transport.test.cjs` **23** (new: a manual session opens in under 2 s with zero
bytes sent and the device receives exactly `['admin','switch-pass','enable','enable-secret']`; a
manual session over a device that refuses the login keeps its transcript and `loginFailure() === ''`,
i.e. it stays a plain client). `tests/switch-manager-http.integration.test.cjs` (new: the whole
requirement end to end — no auto-login, four typed lines, one `read`, 2 interfaces, 2 addresses; and
a release whose port table is `show port-status`, where the read uses the name the operator typed,
reports `portSourceCommand`, and stores it in `learned_commands_json`). `tests/switch-manager.test.cjs`
**47** (FTP-only settings, `snmp.supported === false`, no SNMP in the audit, the password never
returned). `tests/switch-ports.test.cjs` **3**, `tests/switch-ip-bindings.test.cjs` **15**.

Baseline: `npm test` **340 tests, 339 pass, 0 fail, 1 skipped** (337 unit + 3 HTTP); `tsc --noEmit`,
`backend:build`, `theme:build` clean. Fixture-tested only — no hardware.

## 6y. The account the device asks for is typed in the terminal (1.1.8, sixteenth review)

Reported, verbatim: *"The device asked for a username, but none is stored for this switch: this vty
needs an account."* The message was correct; the way out it pointed at did not work.

What was actually broken, in order of discovery:

1. **`transport.ts` dropped the new session members.** `openTransport()` builds a `CliSession` from
   the telnet session by hand; it forwarded `privileged`, `privilege`, `transcript` and the three
   channel methods, but not `loginSettled` / `loginUsername` / `noteTypedAccount` / `loginFailure` /
   `waitingForAccount`. So `readTarget()` saw `loginSettled === undefined`, treated *every* telnet
   terminal — including the password-only one — as stuck at its login prompt and refused the read
   with a 400. `CliSession` now declares these, and they are forwarded. `loginUsername` is a
   **getter**, not a copied value: the recovery login learns the account after the session was
   handed over.
2. **The recovery login could never open.** `openTelnetSession()` only resolved when the login
   finished; the login waited at `Username:` for the operator; the operator was waiting for the
   screen. Two minutes later the terminal reported a silent device. The session is now `resolve()`d
   at that moment (`deliverForRecovery()`), `settle()` and `fail()` check `delivered` so a handover
   never resolves twice, a failure after handover records `loginFailureText` instead of rejecting,
   and `noteTypedAccount()` re-arms the login timeout (with `restartTimer()`), so sitting at a
   prompt is not a device that went quiet.
3. **The handshake answered the prompt itself.** With `waitingForTypedAccount` set, `answerLogin()`
   returned early — otherwise it would have sent the *empty* stored username and settled the login
   as a line-password one (`waitingForAccount()` was still true, `loginSettled()` was already true).
   `noteTypedAccount()` now rewinds `consumed` to the `Password:` prompt if the device already
   printed it (matched with `PASSWORD_PROMPT_ANYWHERE.flags`, which is case-insensitive — the first
   version built the regex without flags and matched nothing) and calls `answerLogin()`.
4. **Keystrokes.** `TerminalService.openTelnetForTerminal()` buffers typed text in
   `bridge.pendingWire` and a `pump()` (called from `noteInput` and from the channel's own `onData`,
   and once at open, because the greeting often arrives *before* the bridge exists) writes one
   complete line to the channel and hands it to `noteTypedAccount()` — only while
   `waitingForAccount()`. After that, `input()` writes straight to the channel when the login is
   `loginSettled()` or `loginFailure()`, i.e. the screen is a plain telnet client again.
5. **The reason a login failed is now reportable** (`loginFailure()`), and used by `readTarget()`
   and `loginAccount()`: "still at its login prompt" only while the login is running; otherwise
   "This terminal could not log in: <device's reason>".
6. **`loginAccount()` refuses rather than saving nothing** — unfinished login, or a line-password
   vty with no account to save — and the controller no longer duplicates that check.
7. **The 500.** A probe on that switch answered `{"statusCode":500,"message":"Internal server
   error"}`: `TelnetError` / `SshError` are not HTTP exceptions, so the framework replaced the
   sentence the client wrote. `asHttpFailure()` in `switch-manager.service.ts` maps exactly those two
   to a `BadRequestException` with the same message, at the two places a session is opened
   (`openTelnetSession` failure, and `openDeviceRunner` failure), and passes everything else through.
8. **A stored account is remembered as sent** (`acceptedUsername = options.username`) so a read can
   report who it logged in as; a refused retry no longer sends an empty username or claims "an
   account was tried" when none existed.

Tests: `tests/telnet-transport.test.cjs` **21** (new: a recovery login is handed over at the
`Username:` prompt, `waitingForAccount()` is true, the typed account + stored password complete the
login and `loginUsername` is `admin`; a recovery login whose stored password is refused reports
`loginFailure()` and leaves the stream usable). `tests/switch-manager-http.integration.test.cjs`
(the account-vty block now asserts the terminal opens at once, that a read before the login finishes
is a 400 with "still at its login prompt", that saving before the login finishes is a 400, that the
device received exactly `['admin', 'switch-pass']`, that `login-account` returns `admin`, and that
the ordinary probe works afterwards). The test also had `SELECT id FROM users` — the table is
`app_users`.

Baseline: `npm test` **359 tests, 358 pass, 0 fail, 1 skipped**; HTTP 3/3; `tsc --noEmit`,
`backend:build`, `theme:build` clean. Fixture-tested only — no hardware.

## 6s. Telnet is a password-only login by default (1.1.8, fifteenth review)

Reported, verbatim: *ask for the connection type first, and when telnet is chosen do not ask for a
username and password.*

What changed, and why each piece was needed:

1. **The form** (`theme/src/views/switch-details-view.tsx`, Settings tab): *Connection type* is the
   first field in its own full-width row. SSH shows *Username* (required) and *Password*; telnet
   shows *Password* labelled *Telnet password* and *Username (optional)* with the explanation that
   a `password …` / `login` vty sends nothing at the username prompt.
2. **The backend** (`saveCredentials`): an empty username on telnet is now a valid row. The
   "empty username clears the credentials" rule still applies to SSH, where an account is
   mandatory. `credentialsFor()` refuses a telnet row with no password, and an SSH row with no
   account, with a message that names which is missing; `TerminalService.deviceInfo()` does the
   same for the terminal.
3. **The telnet client** (`telnet.client.ts`): when the device prints a username prompt and none
   is stored, the login fails immediately with "this vty needs an account" (`kind: 'auth'`) instead
   of waiting for the timeout — silence was the wrong fault and sent the operator to the network
   instead of to the form. The rejection message now names what was tried: an account, a line
   password with no username, or a missing account, and whether the enable secret was also tried.
4. **Fixture**: `mock-telnet-server.cjs` already had `linePasswordOnly`; it is now used from the
   HTTP test too.

Tests: `tests/telnet-transport.test.cjs` **19** (new: a password-only vty logs in with an empty
username and nothing is typed at a username prompt; a device that asks for a username reports a
missing account); `tests/switch-manager-http.integration.test.cjs` (new: a switch saved with
`username: ''` + telnet reads over the probe *and* over the terminal); `tests/switch-manager.test.cjs`
**48** (the "clears when the username is emptied" test now pins the telnet exception and leaves the
fixture on SSH — the previous version left it on telnet and broke the six suites after it).

Baseline: `npm test` **357 tests, 356 pass, 0 fail, 1 skipped**; HTTP 3/3; `tsc`, `theme:build`
clean. Fixture-tested only — no hardware.

## 6t. Reading a switch over an open terminal session (1.1.8, fourteenth review)

Asked for by the operator: "open the terminal, log in, `enable`, then one button and you take the
data from that session." That is now the fourth way to read a switch, and the only one that works
when the *login* is what fails — the operator does the login by hand and the read borrows the
session.

Implementation (all in `backend/src/switch-manager/`):

- `switch-manager.service.ts`: the read half of `probe()` was extracted into
  `readDevice(session, adapter, options)`, and the storing half into
  `storeDeviceRead(deviceId, actorId, read, diagnostics)`. `probe()` now calls both, so a
  terminal read cannot drift from a normal read — it *is* the same code. New
  `readFromTerminal(deviceId, actorId, target, options)` builds a `RunnerSession` over the
  terminal's own `SshShellChannel` (`runInShell` + `stripCommandEcho`), resolves `auto` vendor
  with one `show version`, sends the adapter's prepare commands, and stores the result.
- `terminal.service.ts`: `readTarget(sessionId, actorId)` returns the live channel and its
  device, refusing a local shell, a closed session and another account's session.
- `switch-manager.controller.ts`: `POST /api/v1/terminal/sessions/:id/read` on the terminal
  controller (it already owns the session, so ownership is checked once, by the owner).
- `theme/src/components/terminal/terminal-pane.tsx`: **Read switch** in the pane header, with a
  one-line result strip (ports, VLANs, MAC entries, addresses, notes).

Known limit, stated plainly: the read assumes the session is privileged because the operator ran
`enable` in it. If they did not, every command is refused, the read returns
`problem`-style notes (`portNote`, `macNote`, empty tables) rather than invented data.

Test: `tests/switch-manager-http.integration.test.cjs` opens a **telnet** terminal against the
mock switch over HTTP, reads through `POST /terminal/sessions/:id/read`, and asserts 2 ports,
2 VLANs, 2 MAC entries, `show interfaces status` as the port command, and `addresses.observed: 2`
from the session's own `show ip arp` — then reads the stored interface and MAC tables back
through the normal endpoints. The mock telnet fixture gained `show ip arp` and the modern
`show mac address-table`, because a fixture without them would have made that test prove the
wrong thing.

Baseline: `npm test` **355 tests, 354 pass, 0 fail, 1 skipped**; HTTP 3/3; `tsc`,
`theme:build` clean. Fixture-tested only — no hardware.

## 6u. A telnet login that stalls on an authentication server (1.1.8, thirteenth review)

The operator ran *Test connection* on the real switch and sent its output:

```
Telnet did not let us in: The device did not answer the telnet connection in time
(it went quiet while the login was being checked). A configuration with
`aaa authentication login ... group tacacs+` checks every login against that server first …
✕ Reach the device and log in · 15008 ms
```

`15008 ms` is `readyTimeoutMs: 15000` in the connection test — the client's patience, not the
device's answer. With `aaa authentication login telnet group tacacs+ local`, a `tacacs server`
that cannot be reached makes the device wait for that server's timeout before it tries the local
account. Silence is a *wait*, not a refusal, and the client was calling it a failure.

Fixed, in this order:

1. **Patience.** `testConnection()` now passes `readyTimeoutMs: 45_000` (a read keeps 15 s, which
   is right for a device that answers). `tests/telnet-transport.test.cjs` proves a login stalled
   4 s by an auth server still logs in and runs a command.
2. **Wording.** A stalled login reports how long it waited, that the device accepted the
   connection without asking for or answering a password, and the two remedies — reach the
   TACACS+/RADIUS host, or put the local method first (`aaa authentication login telnet local
   group tacacs+`) / `login local` on the `line vty`. It also says that nothing on the client
   side can make a switch skip a configured server.
3. **A stalled telnet login falls back to SSH,** as a refused one already did (`kind === 'timeout'`
   is now accepted); SSH on the same box may use a different method list.
4. **`show clock` was removed from the test.** On 12.2 it is not an IOS *exec* command — a
   healthy session answered `% Invalid input` and the test reported it as a failed step. The test
   now runs the adapter's own commands: `show version`, then the port-table command
   (`show interfaces status`). `Adapter.commands.probeCommand` exists for a vendor that wants a
   cheaper first command.

**Test fixture:** `tests/support/mock-telnet-server.cjs` gained `authStallMs` — the device greets
late, in order, exactly as it does while it waits for a server. It is injected into the
connection handler before use (a first attempt referenced it before initialisation and broke
every test in the file, which is why the declaration sits with the per-connection state).

Baseline: `npm test` **355 tests, 354 pass, 0 fail, 1 skipped**; HTTP 3/3; `tsc`,
`theme:build` clean. Fixture-tested only — no hardware.

**Still on the operator's side:** the switch will not check the local account while the method
list names a `group tacacs+` first. Either that server answers, or the method list/`login local`
changes. No client can do it for them.

## 6v. No SNMP on a console read, and a step-by-step connection test (1.1.8, twelfth review)

Reported: "telnet still fails", and "can it not be read over telnet without SNMP?"

**The SNMP dependency is gone from a read.** `probe()` merged three sources for IP-per-port and,
whenever the console returned no ARP pairs, fell back to `ipBindings.resolveQuietly()` — an SNMP
walk. With a community stored, that walk ran on every such read, so a switch read only over
telnet could genuinely depend on port 161. Now:

- the stored `ip_method` decides: `arp` (or no row at all) means the console's own `show ip arp`
  is the only source, and nothing is sent to 161;
- `snmp` means the operator asked for the SNMP walk, and only then does it run;
- the read reports `addresses.method` so the page can say where the addresses came from.

Test: `tests/switch-manager.test.cjs` **48** (new: with a community *stored* and the ARP method
chosen, a read reports `method: arp`, two addresses, and no SNMP complaint — the fixture has no
agent at all).

**A connection test that names the failing step.** `POST /api/v1/switch-manager/switches/:id/test`
(`testConnection()` in `switch-manager.service.ts`) walks the same path a read walks:

1. reach the device and log in (telnet or SSH, the stored protocol);
2. privileged mode — from the session's own `privilege` record, never a second `enable` attempt;
3. `show clock` — proves the device answers commands at all;
4. `show version` — proves the adapter can identify it;
5. `show interfaces status` — proves the port table can be read.

Each step reports `ok`, the device's own words and its duration; the first failure stops the
walk and becomes the summary sentence. It writes nothing to the device and needs no SNMP. The
Settings tab shows it as *Test connection*, and the outcome is recorded in `switch_operations`.
Test: `tests/switch-manager-http.integration.test.cjs` (the route returns five steps, all green
against the fixture, with `show version` in the detail).

Baseline: `npm test` **353 tests, 352 pass, 0 fail, 1 skipped**; HTTP 3/3; `tsc`, `theme:build`
clean. Fixture-tested only — no hardware.

## 6w. Telnet transport, and the withdrawn camera-MAC work (1.1.8, eleventh review)

**Withdrawn:** the previous round read each camera's MAC at the NVR check (migration 0020,
`fetchChannelIdentity`, the MAC join in `SwitchIpBindingsService`, the "write this IP" button).
The operator asked for NVR checks to stay as they were — check the cameras and show them — so
that work was reverted in full (commit reverting `72a2055`). A reverted feature must not leave
half a schema behind: the migration file, the `mac`/`serial` columns in the upsert, the probe
`identity` field and the UI labels are all gone. If it is ever wanted again, re-read the report
and start from the parse layer, not from the migration.

**Telnet has no exec channel.** Reported: on a telnet connection, *Command transport* still
offered "SSH exec channel". Two problems, one visible and one functional:

1. The dropdown is meaningless for telnet. `theme/src/views/switch-details-view.tsx` now shows a
   sentence in its place when `protocol === 'telnet'`, and saves `execMode: 'shell'` for that
   transport so a stale `exec` cannot be stored again.
2. A stored `exec` used to reach the runner. `openDeviceRunner()` (`device-session.ts`) probed
   `session.exec('')` for 8 s on a channel that is really an interactive shell. The telnet
   session now reports `transport: 'telnet'` (typed on `TelnetSession`), the runner returns the
   shell path immediately when it sees that, and `credentialsFor()` reports `execMode: 'shell'`
   for telnet so the setting, the read and the settings page agree.

Test: `tests/telnet-transport.test.cjs` **15** (new: a telnet session opened with a stored
`exec` is driven over its shell, in under 5 seconds, and runs `show version`). The auth message
now names `secret 0` and `login local`, asserted in the same file.

Baseline: `npm test` **352 tests, 351 pass, 0 fail, 1 skipped**; HTTP 3/3; `tsc`, `theme:build`
clean. Fixture-tested only — no hardware.

## 6x. Round of one report with a real configuration (1.1.8, tenth review)

The operator supplied `show running-config` from the switch that would not read. It settles two
questions that no amount of guessing had:

```
version 12.2
aaa authentication login telnet group tacacs+ local
line vty 0 4
 login authentication telnet
 transport input telnet
username ayoubi privilege 15 secret 5 …
```

1. **`show mac address-table` does not exist on 12.2.** It arrived in 12.2(25)SE; that release
   only knows `show mac-address-table`. The read sent the modern name, got
   `% Invalid input detected at '^' marker.`, and `commandFailed()` turned that into "no MAC
   entries" — silently. That is the direct reason no port ever had an address.
   Fix: `Adapter.commands` accepts `macTableAlternatives` / `arpTableAlternatives` /
   `vlanAlternatives`; `runFirstAccepted()` (exported from `adapters.ts`) runs the candidates in
   order and keeps the first that is not refused. The read records `macCommand`, and a total
   refusal produces `macNote`, which `describeProbe` prints. Temp: `ciscoIos` declares
   `macTableAlternatives: ['show mac-address-table']`.

2. **`group tacacs+ local` makes the local password second in line.** Every telnet login goes
   to the TACACS+ host first; if it is unreachable the login stalls (no prompt at all) or is
   refused, and the stored password is never consulted. The SSH fallback in `withSession` is
   kept, and its log line now names the authentication-server possibility when the device's
   message suggests it. `telnet.client.ts` also reports *which step* it was in when the device
   went silent (`silentReason()`), with the `aaa authentication login … group tacacs+` hint.

   **Still not fixable in software, and must be told to the operator:** if the vty's method
   list is `group tacacs+` with no reachable server and no working `local` fallback, no client
   can log in — the switch is refusing before it looks at the password. The remedies are on the
   device: make `192.168.14.21` reachable, or set the vty to `login local`, or reorder to
   `aaa authentication login telnet local group tacacs+`.

Tests: `tests/telnet-transport.test.cjs` **14** (new: the 12.2 fixture with
`legacyMacTable: true` proves `show mac-address-table` is the name that works and that its
output parses); `tests/switch-manager.test.cjs` **47** (new: a refused candidate list returns
null, an accepted one names its command).

Baseline: `npm test` **351 tests, 350 pass, 0 fail, 1 skipped**; HTTP 3/3; `tsc`,
`theme:build` clean.

## 7. Remaining work and release gates

Prioritize by user value, safety and release risk. Complete as much as possible on `develop` before publishing the next prerelease.

### P0 — Fix dashboard API throttling and monitoring load — DONE IN SOURCE, AUTOMATED-TESTED
- [x] Batched single dashboard endpoint, one refresh at a time, incremental history, friendly 429 backoff with jitter.
- [x] Shared bounded probe queue with per-device de-duplication across manual and both scheduled runs; error backoff; cleanup; metrics.
- [x] Preserved 1–60 second independent schedules and 1–30 day retention.
- [x] Request-volume, overlap, concurrency, backoff and dashboard regression tests added and passing.
- [ ] Real Windows validation on a 4-branch/16-till baseline and 100–500 device load, including orphan-process checks. (Requires the user's workstation.)
- [x] Dashboard refresh never triggers ICMP (asserted by test).

### P1 — Complete functional pages and integrations
- Diagnostics page converted from demo checklist to live service/database health (done in 0.6.15). Remaining demo/preview pages below still carry explicit DEMO/PREVIEW/SAFE badges and must not be described as complete.
- Audit every navigation destination and identify demo/mock-only workflows.
- Convert high-value pages to persisted API workflows where feasible; label remaining demonstrative capabilities accurately.
- Complete monitoring UX, branch status freshness, empty/error states and history performance.
- Implement SNMP metrics only with explicit scope, supported device models, authentication and tests.
- Hikvision NVR/camera inventory integration remains future work; validate supported models/API and credential storage before implementation.
- Windows endpoint Agent and controlled deployment remain future work; use the approved .NET Windows Service agent design and least privilege.
- Discovery remains out of scope unless user explicitly changes the requirement.

### P2 — Security and production readiness
- Durable API-wide abuse/rate-limit design (current global throttler is process-local).
- Complete DTO/input validation, authorization and security regression coverage.
- HTTPS certificate provisioning/renewal, LAN binding gate, Origin/CSRF and restrictive Windows Firewall rules.
- Service identity and ProgramData ACL hardening.
- Real workstation acceptance for clean install, upgrade, rollback, Windows reboot/service recovery, backup restore, legacy import reconciliation and uninstall preservation.
- Keep loopback-only until all LAN gates pass.

### P3 — UI/quality and operational readiness
- Visual acceptance of all seven themes across desktop, compact laptop, tablet and narrow viewport.
- Keyboard-only navigation, focus, reduced-motion and overflow checks.
- Accessibility and performance review.
- Structured diagnostics/logging and operational metrics.
- Update/installer recovery tests and delta update acceptance on a real workstation.
- Remove or clearly label stale demo data/features; do not misrepresent unfinished pages.

### Release gate for next Develop version
- Read current `develop` HEAD, PR #1 and latest CI/release state before work.
- Implement and test P0 first; then complete other safe, high-value items.
- Run frontend type-check/build, backend build, unit tests, HTTP integration tests, security tests and both Windows validation workflows.
- Fix failures rather than bypassing/skipping tests.
- Update CHANGELOG, README, ROADMAP, architecture and this handoff.
- Trigger/publish the next Develop prerelease using the repository's existing workflow. Verify tag points to the exact final `develop` SHA and that installer, delta/payload and checksums are uploaded and downloadable.
- Do not merge PR #1 or promote to beta/main.

## 8. Required agent start procedure

1. Read this file and the linked authoritative documents.
2. Inspect current `develop` HEAD and confirm it is the active branch. Inspect branch list and ensure no extra branch is created.
3. Inspect PR #1; it must remain open, base `beta`, head `develop`, and unmerged.
4. Inspect the latest releases and workflow runs. Do not assume the snapshot release is still latest.
5. Inspect current dashboard polling code, API throttle configuration, monitoring scheduler/probe service and tests. Confirm the 429 root cause with code and, if available, runtime evidence.
6. Work directly on `develop`; no branch creation under any circumstances.
7. Complete the P0 remediation and continue through the remaining roadmap as far as practical.
8. Commit coherent changes with normal fast-forward updates only. Re-fetch HEAD immediately before ref update and require expected SHA to match.
9. Run all relevant tests and CI. Never claim a test passed unless its run is successful.
10. Publish a new Develop prerelease installer after successful validation and verify its assets.
11. Report: summary, exact commit SHA, CI run IDs/status, tag/release URL, direct installer URL, tests, known remaining work and any real-workstation acceptance still needed.

---
**Do not stop after writing a plan. Start implementation immediately and continue until the next validated Develop release is published, unless a genuinely high-risk or irreversible decision blocks progress.**

# Project Handoff — HyperFamily Infrastructure Management

> **Purpose:** This is the durable handoff document for the next coding agent. Read it together with [the master specification](MASTER_SPECIFICATION.md), [the authoritative implementation prompt](IMPLEMENTATION_PROMPT.md), [architecture](ARCHITECTURE.md), [engineering rules](RULES.md), and [roadmap](ROADMAP.md). Update this file whenever implementation status, release state, decisions, or blockers change.
>
> **Status snapshot:** 2026-12-01. Active branch: `develop`. Last verified HEAD when this document was prepared: `e230a72ac8bfea047c72eb54ce4055fe410ad59d`. Current published develop release: `0.6.14-develop.46637750576`.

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

### CI evidence recorded for the current code baseline

Four CI runs were reported successful for commit `e230a72ac8bfea047c72eb54ce4055fe410ad59d`:
- `46637755232`
- `46637755022`
- `46637750576`
- `46637750509`

These included Web Application Validation and Windows Service Validation on pull-request and push events. Re-check the latest workflow state before the next release.

### Current Develop release

- Version/tag: `0.6.14-develop.46637750576`
- Release: https://github.com/aliajeli/hyperfamily-infrastructure-management/releases/tag/0.6.14-develop.46637750576
- Installer: https://github.com/aliajeli/hyperfamily-infrastructure-management/releases/download/0.6.14-develop.46637750576/HyperFamily-Infrastructure-Setup-x64.exe
- Installer asset was listed as uploaded; size 54,322,181 bytes.
- The release points to commit `e230a72ac8bfea047c72eb54ce4055fe410ad59d`.
- PR #1 was verified open, not merged, base `beta`, head `develop`, at the time this document was prepared.
- Before using any of these values as current, verify GitHub again. The release is the previous baseline; the requested next release must have a new successful build and uploaded installer.

## 6. Current reported issue: dashboard shows ThrottlerException

### User-visible symptom

The user reports that the dashboard home page displays this error near the top:

`ApiError: ThrottlerException: Too Many Requests`

The user suspects it is related to connectivity checks/Ping. This is plausible, but the code evidence points first to excessive **dashboard API polling**, not necessarily excessive ICMP subprocesses.

### Evidence in current source

In `src/App.tsx`, the dashboard's monitoring component currently:
- Runs an initial `load()` that calls `latest()`, `schedule()`, `routerSchedule()`, `historyRetention()`, then loads full router history for every registered router.
- Has a separate effect that can also load full history for every router when device IDs or retention change.
- Starts a polling effect every **1,000 ms**.
- Each poll calls `api.monitoring.latest()` and then makes one `api.monitoring.routerHistory()` request per registered router, in parallel via `Promise.all`, using the `after` timestamp for incremental history.
- A separate selected-router effect also fetches the selected router's full history when selection/retention changes.
- The polling effect depends on selected router, retention and device list, so it is recreated when these dependencies change.
- An `inFlight` flag prevents overlapping calls within that one polling effect, but it does not deduplicate calls made by the initial load, the history-loading effects, manual refresh, or other dashboard components.

In `backend/src/app.module.ts`, NestJS global throttling is configured as:
- `ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }])`
- A global `ThrottlerGuard` is registered using `APP_GUARD`.

Thus the global ceiling is 60 API requests per 60 seconds per throttler identity/key (verify the installed NestJS Throttler behavior and tracker implementation before changing it). The polling strategy can exceed this rapidly: approximately one `latest` request plus one history request per router each second, before initial loads, settings, other tabs/components or user actions. For example, with four routers this is roughly five API calls per second (about 300/minute) from one active dashboard poller alone. This makes the visible 429/ThrottlerException highly consistent with the dashboard polling design.

Backend ICMP execution is separately bounded:
- `checkRegisteredDevices()` rejects a manual batch over 25 devices.
- It runs probe subprocesses in batches of five using `Promise.all` within each batch.
- Scheduled runs have per-scheduler overlap flags and process inventory in batches of 25.
- Each probe currently has a 2.5-second outer timeout.
- The browser polling loop reads stored latest/history data; it does **not** itself invoke the ICMP check endpoint. Actual probes are triggered by the Windows Service scheduler or explicit manual check actions.

Therefore do not assume the API 429 means the Ping process is spawning too many probes. The immediate likely cause is excessive GET requests from the dashboard. Verify using browser DevTools Network and server logs.

### Required corrective design

Do not simply remove or globally raise the rate limit. Keep abuse protection effective and make the dashboard efficient.

1. Replace per-router, per-second HTTP polling with a single bounded dashboard data endpoint, or an equivalent batched API response containing latest results, schedule state and router-history deltas for all relevant routers.
2. Keep the client refresh interval configurable or conservatively defaulted (suggested initial 5–10 seconds for display refresh); this is separate from the actual router probe interval configured from 1–60 seconds. Do not silently change the user-configured ICMP interval.
3. Ensure only one dashboard refresh operation exists at a time across initial load, periodic poll, manual refresh and branch selection. Use cancellation/cleanup and request de-duplication where appropriate.
4. Do not fetch full history repeatedly. Fetch full history only on first load, retention change or explicit branch detail open; use incremental `after` queries for subsequent updates, ideally batched.
5. When the dashboard is not visible/active, pause or slow display polling. When a branch card is collapsed, do not fetch a separate full history solely for that collapsed card if the dashboard endpoint can return a bounded sparkline/history summary.
6. Implement bounded concurrency and a small inter-request pacing policy for any remaining per-device calls. Do not create a request storm by parallelizing all routers.
7. Handle HTTP 429 gracefully: respect `Retry-After` if present; otherwise use exponential backoff with jitter and a cap; avoid showing a raw stack/API error at the top of the dashboard. Show a concise stale-data/temporarily-throttled status and retry later.
8. Keep global throttling. Review the API throttle design and consider route-specific budgets only after request volume is corrected and tests demonstrate a legitimate need. Do not disable throttling.
9. Add tests for multi-router request volume, overlapping refresh suppression, initial-load/poll deduplication, 429 backoff, visibility behavior, history delta correctness and dashboard operation under the default throttle.
10. Measure request count per minute and CPU/process count on a representative dataset of 100–500 devices. Ensure display polling never launches Ping subprocesses.

### Ping load optimization requirements

Keep actual ICMP checks separate from UI refresh. Review whether the two independent schedulers can run concurrently against the same targets, and ensure a device cannot be probed by two runs at once (including manual and scheduled checks). Prefer a shared bounded probe queue with:
- configurable global maximum concurrent probes (start conservatively, e.g. 3–5);
- per-device in-flight de-duplication;
- a minimum start spacing/rate limit for probe launches;
- batches/queues that do not start all targets simultaneously;
- no catch-up burst when a run takes longer than its interval;
- adaptive backoff for repeated timeouts/errors and no-reply results, while preserving the operator's configured base interval;
- bounded child-process lifetime, guaranteed cleanup and no orphan ping.exe processes;
- no unnecessary persistence/audit writes when the result has not materially changed, if audit semantics permit it;
- metrics for active probes, queued probes, duration, skipped overlap and errors.

Do not adopt a one-second ping timeout or arbitrary 200 ms launch interval without measuring Windows behavior and network latency. Treat such values as tuning candidates, not fixed requirements. A configured 1-second schedule is a target cadence, not a promise that an entire fleet of 500 devices can complete one probe cycle every second. Expose actual last/next execution and skipped/overrun status clearly.

## 7. Remaining work and release gates

Prioritize by user value, safety and release risk. Complete as much as possible on `develop` before publishing the next prerelease.

### P0 — Fix dashboard API throttling and monitoring load
- Implement the dashboard request consolidation/deduplication/backoff design above.
- Review scheduler/manual probe overlap across router and non-router schedules.
- Keep the 1–60 second independent schedule settings and 1–30 day history retention.
- Add request-volume and probe-concurrency tests.
- Validate on 4 branches/16 tills baseline and scale tests/simulations for 100–500 devices.
- Do not let a dashboard refresh trigger ICMP.

### P1 — Complete functional pages and integrations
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

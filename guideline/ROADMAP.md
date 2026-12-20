# Delivery Roadmap

| Phase | Scope | Status |
|---|---|---|
| 1A | SQLite schema and persistent inventory foundation | IMPLEMENTED |
| 1B | NestJS API, authentication and service-owned SQLite | IMPLEMENTED FOUNDATION; persistent bootstrap/login throttling added; broader security acceptance remains |
| 1C | Browser authentication and inventory API cutover | IMPLEMENTED for branches, devices and manual switch ports |
| 1D | Same-origin static hosting and Windows Service lifecycle | IMPLEMENTED FOUNDATION; CI verifies install, rollback, child-process recovery, graceful stop and restart |
| 1E | Legacy database backup/import/reconciliation | IMPLEMENTED FOUNDATION; automated migration tests pass; workstation reconciliation acceptance pending |
| 1F | Version-managed host-local web installer and operational data protection | IMPLEMENTED FOUNDATION; Windows CI staging/activation/rollback smoke passed; daily/manual verified backup added; restore acceptance remains |
| 1G | HTTPS, LAN access and security acceptance | TODO |
| 2A | Manual ICMP reachability for registered IPv4 inventory | IMPLEMENTED FOUNDATION; workstation/network acceptance pending |
| 2B | Scheduled ICMP monitoring | IMPLEMENTED FOUNDATION; scheduling, persistence and audit are automated; workstation acceptance pending |
| 2C | Branch connectivity dashboard and router history | IMPLEMENTED FOUNDATION; collapsed-card router sparklines, expanded branch timeline, router-only continuous scheduler, independent 1–60 second router/non-router schedules and 1–30 day history retention added; visual and Windows acceptance pending |
| 2D | Dashboard request consolidation and shared probe queue | IMPLEMENTED FOUNDATION; single batched dashboard endpoint, incremental history, 429 backoff, bounded shared probe queue with per-device de-duplication, probe metrics and live system status added; automated regression tests pass, Windows load acceptance pending |
| 2E | Dashboard layout, branch pages and full-page editors | IMPLEMENTED FOUNDATION; fixed three-row dashboard (4x25% statistics, probe+policy side by side, branch panel fitting eight cards without page scroll), dedicated branch page with ping-latency charts and tabs, full-page branch/device editors; automated chart tests pass, visual and Windows acceptance pending |
| 2C | SNMP metrics and approved device integrations | IMPLEMENTED FOUNDATION for Cisco IOS-XE SNMPv3 authPriv / SNMPv2c; IF-MIB/IF-X-MIB interface snapshots, encrypted per-switch credentials and opt-in per-switch scheduled polling (30–3600 seconds) added; trend UI and physical-switch acceptance remain |
| 3 | Windows Agent and deployment | IMPLEMENTED FOUNDATION; central enrollment/heartbeat/request API with tests, Settings → Agents console, .NET Windows Service agent (automatic startup, DPAPI-protected identity and GIG/OKCS account configuration, whitelisted request handling) compiled in Windows CI; live domain/client rollout and deployment automation remain |

## Browser UI and interaction design

The browser workspace has a shared semantic-token design system and seven persistent palettes: HyperFamily Light, HyperFamily Dark, Midnight Blue, Graphite, Ocean, Emerald and Sandstone. The original HyperFamily teal/navy palette remains the default. The responsive shell uses a fixed-height sidebar with no sidebar scrollbar; compact-height breakpoints reduce nonessential decoration while keeping all 13 destinations reachable. The workspace includes modern page, card, dialog and toast motion, keyboard-visible focus, tactile interaction feedback and reduced-motion handling. Tables, forms, dialogs, settings and secondary workspaces use the shared token layer.

Status: IMPLEMENTED FOUNDATION. Remaining acceptance: visual review at desktop, compact-height laptop, tablet and narrow browser widths; verify every page in all seven themes; verify no clipped navigation or horizontal overflow; test keyboard-only navigation and reduced-motion settings. Do not mark visual acceptance complete based on compilation alone.

## Current implementation

The backend includes NestJS, service-owned SQLite, WAL/foreign-key setup, migrations, authentication, session revocation and authenticated inventory endpoints. Branch, device and manual switch-port workflows use the typed browser API client. Mutations write audit records transactionally. Backend tests cover auth, origin checks, inventory CRUD and transactional behavior.

The .NET 8 Windows Service supervises the Node backend, serves the staged browser assets on loopback and stores SQLite under ProgramData. Windows CI validates clean install from an immutable release directory, rejects a deliberately broken candidate, restores the previous executable path and active-release metadata, confirms backend/database health and browser assets, and uninstalls without deleting ProgramData. It additionally terminates the child Node process and verifies automatic restart and health recovery, checks the service Automatic startup setting, confirms graceful stop terminates the child, then restarts the service and verifies health again.

The versioned installer copies a payload to a unique staging directory, validates required files, promotes it by same-volume rename to releases/<version>, and invokes the service installer. Existing version directories are never overwritten. SCM's service executable path is the source of truth; active-release.json is informational and updated atomically after health acceptance. Failed candidate directories are retained for diagnosis. Automatic release pruning is not enabled.

This is not a production installer or production-ready deployment. A real Windows reboot test, backup/restore, durable API-wide rate limiting (the generic global throttle remains process-local), real-workstation legacy data reconciliation, offline backup restore acceptance, HTTPS/LAN/Firewall acceptance and service identity/ACL hardening remain open. Monitoring, jobs, topology, notifications and some settings remain demonstrative. Electron sources/database remain solely for compatibility/migration; they are not a supported runtime or delivery format.

## Browser-only delivery sequence

1. Web-only guardrails: no CI workflow may build Electron installers.
2. Backend hardening: durable abuse controls, DTO validation, authorization and expanded security tests.
3. Single-origin web host: stage Vite production assets beside NestJS and serve the browser entry point and API from one loopback origin.
4. Windows Service lifecycle: verify install, automatic startup, graceful stop, child-process recovery, restart and Windows reboot. Keep loopback-only.
5. Version-managed deployment: stage immutable releases, validate payload before activation, switch the service to the candidate release, verify health, and restore the previous release on failure. Retain the last known-good release.
6. Legacy data migration: create a consistent source backup, validate integrity/schema, import branches/devices/manual ports/audit history transactionally, verify counts and foreign keys, and retain the original database. The explicit import utility and automated tests are implemented; real workstation reconciliation remains pending.
7. LAN security gate: TLS certificate provisioning/renewal, secure cookies, durable rate limits, origin/CSRF validation and restrictive Firewall rules; test from a second LAN client.
8. Operational UI completion: replace mock pages with service-backed functionality or keep clearly labelled as demo/unavailable.
9. Windows web installer: clean install, upgrade, rollback, reboot/recovery, backup/restore and uninstall-preservation tests.
10. Beta release: publish browser-only installer and release notes only after host-local acceptance; enable LAN beta only after security acceptance.

## Release gates

A phase is DONE only after implementation, automated tests, documentation and relevant Windows acceptance evidence pass. A successful compile alone does not make a phase complete. Do not label production-ready until service lifecycle, static hosting, data migration, installer and security gates pass.

## API request validation increment

Authenticated mutation endpoints now parse request bodies as strict JSON objects. Arrays, null/primitives, missing required string fields and unrecognized properties are rejected with HTTP 400 before reaching inventory/authentication business logic. This is intentionally implemented without adding runtime validation dependencies; domain-specific range, enum, identifier and length checks remain in the services. HTTP integration tests cover malformed shapes, unknown fields and incorrect required-field types.

## Next active milestone

Complete browser visual acceptance across all seven themes and supported viewport sizes, then add automated backup/restore validation and perform a real reboot/recovery acceptance run on a disposable Windows host. Keep the listener loopback-only. Do not spend further effort on Electron packaging.


## Legacy SQLite migration increment

An explicit Node.js migration utility is included in the Windows payload. It takes an online SQLite backup from a read-only source connection, validates source and backup integrity, verifies table/column compatibility, and imports branches, devices, manual switch ports and audit history in a single target transaction. It refuses a non-empty inventory target, checks imported row counts and foreign keys, and writes an idempotency marker. The original source file is never written to or deleted. Authentication accounts and sessions are intentionally excluded; the operator creates a fresh browser administrator. Automated tests cover import, backup creation, source preservation, idempotency, same-file rejection and non-empty-target rejection.

Status: IMPLEMENTED FOUNDATION. Remaining: operator-run import on a disposable Windows workstation, reconciliation against source counts and representative records, and a tested backup/restore procedure before production use.


## Incremental updater and install-state recovery

The updater now prefers a SHA-256-verified delta archive when the workstation version exactly matches the release's declared base version. Delta archives contain only changed/new files and a manifest of removed files; the helper assembles a complete immutable release from the current version plus the verified delta. If the base version differs or delta metadata is unavailable, the updater uses the full payload. A PowerShell update helper is registered as an on-demand Windows Task Scheduler task running as LocalSystem, outside the Windows Service/Node process tree. The helper writes durable install phases and errors to the shared status file, then removes its task registration. The API reconciles persisted state after Windows Service restarts, detects interrupted downloads and stale helper PIDs, and avoids permanently blocking future operations. The browser displays installation phases and failure details. Automated selection/recovery tests and Windows CI delta-generation validation are included; real workstation upgrade acceptance remains pending. A 30-second startup grace prevents the API from treating the helper as dead before Windows has assigned its process ID; expired startup attempts still transition to a retryable error. Regression tests cover both sides of this timing boundary.


### Updater helper diagnostics increment

The detached PowerShell helper now writes structured, timestamped phase and exception events to a per-release log under ProgramData, with one rotated backup after the log exceeds 5 MiB. The Windows Service captures helper stdout/stderr and records launch, spawn failure, PID, executable path, process exit code and signal. If the helper exits before publishing a terminal status, the API records a retryable failure; a specific failure already written by the helper is preserved rather than replaced by a generic recovery message. Logs contain operational metadata and exception details, not command-line arguments or credentials. Automated tests cover exit-code recovery and preservation of helper-reported terminal states. Real workstation validation is still required.


### Updater log hardening increment

The Windows Service now redacts common credential patterns from captured helper output and applies a 5 MiB active-log limit with a single rotated backup. Output is buffered by line to avoid splitting ordinary secret-bearing values across stream chunks, and oversized unterminated lines are truncated. PowerShell helper messages and exception details are redacted and capped before being written to the helper log or update status. Diagnostic logging is best-effort and must not interrupt the update lifecycle. Regression tests cover credential redaction and bounded rotation. This is defense-in-depth, not a guarantee that every proprietary or application-specific secret format is recognized; real workstation validation remains required.


## Persistent authentication throttling increment

The bootstrap and login endpoints now enforce separate SQLite-backed fixed-window limits per socket source address: five login attempts per 15 minutes and five bootstrap attempts per hour. The persisted bucket identifier is a SHA-256 digest of the route scope and normalized socket address; raw addresses are not written to the database, and forwarded headers are not trusted. Expired buckets are pruned during authentication attempts. The new additive migration is applied to existing databases without rebuilding inventory tables. Tests verify upgrade from the 0001 schema, existing-record preservation, restart persistence, endpoint/source isolation and window expiry.

Status: IMPLEMENTED FOUNDATION. The generic API-wide NestJS throttle remains process-local. Do not enable LAN binding until the broader abuse-control design, HTTPS, Origin/CSRF, Firewall and second-client acceptance gates have passed.


## Operational database backup increment

The service now creates a consistent SQLite online backup automatically when no snapshot exists, then checks every 15 minutes whether the daily 02:00 workstation-local snapshot is due. It stores snapshots outside immutable releases under the ProgramData infrastructure directory and retains the 30 newest valid backups. Every snapshot is opened read-only and checked with SQLite integrity and foreign-key checks before a SHA-256 manifest is committed. The authenticated Settings UI supports manual backup creation, inventory-count visibility, listing and download; the service rechecks file size and SHA-256 before every download. A failed or modified backup is not offered for download.

Status: IMPLEMENTED FOUNDATION. Browser restore is deliberately unavailable. Offline restore, database replacement/recovery, post-restore health and data-count reconciliation must be tested on a disposable Windows workstation before production use.


## Read-only backup inspection increment

The Settings workspace now exposes an authenticated preview action for each retained SQLite snapshot. The service revalidates the manifest hash, SQLite integrity and foreign keys, schema version and inventory counts before opening the file read-only. It returns explicit branch, device and switch-port records through fixed queries; each table is capped at 100 rows and reports truncation. No arbitrary SQL, import or restore operation is exposed.

Status: IMPLEMENTED FOUNDATION. Automated unit and HTTP tests cover preview contents, authentication, immutable point-in-time data and tamper rejection. Full offline restore and real Windows workstation recovery acceptance remain open.


## Offline backup recovery rehearsal increment

A command-line recovery rehearsal utility verifies the snapshot manifest, file size and SHA-256, copies the database into an isolated temporary workspace, reopens it, checks SQLite integrity and foreign keys, applies any pending application migrations to the copy, and confirms that inventory counts remain unchanged. It never writes to the original snapshot or the live database. The default run removes its temporary recovered copy; an explicit keep option retains it for inspection.

Status: IMPLEMENTED FOUNDATION. Automated tests prove successful isolated recovery validation and rejection of a modified snapshot without changing the live database. This does not replace an actual Windows Service stop/restore/restart drill. Real workstation recovery acceptance remains mandatory.


## Scheduled ICMP monitoring (0.6.9)
- Add an opt-in persistent scheduler with a configurable 5–1440 minute interval.
- Check only registered management IPv4 addresses; process inventory in groups of at most 25 and concurrent probes in groups of five.
- Persist the schedule, next/last execution and latest error; audit operator changes and system probes.
- Scheduled monitoring is disabled by default and remains local/read-only. SNMP and device integrations remain separate roadmap items.


### Scheduled monitoring reliability follow-up (0.6.10)

The next scheduled execution is now calculated from the completion time of the current run. If an operator changes the interval while a run is in progress, the new interval is used; if the operator disables scheduling, completion does not re-enable it. Failed attempts also receive a completion timestamp, bounded error detail and a retry time based on the current schedule. Automated regression tests cover interval changes and disable-during-run behavior.
\n\n## Branch connectivity and router history (0.6.12)\n\nThe dashboard presents selectable branch connectivity cards with latest ICMP results for registered routers and checkout/POS devices. Selecting a branch opens a larger router reachability timeline and a current-status list for all equipment. Only routers receive historical samples; other devices retain latest-result status only. Router history retention is configurable to 7, 30, 90, 180 or 365 days and persists in SQLite. Dashboard result data refreshes every 30 seconds; actual probes continue to follow the opt-in scheduled monitoring policy or an explicit branch check. Page refresh does not trigger network probes.\n\nStatus: IMPLEMENTED FOUNDATION. Validate chart and drill-down on a Windows workstation with real router/POS inventory. Keep scheduled monitoring opt-in and the listener loopback-only.\n

## Continuous router monitoring and branch trends (0.6.13)

- A separate persistent router scheduler runs in the Windows Service, enabled by default with a 60-second interval configurable from 30 seconds to one hour in Settings.
- Only registered router records with valid management IPv4 addresses are probed. Non-router devices are excluded from this continuous scheduler.
- Runs are overlap-protected, processed in batches of 25 with at most five concurrent probes, and persist last/next-run state, bounded errors and audit events.
- Collapsed branch cards display a compact sparkline from real router history; selecting a card opens the larger timeline and current equipment status.
- Existing opt-in all-device scheduled ICMP checks remain a separate feature. Listener remains loopback-only.

Status: IMPLEMENTED IN SOURCE; automated CI and Windows workstation acceptance required before treating the increment as validated.


## Dashboard throttle fix and probe-queue increment (0.6.15)

The reported dashboard `ThrottlerException: Too Many Requests` is fixed at the request level rather than by relaxing security. The previous overview polled `latest` every second and fetched full router history per router, plus initial/full-history effects; with four routers that is roughly five requests per second against a 60 requests/minute global limit.

Implemented in this increment:
- One authenticated batched read, `GET /api/v1/monitoring/dashboard`, per 8-second refresh cycle, returning latest results, both schedules, retention, bounded per-router history and probe metrics.
- Incremental history with an `after` cursor, client-side de-duplication by sample id and a bounded 2,000-sample window per router.
- Exponential backoff with jitter for `429`, honoring `Retry-After` and capped at 60 seconds; the UI keeps the last known data and shows a friendly rate-limited status instead of a raw API error.
- The global throttler remains enabled at 60 requests/60 seconds, with a regression test proving a request flood is still rejected.
- Dashboard refresh never triggers ICMP probes.
- A shared backend probe queue for manual and both scheduled runs: five concurrent probes, bounded 250-entry wait list, per-device in-flight de-duplication, 5–60 second exponential error backoff, guaranteed slot release, child-process cleanup on shutdown and probe metrics.
- `GET /api/v1/system/status` plus a live Diagnostics page (SQLite integrity, foreign keys, WAL, query latency, page usage, migrations, record counts, latest verified backup).

Status: IMPLEMENTED IN SOURCE AND AUTOMATED-TESTED on Linux CI (84 unit tests with 1 intentional skip, 2 HTTP integration tests, frontend type-check/build). Real Windows workstation acceptance for 100–500 device probe load, multi-branch dashboard load and installer/upgrade/rollback remains required.


 
## Switch Manager and Terminal reliability increment

The active switch-management scope is Cisco IOS-XE only. Legacy vendor strings are normalized to this adapter; the production adapter registry exposes no HPE, Aruba or MikroTik command set, and unknown banners remain read-only. Structured port operations validate and build commands server-side, are initiated from the switch workflow without a separate user-facing Preview screen, and verify the resulting device state.

Terminal input is queued while a WebSocket is connecting, multi-line snippet sends preserve order, reconnect uses bounded exponential backoff with jitter, and interactive input is paused while a structured operation owns the borrowed switch session. A per-user active-session cap is enforced. One-line terminal input values are not copied into Audit JSON. SSH host-key TOFU pinning and mismatch rejection are retained.

Port snapshots include IOS-XE access/trunk mode, access/native/allowed/voice VLAN fields and err-disabled state/reason when the switch supplies it. Remaining physical acceptance includes live IOS-XE models/firmware, SNMP credentials, counter wrap behavior, stack/port-channel variants and visual review on a real workstation.


## Cisco IOS-XE per-port topology and power observability (1.1.10)

The Switch Manager read now attempts additional read-only IOS-XE commands independently: EtherChannel summary, spanning-tree state/role, PoE power inline, port-security summary, CDP neighbors detail and LLDP neighbors detail. Parsed values are normalized to the port names in the primary interface table and stored in additive columns. A command rejected by a particular model does not erase the last successful optional observation; an accepted empty table clears stale values. Parser fixtures cover EtherChannel members, multi-VLAN STP, PoE wattage, port-security and CDP/LLDP records.

Physical model/firmware acceptance and visual review remain pending. Parser fixtures are not evidence from a live switch.

## Integrated development plan — 2026-12-19

This plan supersedes the earlier "Next active milestone" ordering above. It reflects the current repository implementation and the explicit product scope: browser-only Windows-hosted application, Cisco IOS-XE switches, registered MikroTik routers through RouterOS API, configured Hikvision NVRs through ISAPI, and an optional Windows endpoint agent. Work remains on `develop`; each release candidate must pass the Web and Windows validation workflows.

### Phase plan and acceptance criteria

| Phase | Weight | Current progress | Scope and exit criteria |
|---|---:|---:|---|
| 0. Baseline and scope audit | 5% | 100% | Reconcile repository, architecture, existing APIs, UI routes, tests and release workflows. Keep Cisco IOS-XE as the only switch platform. |
| 1. Cisco IOS-XE adapter consolidation | 10% | 100% | Remove unused HPE/Aruba/MikroTik switch adapters and RouterOS switch auto-detection; keep a clearly labelled read-only fallback for unrecognized banners; pass adapter, backend and Windows CI tests. Then confirm behavior against a physical IOS-XE switch. |
| 2. Switch Manager and Terminal reliability | 20% | 100% | Complete command/session lifecycle, multi-line execution, interactive Telnet login, enable-mode handling, command/input serialization, session limits, output redaction, reconnect/replay, and reliable operation feedback. Acceptance includes regression tests and a physical Cisco SSH/Telnet session. |
| 3. Inventory and device integrations | 15% | 85% | Registered-device workflows, RouterOS API, Hikvision ISAPI and Windows Agent protocol are implemented; regression suites and both CI workflows pass on `8700e1b`. Remaining acceptance is live MikroTik/NVR validation and endpoint-agent rollout after the Phase 5 LAN security gate permits a remote client to reach the central service. |
| 4. Monitoring and operational pages | 15% | 50% | Finish API-backed monitoring and history, SNMP trend presentation, router/device schedules, diagnostics, reports, topology and notification workflows. Any page not backed by real data must be explicitly labelled as preview rather than implying live monitoring. |
| 5. Security and LAN access gate | 15% | 35% | Keep loopback-only until durable API-wide rate limiting, HTTPS/TLS, secure cookies, origin/CSRF validation, Windows Firewall restrictions, service identity and ProgramData ACLs are implemented and tested from a second LAN client. |
| 6. Backup, recovery and update lifecycle | 10% | 75% | Preserve immutable releases and rollback behavior; verify backup manifests and hashes; complete controlled restore/restart, reboot recovery and legacy-import reconciliation on a disposable Windows workstation. |
| 7. UI/UX and accessibility acceptance | 5% | 80% | Validate every page at desktop, compact laptop, tablet and narrow widths, across all seven themes; keyboard-only navigation, reduced motion, overflow and contrast checks. Compilation alone does not count as visual acceptance. |
| 8. Production acceptance and release | 5% | 0% | Complete end-to-end installation, upgrade, rollback, reboot, backup/restore, second-client LAN, Cisco, router, NVR and agent acceptance; publish a production release only after evidence is recorded. |

### Execution order

1. Finish Phase 1 and publish only after both CI workflows pass.
2. Phase 2 is accepted: the operator confirmed real Cisco SSH/Telnet login, enable-mode and command execution tests on 2026-12-20. Automated CI also passed on the accepted Terminal lifecycle commit.
3. Complete Phase 3 integrations, preserving operator approval for configuration changes and keeping device passwords unchanged unless the operator explicitly changes stored application credentials.
4. Replace or clearly mark the remaining demonstration-only operations pages in Phase 4.
5. Implement the Phase 5 security gate before enabling LAN binding. Do not expose the current loopback service directly to the LAN.
6. Complete Phase 6 recovery and installer acceptance, then Phase 7 visual/accessibility acceptance.
7. Run Phase 8 against the actual Windows host and representative branch equipment before calling the product production-ready.

### Audit findings to track

- The application already has a modular NestJS API, SQLite migrations, browser UI, Windows Service host, update/rollback workflow, backups, SNMP polling, RouterOS client, Hikvision ISAPI client and Windows Agent foundation.
- The Switch Manager source previously retained unused non-IOS-XE adapter implementations even though the supported adapter registry was Cisco IOS-XE only. Phase 1 removes that dead implementation and the legacy RouterOS switch-detection probe.
- The topology screen currently describes its relationships as illustrative; it does not discover LLDP/CDP topology. The notifications screen derives alerts from current device statuses and stores read state locally; it is not yet a durable event/notification service. Reports currently export inventory data rather than a full operational report.
- The Remote Desktop workspace is a preview; RDP and Winbox are not implemented. The Terminal workspace must use the dedicated operational Terminal implementation rather than a preview-only surface.
- The LAN listener intentionally remains loopback-only. A successful local build or Windows CI run is not evidence that multi-client LAN access is secure.
- Automated CI does not replace physical switch/NVR/router tests, a real Windows reboot, restore acceptance, or visual review in a browser.

### Definition of done for each development response

A work item is complete only when its code and documentation are committed to `develop`, relevant automated tests pass, regressions are addressed, and a release is verified against the exact commit. If CI fails, fix the failure before publishing. If physical or browser acceptance is unavailable, report it as an external acceptance gate rather than claiming 100%.



## Phase 2 operator acceptance (2026-12-20)

The operator confirmed that the outstanding physical Cisco SSH and Telnet checks passed, including login, enable mode, sequential command execution and reconnect/lifecycle behavior. Phase 2 is therefore accepted at 100%; the final automated Web and Windows validation workflows for commit `bd4899561b5a72e1c64f12cd0a5006dd190aef17` both completed successfully.

## Phase 3 integration reliability increment (2026-12-20)

- Hikvision ISAPI request timeouts now remain active until the response body has been fully consumed. Previously, the timeout was cleared after response headers arrived, allowing a stalled XML body to hang a probe indefinitely.
- Hikvision response bodies are now read incrementally with a 512 KiB byte ceiling, rather than buffering an unbounded body and checking its character length afterward.
- Regression tests cover a stalled response body and an oversized response body.
- MikroTik RouterOS interface state parsing now accepts both the legacy `R/X` flag representation and boolean-like `running=true/false` values returned by RouterOS API versions. Regression fixtures cover both forms.

Phase 3 remains in progress until the latest CI passes and the live MikroTik, Hikvision NVR and GIG/OKCS endpoint-agent workflows have been accepted on representative company equipment. No configuration-changing command is introduced for routers or NVRs; these integrations remain read-only.


## Per-router RouterOS API connection settings

The Router Details workflow stores an independent API port and transport mode for each registered MikroTik router. TCP API defaults to 8728 and API-SSL to 8729. Operators can set a custom port (1–65535), choose API or API-SSL, save settings and test the connection without changing router configuration. Existing encrypted credentials are retained when only connection settings are updated. Migration 0030 adds the settings without rebuilding existing credential rows.

Status: IMPLEMENTED IN SOURCE; automated CI and physical MikroTik acceptance pending.

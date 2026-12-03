# HyperFamily Infrastructure Management

The target product is a browser-only web application hosted by a local Windows Service. Electron is not a supported runtime or delivery format.

## Current implementation

Implemented: NestJS and SQLite foundation, migrations and health endpoint; administrator bootstrap/login/logout and cookie sessions; authenticated branch/device/manual-switch-port CRUD with audit events; typed browser API client and authentication gate; browser inventory integration; backend unit/service and HTTP integration tests; frontend type-check and production build.

## Dashboard layout and branch pages

The dashboard uses a fixed three-row layout with no drag or resize. Row one holds four statistics cards at exactly 25% width each. Row two places the Probe engine and Monitoring policy cards side by side on a single line. Row three is the Branch connectivity panel, which always fits at least eight branch cards without scrolling the page (four columns by two rows); additional branches scroll inside that panel while the page stays fixed. A compact mode kicks in below 820 px viewport height for short laptops, and the dashboard omits the usual page heading so the board gets the full height.

Selecting a branch card opens a dedicated branch page with Overview, Equipment, Ping history and Contacts tabs, router ping statistics and an explicit branch ICMP check. Adding or editing a branch or a device opens a full-page editor with grouped fields, inline validation, a live summary sidebar and delete protection.

Router charts and branch sparklines plot the measured **ping latency in milliseconds**. No-reply and probe-error samples are drawn as real gaps rather than being collapsed into an online/offline step line, and the Y-axis is padded so both a few-millisecond and a several-hundred-millisecond reply stay readable.

## Dashboard request model

The dashboard reads one authenticated batched endpoint, `GET /api/v1/monitoring/dashboard`, per refresh cycle (8 seconds). The response carries latest per-device results, both monitoring schedules, history retention, bounded per-router history and probe-engine metrics. After the first load the browser requests only incremental history with an `after` cursor and de-duplicates samples by id, so request volume is constant regardless of how many routers exist. Refreshing the dashboard never launches an ICMP probe; probes run only from the Windows Service schedulers or an explicit operator check.

The global NestJS throttler remains enabled at 60 requests per 60 seconds. If the browser still receives `429`, the dashboard applies exponential backoff with jitter (honoring `Retry-After`, capped at 60 seconds), keeps showing the last known data and displays a friendly rate-limited status instead of a raw API error. An integration regression test asserts the batched endpoint stays available under a realistic refresh cadence and that a request flood is still rejected.

## Shared ICMP probe queue

Manual checks and both scheduled runs share one bounded probe queue in the backend: at most five concurrent `ping` processes, a bounded 250-entry wait list, per-device in-flight de-duplication so a device is never probed twice at once, exponential error backoff from 5 to 60 seconds for repeated probe failures, guaranteed slot release, and child-process cleanup on service shutdown. Skipped overlap, backoff and queue-full events are counted. Metrics are exposed at `GET /api/v1/monitoring/probe-metrics` and in the dashboard "Probe engine" card and include active and queued probes, total probes, skips, errors and the last probe duration. Schedule intervals (1–60 seconds) and router-history retention (1–30 days) are unchanged.

## Live diagnostics

`GET /api/v1/system/status` reports measured service and database state: uptime, Node runtime, resident memory, SQLite `quick_check` integrity, foreign-key enforcement, journal mode, query latency, database/page usage, applied migrations, record counts and the latest verified backup (metadata only, no paths). The Diagnostics page runs four inventory checks plus five live service/database checks, refreshes every 30 seconds and performs no network probes.

Implemented foundation: .NET 8 Windows Service host with supervised Node.js backend, loopback-only binding, static browser hosting and ProgramData database storage. Windows CI validates immutable release staging, a clean v1 install, deliberate rejection of a broken v2 upgrade, restoration of the previous service path and active-release manifest, backend/database health recovery, browser asset response and uninstall data preservation. The lifecycle smoke test also kills the supervised Node process and verifies a new process restores health, checks Automatic service startup configuration, verifies graceful service stop terminates the child process, and verifies a service restart restores backend health.

The versioned installer stages each candidate into a unique temporary directory, validates required payload files, then promotes it by same-volume rename into releases/<version>. Existing release directories are immutable and cannot be overwritten. The service executable path is authoritative; active-release.json is an informational record. Failed candidates are retained for diagnosis and the previous known-good release remains available. Automatic retention/cleanup is intentionally not enabled yet.

This is not a production-ready web deployment. Durable abuse controls, real-workstation legacy import/reconciliation acceptance, HTTPS and LAN/Firewall acceptance, service identity/ACL hardening, actual Windows reboot acceptance and offline restore acceptance and real-workstation backup/restore acceptance remain incomplete. Scheduled and manual ICMP monitoring for registered device management IPv4 addresses is implemented, with a shared bounded probe queue and a batched, rate-limit-aware dashboard. SNMP, Hikvision NVR integration, Windows endpoint agents, jobs, topology, notifications and some settings remain demonstrative. Daily SQLite backups, manual snapshots and checksum-verified downloads are implemented; restore remains an offline operator procedure.

The backend is loopback-only. Do not expose it to LAN or treat Vite preview as a production deployment.

## Project handoff and agent continuation

The complete project history snapshot, original brief references, verified implementation baseline, outstanding work, current dashboard throttling diagnosis and next-agent execution prompt are maintained in [guideline/PROJECT_HANDOFF.md](guideline/PROJECT_HANDOFF.md). Read it before continuing development.

## ICMP monitoring

The Monitoring workspace supports authenticated manual ICMP checks and two independent persistent schedules: routers and non-router devices can each be configured from 1 to 60 seconds in Settings. Continuous router monitoring runs in the Windows Service, independent of browser sessions; the non-router schedule is opt-in. Router reachability history is persisted in SQLite with a configurable 1–30 day retention. The router scheduler selects only registered devices whose type is router and whose management IPv4 address is valid, processes targets in groups of at most 25 and probes no more than five concurrently. It is independent of browser sessions and does not overlap its own runs. Router reachability history is persisted in SQLite and feeds the small trend chart on collapsed branch cards and the expanded branch timeline. Switches, clients, POS and other non-router devices are never included in the continuous router scheduler and retain latest-result status only. The non-router schedule remains opt-in and configurable from 1 to 60 seconds. ICMP checks are read-only: they do not discover devices, scan ports, poll SNMP, invoke remote management protocols or change device configuration. A missing echo reply is reported as "No reply", not proof that a device is offline.

See guideline/ROADMAP.md and guideline/ARCHITECTURE.md for phase status and remaining release gates.



## Browser UI design system

The browser workspace uses a persistent, token-based visual system with seven selectable palettes: HyperFamily Light, HyperFamily Dark, Midnight Blue, Graphite, Ocean, Emerald and Sandstone. Theme selection is stored in browser local storage. The UI is designed for browser viewport sizes, with a fixed-height non-scrolling navigation rail, compact-height navigation behavior that preserves every destination, responsive content layouts, modern scrollbars, keyboard-visible focus states, purposeful motion and reduced-motion support. Visual acceptance across all seven themes and multiple viewport sizes remains an explicit test gate. The original HyperFamily teal and navy palette remains the default brand theme.

## Authentication abuse controls

Administrator bootstrap and login attempts use SQLite-backed per-source-address limits: five bootstrap attempts per hour and five login attempts per 15 minutes. The limiter stores only a SHA-256 bucket key derived from the endpoint scope and the socket remote address, never the raw IP address. Counters survive Windows Service restarts, and expired buckets are pruned. The generic API-wide request throttle remains process-local, so this is not by itself LAN-security acceptance; the backend remains loopback-only until the full HTTPS, Origin, Firewall and abuse-control gates pass.

## Operational SQLite backups

The Windows Service creates a consistent SQLite snapshot automatically when no prior backup exists, then checks once every 15 minutes whether the daily 02:00 workstation-local backup is due. Backups are stored outside immutable release folders at `%ProgramData%\\HyperFamily\\Infrastructure\\backups`. The service retains the 30 newest valid snapshots.

Each snapshot uses SQLite's online backup API while the application remains available. Before it is recorded, the service opens the copy read-only and runs `PRAGMA integrity_check` and `PRAGMA foreign_key_check`. A JSON manifest records the snapshot timestamp, schema version, inventory counts, size and SHA-256 digest. The Settings page can create a manual snapshot, list recent snapshots and download them. Every download rechecks both size and SHA-256; a mismatch is rejected.

Backup listing, creation, preview and download require an authenticated administrator session. The Settings page can inspect the saved branches, devices and switch ports directly from a verified read-only snapshot; each preview table shows up to 100 rows and reports when more records exist. A downloaded `.sqlite` file is the database itself, not an executable or a regular document, so it is not expected to open through a default Windows document association. The browser preview avoids requiring a separate viewer for ordinary inspection. The browser does not expose a restore action. Restoring a snapshot is an offline recovery operation and must be performed with the Windows Service stopped, after making a separate copy of the current database. Real workstation restore and reboot acceptance remain mandatory before production use.

## Windows release distribution

A successful Windows Service Validation run on a push to `develop` builds the x64 Inno Setup installer and publishes a prerelease to GitHub Releases. The release includes `HyperFamily-Infrastructure-Setup-x64.exe` and `SHA256SUMS.txt`. Stable tagged releases (`vX.Y.Z`) use the dedicated Windows Release workflow.

The installer configures the local Windows Service and opens the browser workspace at `http://127.0.0.1:4317/`. It does not install Electron. PowerShell script execution is scoped to the installer process; no machine-wide ExecutionPolicy change is made. The installer is currently unsigned because no code-signing certificate is configured, so Windows SmartScreen or endpoint policy may display a warning.

The versioned installer is idempotent for a byte-identical existing release: it verifies every file by SHA-256 and reuses the immutable release. It refuses to overwrite a version if any file differs.


## Browser-based update workflow

The Settings page checks the selected Main, Beta or Develop GitHub Releases channel through the local Windows Service. For a workstation on the exact base version named by the release, the service downloads a delta archive containing only added/changed files plus a deletion manifest; if the base version does not match or no delta is published, it safely falls back to the full payload. SHA-256 is checked before installation. The updater registers its PowerShell helper as an on-demand Windows Task Scheduler task running as LocalSystem. Task Scheduler starts the helper outside the Windows Service/Node process tree, so the service host can stop and restart without terminating the installer. The helper assembles and validates the complete immutable release, shows durable installation phases, restarts the Windows Service, reports failures to the UI, removes its one-shot task registration and retains the previous version for rollback. Persisted operation state is reconciled after service restarts so interrupted downloads or dead installer processes do not leave a permanent operation lock. The browser reloads only after the new service is healthy. This workflow still requires end-to-end upgrade acceptance on a real workstation.


The browser update checker contacts only the GitHub Releases API at `https://api.github.com`. The backend Content Security Policy explicitly allows that API origin in `connect-src`; other outbound browser connections remain disallowed by the policy.


## Legacy SQLite database migration

The legacy Electron database is not deleted or modified by the migration utility. The utility creates a consistent SQLite backup first, validates the backup and source integrity, checks schema compatibility, and imports branches, devices, manually maintained switch ports and historical audit events in one transaction. It refuses to merge into a target database that already contains inventory and records a migration marker so a successful import cannot run twice.

Authentication users and sessions are deliberately not imported. Create the initial administrator in the browser application; old session tokens are never reused. Historical audit entries are retained with their legacy actor reference detached.

Migration is an explicit operator action, not an automatic startup behavior. Fully exit the old Electron application, install and initialize the browser-based service, then stop the Windows Service before importing. Run the command from an elevated PowerShell session, replacing the source path if the old database is stored elsewhere:

~~~powershell
$service = Get-CimInstance Win32_Service -Filter "Name='HyperFamilyInfrastructure'"
$serviceExe = [regex]::Match($service.PathName, '^"([^"]+)"').Groups[1].Value
$release = Split-Path $serviceExe -Parent
Stop-Service -Name 'HyperFamilyInfrastructure'
(Get-Service -Name 'HyperFamilyInfrastructure').WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))

& "$release\runtime\node.exe" "$release\scripts\import-legacy-database.cjs" `
  --source "$env:APPDATA\hyperfamily-infrastructure-management\hyperfamily.sqlite" `
  --target "$env:ProgramData\HyperFamily\Infrastructure\hyperfamily-web.sqlite" `
  --backup-dir "$env:ProgramData\HyperFamily\Infrastructure\backups"

if ($LASTEXITCODE -ne 0) {
  throw "Legacy import failed. Review the error and keep the original database unchanged."
}

Start-Service -Name 'HyperFamilyInfrastructure'
(Get-Service -Name 'HyperFamilyInfrastructure').WaitForStatus('Running', [TimeSpan]::FromSeconds(30))
~~~

The source path above is the default Electron userData location for the current package name; verify that the file exists before running the import. The generated backup is stored under ProgramData. Keep the original database and backup until branch/device/port counts and representative records have been checked in the browser. Do not run this against a production database until a separate workstation backup and restore test has passed.


## Non-destructive backup recovery rehearsal

The db:verify-backup command verifies the backup manifest and SHA-256, copies the snapshot into an isolated temporary directory, validates SQLite integrity and foreign keys, applies pending migrations to the copy, reopens it read-only and confirms inventory counts. It never modifies the live database or source backup. This is a rehearsal, not a live restore; a real Windows Service stop/restore/restart acceptance test remains mandatory.

Run from the installed release directory in elevated PowerShell:

~~~powershell
$root = Join-Path $env:ProgramData 'HyperFamily\Infrastructure\backups'
$manifestFile = Get-ChildItem $root -Filter '*.json' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
$manifest = Get-Content $manifestFile.FullName -Raw | ConvertFrom-Json
$backupFile = Join-Path $root $manifest.fileName
$service = Get-CimInstance Win32_Service -Filter "Name='HyperFamilyInfrastructure'"
$serviceExe = [regex]::Match($service.PathName, '^"([^"]+)"').Groups[1].Value
$release = Split-Path $serviceExe -Parent
& "$release\runtime\node.exe" "$release\scripts\verify-backup-recovery.cjs" --backup $backupFile --manifest $manifestFile.FullName
if ($LASTEXITCODE -ne 0) { throw 'Backup recovery rehearsal failed; keep the live database unchanged.' }
~~~

Add --keep-recovered only when you intentionally want to retain the isolated validation copy for further inspection.


## Manual ICMP monitoring

The Monitoring workspace can run one ICMP echo request against each registered device management IPv4 address (up to 25 targets per run). Results are persisted per device with timestamp, measured response time when available, and a clear no-reply/error distinction. Each check is audit logged. A no-reply result is not proof that the device is offline because ICMP may be filtered.

This is an on-demand, read-only probe. It does not discover hosts, scan ports, poll SNMP, connect to routers/NVRs, or change device configuration. The backend remains bound to loopback; LAN monitoring is not enabled.

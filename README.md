# HyperFamily Infrastructure Management

The target product is a browser-first web application hosted by a local Windows Service. Electron is not the primary runtime or delivery format. A small signed Windows Native Launcher is installed alongside the service only for user-session operations such as opening Winbox and TeamViewer; it does not replace the browser UI or run as a privileged service.

The Native Launcher runs in the signed-in user's desktop session. It receives only short-lived RSA-signed launch tickets, verifies them with a public key, validates the requested application and arguments, and starts the locally configured executable. The private signing key remains accessible only to the SYSTEM service and Administrators. The endpoint diagnostics agent remains a separate LocalSystem service with a strict request whitelist; it is not used to display GUI windows.

## Frontend development

The current browser application lives in `theme/`. Run `npm ci --prefix theme`
then `npm run dev` or `npm run build` from the repository root. Windows releases
ship its single-file build. The former `/legacy` interface is no longer shipped.
Legacy database import tools remain available to preserve existing user data.

## Current implementation

Implemented: NestJS and SQLite foundation, migrations and health endpoint; administrator bootstrap/login/logout and cookie sessions; authenticated branch/device/manual-switch-port CRUD with audit events; **automatically measured device status**; Hikvision NVR camera discovery with stored credentials and diagnostics; Cisco IOS-XE Switch Manager with SSH host-key pinning, structured port changes and a persistent terminal; opt-in, read-only SNMPv3 authPriv (SNMPv2c compatibility) for IF-MIB/IF-X-MIB interface reads and counter snapshots; per-port EtherChannel, STP, PoE, port-security and CDP/LLDP neighbor observations where supported by the switch, with stale-observation preservation when optional commands are unsupported; typed browser API client and authentication gate; backend unit/service and HTTP integration tests; frontend type-check and production build.

## Device status is measured, never typed

A device in Add/Edit device has **no status field**. Status is a measurement:

| Status | Written by | Meaning |
| --- | --- | --- |
| `Online` | the ICMP probe | the last check received an echo reply |
| `Offline` | the ICMP probe | the last check completed and received no reply |
| `Warning` | the ICMP probe | the probe itself could not run (no ping utility, spawn failure) — evidence about this host, not the device |
| `Unknown` | never | not measured: no management IPv4 address, or not probed yet. Never counted as needing attention |
| `Maintenance` | the operator | an explicit pin out of automatic updates while the device is being serviced; the probe still records its measurements |

- A new device is created as `Unknown` and probed immediately in the background, so saving never blocks on the network.
- The probe owns `devices.status` and records `last_checked_at`; the Devices page shows a `Last checked` column.
- The API rejects a hand-typed `online`, `warning` or `offline`. Only `maintenance` (pin) and `unknown` (release the pin) are accepted from the browser.
- The interval is set in **Settings → Monitoring policy**: routers and other devices are configured independently, each from 1 to 60 seconds. "Other devices" are enabled by default at 30 seconds, because their status can no longer be entered by hand.
- The open console re-reads measured status every 10 seconds; polling pauses while the tab is hidden and refreshes immediately when it returns.
- A probe failure never marks a device Offline, and a device with a bad address never aborts the rest of a scheduled run.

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

This is not a production-ready web deployment. Durable abuse controls, real-workstation legacy import/reconciliation acceptance, HTTPS and LAN/Firewall acceptance, service identity/ACL hardening, actual Windows reboot acceptance and offline restore acceptance remain incomplete. Scheduled and manual ICMP monitoring for registered device management IPv4 addresses is implemented, with a shared bounded probe queue and a batched, rate-limit-aware dashboard. SNMP interface reads and opt-in per-switch scheduled polling are implemented for registered Cisco IOS-XE switches; polling is disabled by default, configurable from 30 seconds to 60 minutes and limited to three concurrent sessions. Real-switch acceptance remains pending. The endpoint agent foundation is implemented (1.1.14): operator-issued enrollment tokens, hashed agent bearer tokens, heartbeats with version comparison, a whitelisted diagnostics/update-check request queue, GIG/OKCS domain account selection and a .NET Windows Service agent compiled by CI; a live client rollout and agent-side runtime acceptance remain operator steps. Jobs, topology, notifications and some settings remain demonstrative. Hikvision NVR camera discovery is implemented (0.7.5) and the Cameras page reads channels and per-channel status live from each recorder. Daily SQLite backups, manual snapshots and checksum-verified downloads are implemented; restore remains an offline operator procedure.

The backend is loopback-only. Do not expose it to LAN or treat Vite preview as a production deployment.

## Release channels, tags and publishing

Three branches, three channels, one workflow (`.github/workflows/windows-service-validation.yml`). A push to a branch builds, tests, packages and publishes; a pull request only validates.

| Branch pushed | Tag | GitHub release | Updater channel |
| --- | --- | --- | --- |
| `develop` | `1.0.0-develop.<run_id>` | prerelease | `develop` |
| `beta` | `1.0.0-beta.<run_id>` | prerelease | `beta` |
| `main` | `v1.0.0` | full release | `stable` |

- `package.json` is the single source of the semantic version. `scripts/resolve-release-tag.ps1` turns it into the channel tag; the run id keeps two builds of the same commit distinguishable.
- `scripts/publish-release.ps1` compiles the installer, zips the full payload, builds an incremental package against the previous release on the same channel, writes `SHA256SUMS.txt` and creates or updates the release. It is idempotent: re-running the job uploads with `--clobber` instead of failing.
- The updater only selects releases from its own channel: `beta` accepts `-beta.` tags and never a develop build, `stable` accepts only untagged semver releases, and an incremental package is applied only to the exact payload it was built from — otherwise the full package is downloaded. When a channel has no earlier release to diff against, the publisher builds the incremental package against the nearest older channel instead (`beta` against `develop`, `main` against `beta` or `develop`), because those payloads are the same sources promoted forward; the delta is still applied only to the exact base version it names.
- Merging to `main` fails loudly when the `package.json` version is already published from another commit, so a production version can never be silently reused.

### Promotion path and pull requests

```
arena/* or feature branch  ->  develop  ->  beta  ->  main
```

Open a pull request **into the branch you are promoting to**, from the branch you are promoting from. Every pull request uses `.github/pull_request_template.md`, which asks for the symptom, the verification commands and their real output, the risk, and the rollback. `.github/CODEOWNERS` requires review for the paths where a mistake reaches a workstation: workflows, packaging, `scripts/`, migrations, the updater and the inventory service.

Never merge a branch into itself, and never promote `develop` straight to `main`: `beta` exists so an installed build can be tested before it ships.

## Project handoff and agent continuation

The complete project history snapshot, original brief references, verified implementation baseline, outstanding work, current dashboard throttling diagnosis and next-agent execution prompt are maintained in [guideline/PROJECT_HANDOFF.md](guideline/PROJECT_HANDOFF.md). Read it before continuing development.

## ICMP monitoring

The Monitoring workspace supports authenticated manual ICMP checks and two independent persistent schedules: routers and non-router devices can each be configured from 1 to 60 seconds in Settings. Continuous router monitoring runs in the Windows Service, independent of browser sessions. The non-router schedule is enabled by default at 30 seconds because device status is measured (see above); its interval is fully configurable and it can be switched off. Router reachability history is persisted in SQLite with a configurable 1–30 day retention. The router scheduler selects only registered devices whose type is router and whose management IPv4 address is valid, processes targets in groups of at most 25 and probes no more than five concurrently. It is independent of browser sessions and does not overlap its own runs. Router reachability history is persisted in SQLite and feeds the small trend chart on collapsed branch cards and the expanded branch timeline. Switches, clients, POS and other non-router devices are never included in the continuous router scheduler and retain latest-result status only. The non-router schedule drives measured device status for switches, clients, POS, NVRs and every other type, and is configurable from 1 to 60 seconds. ICMP checks are read-only: they do not discover devices, scan ports, poll SNMP, invoke remote management protocols or change device configuration. A missing echo reply is reported as "No reply", not proof that a device is offline.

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

A push to `develop`, `beta` or `main` builds the x64 Inno Setup installer and publishes the release for that channel (see **Release channels, tags and publishing**). Every release carries `HyperFamily-Infrastructure-Setup-x64.exe`, `HyperFamily-Infrastructure-Payload-x64.zip` (the full update package), an incremental `HyperFamily-Infrastructure-Delta-x64.zip` with `DELTA-INFO.json` when a previous payload exists on the channel, and `SHA256SUMS.txt`. The tag-triggered Windows Release workflow is kept only for re-publishing an existing tag by hand.

The installer configures the local Windows Service, the Native Launcher URI handler and opens the browser workspace at `http://127.0.0.1:4317/`. It does not install Electron. PowerShell script execution is scoped to the installer process; no machine-wide ExecutionPolicy change is made. The installer is currently unsigned because no code-signing certificate is configured, so Windows SmartScreen or endpoint policy may display a warning.

The versioned installer is idempotent for a byte-identical existing release: it verifies every file by SHA-256 and reuses the immutable release. It refuses to overwrite a version if any file differs.


## Switch ports and SNMP monitoring

A device of type **Switch** is managed through Switch Manager after it is registered in the inventory. The supported switch family for this deployment is **Cisco IOS-XE only**. Legacy vendor values are normalized to the Cisco IOS-XE adapter; an unrecognized device banner is not given a write-capable fallback adapter.

The operator-maintained device_ports inventory remains separate from the observed switch_interfaces table. A refresh updates the live view of the switch and does not replace the operator's manual patch-panel notes.

The Switch details **Statistics** tab includes an SNMP workspace. Each successful SNMP read atomically replaces a separate per-switch SNMP interface snapshot, so a later CLI refresh cannot erase the SNMP data. The Port Map provides a read-only comparison dialog for manual status/VLAN notes against the latest SNMP status/PVID snapshot; differences are displayed for review and never overwrite manual inventory:

- **Preferred:** SNMPv3 authPriv with SHA authentication and AES privacy. Authentication and privacy secrets are encrypted at rest and are never returned by the API.
- **Compatibility:** SNMPv2c read community is supported for older switch configurations. The UI warns that its community is unencrypted on the network; use SNMPv3 where available.
- **Read-only data:** system identity, IF-MIB / IF-X-MIB interface counters and speed, plus BRIDGE-MIB dot1dBasePortIfIndex joined to Q-BRIDGE-MIB dot1qPvid for per-interface PVID. If the bridge/Q-BRIDGE tables are unavailable, PVID is reported as unknown rather than copied from CLI data. IF-X-MIB 64-bit counters are preferred where available, with IF-MIB counters as fallback.
- **Persistence:** successful reads update interface measurements and write timestamped counter snapshots to interface history. IF-X-MIB Counter64 values are decoded from their raw eight-byte BER representation without JavaScript precision loss; values beyond the safe integer range are represented as decimal strings in the API and persisted as SQLite integers when representable. Per-switch automatic polling is optional, disabled by default, configurable from 30 seconds to 60 minutes and limited to three concurrent switch sessions; the most recent poll time and a sanitized failure reason are shown in the UI.
- SNMP SET, discovery and configuration changes over SNMP are not implemented. Port configuration remains an explicit Cisco CLI operation over the registered switch connection.

The SNMP port defaults to UDP 161 and can be set per switch. A failed read does not delete the manual port inventory.

**IOS-XE port enrichment:** the last device read also attempts read-only EtherChannel summary, spanning-tree, PoE, port-security and CDP/LLDP neighbor commands. Port details display the logical Port-channel, STP role/state, PoE device/class/power budget, port-security summary and learned neighbor identity/remote port/address. Each optional command is handled independently; rejected or unsupported output leaves the last successful optional observations intact. Accepted empty tables clear stale observations rather than implying a connected neighbor or PoE device exists.


## Browser-based update workflow

The Settings page checks the selected Main, Beta or Develop GitHub Releases channel through the local Windows Service. Every channel publishes its own delta: the package is diffed against the previous release payload **on that channel**. For a workstation on the exact base version the delta names, the service downloads only the added/changed files plus a deletion manifest; if the installed version is anything else, or no delta is published, it safely falls back to the full payload. A workstation never receives a release from another channel: `stable` takes only `vX.Y.Z`, `beta` only `X.Y.Z-beta.<run>`, `develop` only `X.Y.Z-develop.<run>`. SHA-256 is checked before installation.

**A download is a resumable transfer, not a single request.** The service makes up to five attempts, each continuing from the byte the previous attempt reached with an HTTP `Range` request, so a dropped connection no longer discards a nearly complete package. A transfer that receives no bytes for 45 seconds is aborted and retried (2, 4, 8 and 16 second backoff, capped at 30), the partial file `<package>.zip.part` is kept across failures *and* across service restarts so the next attempt resumes, and a body shorter than its announced length or failing its SHA-256 is rejected and deleted so corrupt bytes are never resumed. The signed asset URL is re-resolved for every attempt because GitHub's download URLs expire within minutes. The Updates page shows the attempt number, the resumed-from byte, a **Cancel download** action that keeps the partial file, and a **Resume download** action after a failure.

**Choosing the full package is explained.** When the incremental package cannot be applied — no delta published, metadata failing its checksum, unreadable metadata, a delta checksum mismatch, or an installed version that is not the delta's base — the service says so in the Updates page instead of silently downloading 90 MB, and **Download the full package instead** performs that choice explicitly.

**The install is retried instead of abandoned.** Transient Task Scheduler conflicts are retried three times, the staging copy retries to survive antivirus locks, free disk space is checked before anything is staged, and abandoned `.staging-*` directories are removed. Because the helper restarts the Windows Service mid-install, a new service process reconciles an `installing` record by checking whether the helper PID is alive; it previously assumed failure, which reported successful installs as broken. The verified package (about 90 MB) and its `.part` file are deleted only after a completed installation. The updater registers its PowerShell helper as an on-demand Windows Task Scheduler task running as LocalSystem. Task Scheduler starts the helper outside the Windows Service/Node process tree, so the service host can stop and restart without terminating the installer. The helper assembles and validates the complete immutable release, shows durable installation phases, restarts the Windows Service, reports failures to the UI, removes its one-shot task registration and retains the previous version for rollback. Persisted operation state is reconciled after service restarts so interrupted downloads or dead installer processes do not leave a permanent operation lock. The browser reloads only after the new service is healthy. This workflow still requires end-to-end upgrade acceptance on a real workstation.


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

This is an on-demand, read-only probe. It does not discover hosts, scan ports, poll SNMP, connect to routers/NVRs, or change device configuration. The backend is bound to loopback unless an operator deliberately enables a LAN bind (see *Binding* below).

## Switch Manager and the integrated terminal

Switch Manager manages **registered Cisco IOS-XE switches**. It does not scan a network and it never invents a device.

1. Register the switch under Devices with type Switch and its management address, then open **Switch Manager**.
2. In connection settings, enter the SSH username and password, management port and (when needed) enable secret. The vendor is fixed to Cisco IOS-XE; old vendor labels cannot select another command set.
3. **Refresh / Read device** collects the device identity, capabilities, port state, switchport mode, access/native/allowed/voice VLAN data, VLANs and MAC table. Interface counters can be read separately.
4. Select ports on the map or in the list — click, Ctrl-click, Shift-click or right-click for the action menu. Structured changes are validated and generated server-side, run on the connected switch session when available, and verified by reading the device again. The operator does not have to step through a separate Preview screen; the selected action is initiated from the switch workflow and its outcome is shown.

The production adapter registry and built-in command library expose Cisco IOS-XE only. Legacy client values such as cisco_ios and auto are normalized to Cisco IOS-XE; other vendor labels cannot select another command set. Operator-maintained port rows remain separate from switch_interfaces, the latest observed switch state.

### Credentials

Switch passwords are sealed with AES-256-GCM using the same key derivation as the
camera credentials, and no endpoint returns them — not even to an administrator.
The SSH host key is pinned on first connection; a device that later presents a
different key is refused. To replace a switch at the same address, clear the pin in
Settings.

### Terminal

The terminal is a real session. An SSH session is opened for a registered Cisco IOS-XE
switch by id, using its stored credentials, and the browser never receives a password.
SSH host keys are pinned on first use and a later key mismatch is rejected. Terminal
snippets are queued in order while the WebSocket connects; a structured operation
temporarily locks the borrowed terminal against interleaved manual input.

On Windows, the local PowerShell / Command Prompt shell is enabled by default for the
signed-in application operator. Set `HYPERFAMILY_LOCAL_SHELL=0` to disable it, or set
`HYPERFAMILY_LOCAL_SHELL_ALLOW=alice,bob` to restrict the permitted account names.
On non-Windows hosts, enable it explicitly with `HYPERFAMILY_LOCAL_SHELL=1` and a
non-empty allowlist. The local shell runs under the Windows Service process identity;
it is not a per-user Windows logon and is not a process sandbox.

A session belongs to the account that opened it, active sessions are capped at 24
per account, and the WebSocket is authenticated during the upgrade (session cookie
plus a matching Origin). Terminal output is kept in a bounded server-side session
log; one-line input values are not copied into audit JSON.

### Binding

The backend stays on loopback by default. To listen on a LAN address, set the
address **and** the explicit permission:

```
HYPERFAMILY_HOST=192.168.1.10
HYPERFAMILY_ALLOW_LAN=1
```

A wildcard address is refused, and this build still serves plain HTTP, so only do
this on a network the operator already trusts.


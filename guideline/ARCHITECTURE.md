# Architecture

The production product is a browser-only LAN web application. The operator installs it on one Windows workstation; authorized clients will use a browser over HTTPS after the LAN security gate is complete. Electron is legacy-only and must not be built, packaged or launched.

## Implemented foundation

- React + TypeScript + Vite browser application.
- NestJS modular-monolith API with versioned REST endpoints.
- SQLite owned by the backend, WAL, foreign keys and versioned migrations.
- Administrator bootstrap/login/logout and opaque server-side sessions.
- Persistent SQLite-backed bootstrap/login throttling per socket source address (five attempts per hour for bootstrap; five per 15 minutes for login), using SHA-256 bucket identifiers and no raw-IP storage.
- Authenticated branch, device and manual switch-port CRUD with transactional audit records.
- Strict API request-body parsing rejects non-object payloads, unknown fields and missing required string fields before service execution; domain-specific range and enum validation remains in services.
- .NET 8 Windows Service supervises the Node backend and serves static browser assets on loopback.
- SQLite data is stored under %ProgramData%\HyperFamily\Infrastructure, outside release directories.
- Windows CI validates clean install, failed upgrade rollback, backend/database health, browser entry point and uninstall data preservation.
- Windows CI also validates child-process supervision/restart, automatic startup configuration, graceful service stop and a subsequent clean service restart.
- An explicit legacy SQLite import utility creates and validates a consistent backup, imports inventory and audit history transactionally, checks counts/foreign keys and records an idempotency marker. The source database remains untouched.
- An operational backup service creates online SQLite snapshots, validates integrity and foreign keys, records SHA-256 manifests, retains the 30 newest snapshots, and exposes authenticated list/create/preview/download endpoints. Every preview and download rechecks the SHA-256; previews use a read-only SQLite connection and fixed SELECT queries.

## Versioned release deployment

The deployment root contains releases/<version> directories. A candidate is copied into a unique temporary directory on the same volume, checked for required service/runtime/backend/web/migration files, then promoted by directory rename. Existing release directories are immutable and a duplicate version is rejected.

The installer configures the Windows Service to run from the candidate directory and accepts the upgrade only after the backend health endpoint reports status=ok and database=ready. On failure, the service installer restores the previous executable path and verifies health when the previous service was running. The prior release is not overwritten or removed.

active-release.json is an informational manifest written through a temporary file and same-directory replacement after the service upgrade succeeds. The Windows Service Control Manager executable path remains authoritative for the active version; the manifest is never used to select rollback. Failed candidates are retained for diagnosis. Release retention and cleanup require a separate tested policy.

## Runtime and security boundaries

- Backend listener remains bound to 127.0.0.1:4317.
- SQLite database remains under ProgramData and is never placed inside a version directory.
- No Electron runtime or installer is supported.
- Switch Manager supports Cisco IOS-XE only. SSH/Telnet CLI operations are operator-initiated structured actions; unrecognized banners remain read-only and cannot select another vendor command set. SNMPv3 authPriv (with explicit SNMPv2c compatibility) supports read-only IF-MIB/IF-X-MIB polling. Per-switch scheduling is opt-in, disabled by default and bounded to three concurrent reads; SNMP SET is not enabled.
- The router module contains a RouterOS API client for explicitly registered MikroTik routers; it does not perform network discovery or launch Winbox. The camera module contains an Hikvision ISAPI client for explicitly configured NVRs and reads device/channel information; it does not change NVR credentials. The Windows endpoint agent has enrollment, heartbeat and whitelisted request APIs plus a .NET service implementation; live domain/client rollout remains an acceptance task. RDP is not implemented and the Remote Desktop page is a non-operational preview.
- LAN binding remains disabled until HTTPS/TLS, durable API-wide rate limiting, origin/CSRF controls, secure cookies and restrictive Windows Firewall behavior are implemented and tested. The generic API-wide NestJS throttle is currently process-local; the bootstrap/login limits are persisted in SQLite.

## Remaining production gates

Durable API-wide abuse controls (the generic request throttle remains process-local), real-workstation legacy import/reconciliation acceptance, offline backup restore acceptance, service identity and ACL hardening, actual Windows reboot acceptance, LAN HTTPS/Firewall acceptance, and API-backed implementation of the remaining monitoring/jobs/topology/notifications/settings pages are incomplete.


## Legacy data migration

Migration is explicit and operator-controlled; application startup never discovers or imports an old database automatically. The utility requires a stopped target service, a valid initialized target database and a source SQLite file. It opens the source read-only, creates an online SQLite backup, validates integrity and schema compatibility, then imports branches, devices, manually maintained switch ports and audit history in one transaction. Audit actor references are detached because authentication users and sessions are not migrated. The target must have no existing inventory; this avoids implicit merge or overwrite semantics. A migration marker prevents repeat imports. The source file and generated backup are retained.


## Incremental update protocol

Develop releases publish both the complete Windows payload and a delta archive generated by comparing the staged release against the preceding develop payload. DELTA-INFO.json identifies the exact base and target versions. The updater chooses the delta only when the installed build version exactly matches that base; otherwise it downloads the full payload. The delta ZIP contains changed/new files, SHA-256 entries and deleted-file paths. The update helper validates archive paths and file hashes, copies the previous immutable release into a temporary assembly directory, applies deletions and replacements, verifies build metadata and required files, then invokes the existing versioned installer. The complete payload remains available as a safe fallback.

The update status file is shared by the API process and the installer helper. The API registers the helper as an on-demand Windows Task Scheduler task under LocalSystem; Task Scheduler starts it outside the Windows Service/Node process tree. This is required because the .NET host terminates the supervised Node process tree during service shutdown. The helper removes its task registration on exit and writes phase, percent, message, scheduled task name and helper PID to the shared status file. After a service restart, the API reads the persisted state: interrupted downloads become retryable errors; installation remains active only while the helper process is alive; an exited helper without a terminal result becomes an actionable error. The browser polls this status, displays install progress and errors, and reloads after the new service is healthy. CI tests delta selection, base-version fallback, stale-operation recovery and delta archive generation. End-to-end upgrade acceptance on a real workstation is still required.


## Operational backup lifecycle

Backup files are stored under the database's ProgramData directory in a separate `backups` folder, never in an immutable application release. The service creates an initial snapshot when none exists and checks every 15 minutes for a due 02:00 local-time daily snapshot. It uses SQLite's online backup API so normal reads and writes can continue. Before publishing a snapshot manifest, it validates SQLite integrity, foreign keys and inventory row counts, then records the file size and SHA-256 digest. The 30 newest valid snapshots are retained. The authenticated browser API exposes list/create/preview/download; preview and download recheck the digest. Restore is intentionally an offline operation and is not exposed as an HTTP endpoint.

The db:verify-backup utility performs a non-destructive recovery rehearsal: it validates the manifest and digest, copies the snapshot to an isolated temporary workspace, validates SQLite integrity and foreign keys, applies pending migrations to the copy, and confirms inventory counts. It never stops the service or replaces the live database. This is not a production restore command; a controlled Windows workstation restore/restart acceptance test remains mandatory.


## Backup snapshot inspection

The Settings page can inspect a verified snapshot without asking Windows to associate the downloaded `.sqlite` file with a desktop application. The authenticated preview endpoint verifies the file hash, SQLite integrity, foreign keys, schema version and inventory row counts, then opens the snapshot read-only and returns only branch, device and manual switch-port inventory. Preview tables are capped at 100 rows per record family and disclose truncation; the downloaded file remains the complete SQLite database. No arbitrary SQL, write path, restore or database replacement endpoint is available.


## Offline recovery rehearsal

The recovery verification utility is deliberately separate from the running service and browser API. It requires the backup database and its JSON manifest, verifies the expected filename, byte count and SHA-256, then creates a temporary copy in a dedicated work directory. All schema migration and validation operations run against that copy. The utility reports the original and resulting schema versions, migrations applied, inventory counts, integrity status and whether a recovered copy was retained. By default, the temporary workspace is removed. It does not modify the source backup, manifest or live application database.

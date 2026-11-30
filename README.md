# HyperFamily Infrastructure Management

The target product is a browser-only web application hosted by a local Windows Service. Electron is not a supported runtime or delivery format.

## Current implementation

Implemented: NestJS and SQLite foundation, migrations and health endpoint; administrator bootstrap/login/logout and cookie sessions; authenticated branch/device/manual-switch-port CRUD with audit events; typed browser API client and authentication gate; browser inventory integration; backend unit/service and HTTP integration tests; frontend type-check and production build.

Implemented foundation: .NET 8 Windows Service host with supervised Node.js backend, loopback-only binding, static browser hosting and ProgramData database storage. Windows CI validates immutable release staging, a clean v1 install, deliberate rejection of a broken v2 upgrade, restoration of the previous service path and active-release manifest, backend/database health recovery, browser asset response and uninstall data preservation. The lifecycle smoke test also kills the supervised Node process and verifies a new process restores health, checks Automatic service startup configuration, verifies graceful service stop terminates the child process, and verifies a service restart restores backend health.

The versioned installer stages each candidate into a unique temporary directory, validates required payload files, then promotes it by same-volume rename into releases/<version>. Existing release directories are immutable and cannot be overwritten. The service executable path is authoritative; active-release.json is an informational record. Failed candidates are retained for diagnosis and the previous known-good release remains available. Automatic retention/cleanup is intentionally not enabled yet.

This is not a production-ready web deployment. Durable abuse controls, legacy database import/reconciliation, HTTPS and LAN/Firewall acceptance, service identity/ACL hardening, actual Windows reboot acceptance and backup/restore acceptance remain incomplete. Monitoring, jobs, topology, notifications and some settings remain demonstrative.

The backend is loopback-only. Do not expose it to LAN or treat Vite preview as a production deployment.

See guideline/ROADMAP.md and guideline/ARCHITECTURE.md for phase status and remaining release gates.

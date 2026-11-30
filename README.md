# HyperFamily Infrastructure Management

The target product is a browser-only web application hosted by a local Windows Service. Electron is not a supported runtime or delivery format.

## Current implementation

Implemented: NestJS and SQLite foundation, migrations and health endpoint; administrator bootstrap/login/logout and cookie sessions; authenticated branch/device/manual-switch-port CRUD with audit events; typed browser API client and authentication gate; browser inventory integration; backend unit/service and HTTP integration tests; frontend type-check and production build.

Implemented foundation: .NET 8 Windows Service host with supervised Node.js backend, loopback-only binding, static browser hosting and ProgramData database storage. Windows CI validates immutable release staging, a clean v1 install, deliberate rejection of a broken v2 upgrade, restoration of the previous service path and active-release manifest, backend/database health recovery, browser asset response and uninstall data preservation. The lifecycle smoke test also kills the supervised Node process and verifies a new process restores health, checks Automatic service startup configuration, verifies graceful service stop terminates the child process, and verifies a service restart restores backend health.

The versioned installer stages each candidate into a unique temporary directory, validates required payload files, then promotes it by same-volume rename into releases/<version>. Existing release directories are immutable and cannot be overwritten. The service executable path is authoritative; active-release.json is an informational record. Failed candidates are retained for diagnosis and the previous known-good release remains available. Automatic retention/cleanup is intentionally not enabled yet.

This is not a production-ready web deployment. Durable abuse controls, legacy database import/reconciliation, HTTPS and LAN/Firewall acceptance, service identity/ACL hardening, actual Windows reboot acceptance and backup/restore acceptance remain incomplete. Monitoring, jobs, topology, notifications and some settings remain demonstrative.

The backend is loopback-only. Do not expose it to LAN or treat Vite preview as a production deployment.

See guideline/ROADMAP.md and guideline/ARCHITECTURE.md for phase status and remaining release gates.



## Browser UI design system

The browser workspace uses a persistent, token-based visual system with seven selectable palettes: HyperFamily Light, HyperFamily Dark, Midnight Blue, Graphite, Ocean, Emerald and Sandstone. Theme selection is stored in browser local storage. The UI is designed for browser viewport sizes, with a fixed-height non-scrolling navigation rail, compact-height navigation behavior that preserves every destination, responsive content layouts, modern scrollbars, keyboard-visible focus states, purposeful motion and reduced-motion support. Visual acceptance across all seven themes and multiple viewport sizes remains an explicit test gate. The original HyperFamily teal and navy palette remains the default brand theme.

## Windows release distribution

A successful Windows Service Validation run on a push to `develop` builds the x64 Inno Setup installer and publishes a prerelease to GitHub Releases. The release includes `HyperFamily-Infrastructure-Setup-x64.exe` and `SHA256SUMS.txt`. Stable tagged releases (`vX.Y.Z`) use the dedicated Windows Release workflow.

The installer configures the local Windows Service and opens the browser workspace at `http://127.0.0.1:4317/`. It does not install Electron. PowerShell script execution is scoped to the installer process; no machine-wide ExecutionPolicy change is made. The installer is currently unsigned because no code-signing certificate is configured, so Windows SmartScreen or endpoint policy may display a warning.

The versioned installer is idempotent for a byte-identical existing release: it verifies every file by SHA-256 and reuses the immutable release. It refuses to overwrite a version if any file differs.


## Browser-based update workflow

The Settings page checks the selected Main, Beta or Develop GitHub Releases channel directly from the browser. It identifies the latest published release containing the Windows x64 installer and provides a direct download plus release notes. The browser does not attempt to execute installers: the operator closes the workspace and runs the downloaded EXE with Windows Administrator privileges. The installer updates the local Windows Service and preserves the application database. The full commit identifier is embedded during the Vite build so the release check can distinguish builds produced from different commits.


The browser update checker contacts only the GitHub Releases API at `https://api.github.com`. The backend Content Security Policy explicitly allows that API origin in `connect-src`; other outbound browser connections remain disallowed by the policy.

# Architecture — Web application target

## Product direction
The production product is a browser-based LAN web application. Electron is a Phase 0 prototype/legacy delivery only; it is not the production runtime and must not be extended as the target architecture.

## Current implementation reality
- React + TypeScript + Vite renders the frontend.
- The current packaged prototype still hosts that frontend in Electron.
- SQLite CRUD currently runs in the Electron main process through a narrow preload bridge.
- The repository contains a loopback-only NestJS runtime, service-owned SQLite connection and migration bootstrap, authenticated browser bootstrap/login/session endpoints, and authenticated branch/device/manual-switch-port REST CRUD. The React browser authentication gate and persistent inventory screens use this API. The Windows Service host, production static hosting, LAN HTTPS endpoint and web deployment installer are not implemented.
- The browser preview is not equivalent to the production web application; some persistence still uses demo/local browser storage.

## Target production topology
- Frontend: React + TypeScript + Vite, served as static assets by the local web host and accessed through a browser.
- Backend: NestJS modular monolith running as a Windows Service on the operator's Windows workstation.
- API: versioned REST endpoints under `/api/v1`; WebSocket events may be added after the authenticated REST slice is stable.
- Persistence: SQLite on local disk, WAL mode, foreign keys enabled on every connection, Drizzle ORM and versioned transactional migrations.
- Authentication: one initial administrator, Argon2id password hashes, opaque revocable server-side sessions and HttpOnly cookies. The current API enforces same-origin Origin validation for all mutating HTTP methods, a global 60-requests-per-minute throttle, dedicated per-IP bootstrap/login throttles and baseline security response headers. Throttler state is currently in-memory and resets when the process restarts; durable abuse controls, TLS and LAN-specific validation remain outstanding.
- LAN access: browser clients connect to the workstation's LAN hostname/IP over HTTPS. The service must not bind to LAN interfaces until authentication, origin/CSRF controls, rate limiting, TLS certificate provisioning and Windows Firewall behavior are implemented and tested.
- Deployment: a Windows x64 installer installs and manages the web-host Windows Service, static frontend assets, database/migration assets and an uninstall-safe data directory. It does not launch an Electron window.
- Operations: monitoring and job engines execute centrally in the service; the browser is never the execution host.
- Future components: a Desktop Helper may run in the interactive user session and a separate .NET Windows Agent may run on managed Checkout/Client endpoints. Neither is required for the initial browser-based inventory release.

## Migration and compatibility rules
- Preserve the existing SQLite database and user data. Never overwrite or delete the Electron app's per-user database during migration or uninstall.
- Implement a tested, idempotent one-time migration/import path from the existing Electron SQLite database to the service-owned database before retiring the legacy runtime.
- Keep the existing React UI and manual inventory workflows; replace Electron-only preload calls with typed HTTP service adapters incrementally.
- Keep the browser demo adapter isolated and visibly labelled; do not silently treat localStorage demo data as production data.
- Do not publish a new Electron installer as a production release. Any legacy recovery build must be explicitly labelled legacy.

## Security boundaries
- Never store credentials or session tokens in browser local storage, source control, logs or URLs.
- Passwords are Argon2id hashes; raw session tokens are never persisted.
- Device credentials must use the Windows DPAPI-backed secret store, separate from ordinary application records.
- Bind LAN services only after authentication, origin validation, rate limiting, TLS and firewall behavior are implemented and tested.
- Agents expose allowlisted operations, not a general shell.
- No live ICMP, SNMP, SSH, RDP, Winbox, Hikvision API, endpoint-agent deployment or discovery is enabled until its dedicated implementation and tests are accepted.

## Architecture acceptance gates
1. Browser opens the app by workstation LAN URL; no Electron runtime is required.
2. All persistent branch/device/port operations use authenticated REST APIs, not preload or localStorage.
3. Initial admin bootstrap and session security tests pass.
4. Existing SQLite records are imported without loss, duplication or destructive reset.
5. Windows Service install/start/stop/recovery and clean upgrade are tested on Windows.
6. LAN HTTPS, origin/CSRF controls, rate limiting and firewall rules are verified before remote browser access is enabled.

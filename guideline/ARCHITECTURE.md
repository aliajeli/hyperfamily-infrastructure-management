# Architecture — Phase 0 and Target State

## Phase 0 executable
- React + TypeScript + Vite renders the UI.
- Electron hosts the built UI in a sandboxed BrowserWindow with Node integration disabled and context isolation enabled.
- Sample data is local demo data; the current prototype uses browser local storage only where the UI persists state.
- Electron Builder creates a Windows x64 NSIS installer. The installer does not remove user data during uninstall.
- Phase 0 UI/UX implementation is complete. Manual install and visual acceptance on a Windows workstation remain tracked in Phase 0.5 QA.

## Phase 1 production foundation
- Backend: NestJS modular monolith, hosted as a Windows Service on the management workstation.
- Persistence: SQLite on local disk, WAL mode, foreign keys enabled on every connection, Drizzle ORM and versioned transactional migrations.
- Authentication: one initial administrator, Argon2id password hashes, opaque revocable sessions and secure HttpOnly cookies.
- API: versioned REST endpoints under /api/v1; server-side DTO validation, authorization, rate limiting, origin validation and audit events.
- Frontend: typed service contracts separate UI state from mock and real service implementations. The demo adapter remains available until the real API passes integration tests.
- Desktop Helper runs in the interactive user session and communicates with the backend over a local named pipe.
- Windows endpoint Agent is a separate .NET service for Checkout and Client endpoints only.
- Monitoring and job engines execute centrally; the browser is never the execution host.
- LAN HTTPS endpoint and WebSocket events; reconnect with polling fallback.

## Security boundaries
- Never store credentials or session tokens in browser local storage, source control, logs or URLs.
- Passwords are Argon2id hashes; raw session tokens are never persisted.
- Device credentials must use the Windows DPAPI-backed secret store, separate from ordinary application records.
- Bind LAN services only after authentication, origin validation, rate limiting and Windows Firewall behavior are implemented and tested.
- Agents expose allowlisted operations, not a general shell.
- No live ICMP, SNMP, SSH, RDP, Winbox, Hikvision API, endpoint-agent deployment or discovery is enabled by the Phase 1 schema-only increment.

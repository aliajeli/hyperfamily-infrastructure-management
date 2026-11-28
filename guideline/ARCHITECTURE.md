# Architecture — Phase 0 and Target State

## Phase 0 executable
- React + TypeScript + Vite renders the UI.
- Electron hosts the built UI in a sandboxed BrowserWindow with Node integration disabled and context isolation enabled.
- Sample data is local demo data; the current prototype uses browser local storage only where the UI persists state.
- Electron Builder creates a Windows x64 NSIS installer. The installer does not remove user data during uninstall.

## Target production architecture
- Central backend: NestJS modular monolith running as a Windows Service.
- Persistence: SQLite in WAL mode with Drizzle ORM, local disk only.
- Frontend: Next.js/React/TypeScript with a service abstraction separating UI from mock and real services.
- Monitoring and job engines execute centrally; the browser is never the execution host.
- Desktop Helper runs in the interactive user session and communicates with the backend over a local named pipe.
- Windows endpoint Agent is a separate .NET service for Checkout and Client endpoints only.
- LAN HTTPS endpoint and WebSocket events; reconnect with polling fallback.

## Security boundaries
Phase 0 makes no real network or endpoint calls. Production credentials must be protected with Windows DPAPI, never logged, and never stored in browser local storage. Agents must expose allowlisted operations, not a general shell.
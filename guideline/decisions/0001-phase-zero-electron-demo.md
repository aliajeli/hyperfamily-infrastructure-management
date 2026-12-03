# Decision 0001 — Electron for Phase 0 desktop demo

- Status: Accepted
- Date: 2026-11-28
- Context: Deliver an installable Windows x64 demo quickly while keeping the UI isolated from privileged system operations.
- Decision: Use Electron + React + Vite for Phase 0, with context isolation enabled, Node integration disabled, and a Windows NSIS installer produced by electron-builder.
- Consequences: Fast desktop packaging and a local UI demo. This does not constitute the production Central Windows Service architecture; the backend, SQLite, updater and Desktop Helper remain future implementation work.
- Revisit: Before Phase 1 production service integration.
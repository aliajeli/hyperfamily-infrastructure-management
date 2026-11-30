# Phase 0 — Legacy UI Demo (Retired)

## Historical purpose

Phase 0 was an Electron-hosted Windows desktop prototype used to explore the infrastructure-management UI and local demo workflows. It is retired and retained only as historical reference while the product is migrated to a browser-only web architecture.

## Product status

**This is not the product architecture and must not be delivered, rebuilt, published or used for acceptance testing.**

- Do not launch an Electron window.
- Do not build or publish Electron installers or updater packages.
- Do not add Electron features, IPC bridges or desktop-shell behavior.
- Do not treat demo/localStorage records as production data.
- Do not delete the legacy SQLite database; preserve it for a future verified backup/import/reconciliation process.

## Replacement product

The supported target is a React/Vite browser frontend served by a NestJS backend running as a Windows Service. Users access it through a browser URL on the host workstation and, after security acceptance, from authorized LAN clients over HTTPS. See IMPLEMENTATION_PROMPT.md, MASTER_SPECIFICATION.md and ARCHITECTURE.md.

## Data preservation

Any migration must create and verify a backup before reading/importing, import idempotently into service-owned SQLite, produce a reconciliation report, surface conflicts and leave the source database untouched. No source deletion is allowed without separate explicit owner approval.

## Historical implementation

The former prototype included a React/Vite UI, Electron shell, demo inventory, simulated monitoring/jobs, topology preview, local notifications and an NSIS installer. These are historical facts, not current product capabilities or release commitments.

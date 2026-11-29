# Roadmap

| Phase | Scope | Status |
|---|---|---|
| 0.1 | Project foundation and CI | DONE |
| 0.2 | Design system, application shell and motion system | DONE |
| 0.3 | Dashboard and core management pages, diagnostics and reporting | IN PROGRESS |
| 0.4 | Demo data, interactions and reset | IN PROGRESS |
| 0.5 | Quality assurance and Windows installer | IN PROGRESS |
| 1 | Core backend, SQLite and authentication | TODO |
| 2 | Monitoring engine and device integrations | TODO |
| 3 | Windows Agent and deployment | TODO |
| 4 | Remote management and terminal | TODO |
| 5 | Checkout operations, jobs and maintenance | TODO |
| 6 | Hardening, release channels and operations | TODO |

## Current delivery increment — v0.5.13 keyboard-accessible dialogs and command navigation

- Move keyboard focus into modal dialogs and the command palette, then restore focus to the invoking control on close.
- Trap Tab and Shift+Tab navigation inside the active dialog and support Escape dismissal.
- Lock background scrolling while overlays are open.
- Expose command navigation as an accessible combobox/listbox with a visible active option.

## Previous delivery increment — v0.5.12 accessible dialog and status feedback

- Add labelled dialog semantics and accessible close controls to branch and device editors.
- Announce update status and application feedback through polite live regions.
- Expose selected navigation and update channel state to assistive technology.
- Improve keyboard focus visibility, touch targets and Windows high-contrast rendering.

## Previous delivery increment — v0.5.11 narrow viewport and responsive layout corrections

- Remove the fixed desktop minimum width and support viewports down to 320px.
- Keep data tables horizontally scrollable within their panels without causing page-level overflow.
- Reflow headers, filters, notifications, diagnostics, dialogs and update telemetry at narrow breakpoints.
- Tighten the 480px and 360px layouts while preserving readable labels and touch targets.

## Previous delivery increment — v0.5.10 responsive refinement and navigation accessibility

- Add accessible names and hover titles to icon-only compact navigation items.
- Refine topology and Settings layouts for narrow mobile screens, preserving readable controls and preventing horizontal overflow.
- Keep update channel selection, package-size metrics and progress details legible on small viewports.

## Previous delivery increment — v0.5.9 navigation, topology and update experience

- Replace the browser-default scrollbar appearance with a compact, consistent visual treatment.
- Fit the complete workspace navigation into the sidebar without requiring sidebar scrolling.
- Build the topology map from the full registered branch list, including empty branches, with device status and branch-level summaries.
- Redesign Settings into a clear workstation configuration and update center.
- Show package size, downloaded amount, remaining amount and live download progress from electron-updater transfer events.
- Keep topology as an illustrative demo and preserve operator-controlled update downloads and installation.

## Previous delivery increment — v0.5.8 complete workspace page design

- Replace generic Terminal, Remote Desktop and Help Center placeholders with dedicated, responsive and visually complete workspace pages.
- Clearly communicate that terminal and remote-access connection methods are planned previews and are not executable in Phase 0.
- Add a searchable Help Center topic index and improve page-specific descriptions and navigation context.
- Improve inventory page context, branch cards, settings hierarchy and responsive behavior across workspace pages.
- Keep all interactions inside the existing local demo boundary; do not imply that network operations are live.

## Previous delivery increment — v0.5.7 UI/UX redesign

- Establish a readable typography scale, stronger contrast and consistent component spacing across the application.
- Remove the forced desktop-only viewport width and provide compact tablet/mobile navigation and responsive content grids.
- Reduce avoidable vertical scrolling by tightening dashboard and page-section spacing while preserving information hierarchy.
- Keep Add Device scoped to the Devices page and Add Branch scoped to the Branches page; route dashboard inventory shortcuts to the Devices page.
- Preserve all current demo behavior and clearly communicate that operational data remains simulated.

## Previous delivery increment — v0.5.6 Demo

- Provide selectable Main, Beta, and Develop update channels with persisted preferences.
- Check for updates at startup and every 60 minutes when automatic checks are enabled; allow manual checks, operator-triggered downloads, and explicit restart/install.
- Publish channel-specific releases from pushes to each long-lived branch, including the NSIS installer, updater metadata and blockmap assets.
- Keep each branch isolated to its matching update feed; Main is stable while Beta and Develop are prereleases.
- Display the actual packaged application version and current date in the UI; keep the footer version synchronized with Electron runtime metadata.
- Preserve notification read/unread state in the local application profile.
- Generate collision-free demo device IDs after record deletions.
- Validate persisted demo inventory records before rendering and tolerate local storage write failures.
- Validate IPv4 syntax and prevent duplicate IP assignment when adding or editing demo devices.
- Require device name and branch; normalize entered values before saving.
- Select device type when adding inventory records.
- Maintain a persistent local branch registry with stable branch IDs and warehouse, manager, deputy and three link fields.
- Calculate branch device counts, availability and attention state from registered device records.
- Populate device branch selectors from the branch registry; synchronize device references when a branch is renamed.
- Prevent branch deletion while devices remain assigned to it.
- Preserve the Phase 0 boundary: inventory and operations remain local demo data, with no live device or network actions.

## Previous increment — v0.3.0 Demo

- Add an interactive logical topology view grouped by manually registered branch and device inventory.
- Add a local notification inbox derived from demo device states and job queue records.
- Support branch filtering, device selection, unread filtering and mark-as-read interactions.
- Keep topology and notification data explicitly simulated; no network discovery or external notification delivery.
- Add inventory diagnostics for IP syntax, duplicate addresses/IDs and required fields; do not send network probes.
- Add device inventory CSV export and status summary using local demo records.
- Consolidate automatic develop preview tag/release publication into the successful installer workflow; keep tag-based rebuild as manual recovery only.

A phase is DONE only after implementation, tests, documentation and acceptance criteria pass.

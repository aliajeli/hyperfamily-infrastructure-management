# Changelog

## 0.5.22 — Dashboard and inventory UX accuracy

### Improved
- Replace hard-coded dashboard activity claims with a transparent summary derived from the current local inventory and demo job queue; remove misleading router-check and agent-heartbeat events.
- Include every registered branch in the device branch filter, including branches with no assigned devices, while retaining legacy inventory branch values.
- Add pressed-state semantics to inventory and notification filters and provide a clear, actionable empty state when inventory filters return no results.
- Report the full registered branch count rather than only branches currently represented by devices.
- Compact the sidebar further in very short desktop windows so all navigation destinations remain visible without an internal scrollbar.

### Notes
- UI/UX and local-data accuracy only; no backend, discovery or network operations were introduced.

## 0.5.21 — Safer report exports

### Improved
- Keep generated CSV object URLs alive briefly after the browser receives the download click, then revoke them to avoid interrupting downloads.
- Append the temporary download anchor to the document before clicking and remove it immediately afterward.
- Neutralize spreadsheet formula prefixes in exported values to reduce CSV formula-injection risk when files are opened in spreadsheet software.

### Notes
- Report export UX and output safety only; no backend, discovery or network operations were introduced.

## 0.5.20 — Dashboard sample-data clarity

### Improved
- Remove the inert dashboard period selector and present the chart window as a non-interactive sample label.
- Calculate the displayed sample availability average from the chart series instead of showing an unrelated fixed percentage.
- Identify the dashboard chart as illustrative data for assistive technology and clarify its time range.
- Replace the misleading refresh action with a clear local-demo data indicator; no live refresh is implied.

### Notes
- UI/UX accuracy only; no live monitoring, discovery or network operations were introduced.

## 0.5.19 — Interaction reliability and updater feedback

### Improved
- Prevent an earlier toast timeout from dismissing a newer notification.
- Handle update check, download and install promise failures in the UI and surface actionable error state instead of unhandled rejections.
- Revert the automatic update toggle when persisting the preference fails.
- Prevent update actions from being triggered in incompatible updater states and improve busy-state feedback.

### Notes
- UI/UX reliability only; no live monitoring or remote network operations were introduced.

## 0.5.18 — Data-driven dashboard and responsive interaction polish

### Improved
- Replace the fixed notification badge with an alert count derived from current device attention states and queued/running demo jobs.
- Calculate online device percentage and operational branch ratio from the local inventory instead of presenting fixed percentages.
- Clarify dashboard status labels so sample trends and attention states are not presented as live or critical telemetry.
- Improve dense-width layouts, mobile page reflow, disabled-control feedback and keyboard focus visibility for scrollable content.

### Notes
- UI/UX and demo-data accuracy only. No live monitoring, discovery, backend or remote operations were added.

## 0.5.17 — Flexible desktop window sizing

### Improved
- Allow the Windows desktop application to resize down to 900px wide while retaining the compact navigation layout.
- Compress sidebar navigation and hide the non-essential help card in shorter windows so all workspace destinations remain visible without an internal sidebar scrollbar.

### Notes
- Presentation and window-layout refinement only. No backend, discovery or live infrastructure operations were added.

# Earlier releases

## 0.5.16 — Release tag integrity

### Fixed
- Create each channel release and its Git tag against the exact commit that triggered the workflow before electron-builder uploads installer assets.
- Prevent GitHub's default-branch commit from being used as the tag target for Develop and Beta releases.

### Notes
- Existing releases are left unchanged. This corrects tag provenance for newly published versions.

## 0.5.15 — Topology relationship visualization

### Improved
- Add visible branch connector lines from the central workspace to each branch card in the logical topology preview.
- Adapt connector geometry for three-column, two-column and narrow single-column layouts.

### Notes
- Presentation-only topology refinement. Connections remain illustrative; no LLDP, CDP, SNMP or network discovery is performed.


## 0.5.14 — Accurate workstation information

### Fixed
- Remove hard-coded management workstation IP and application port values from Settings; they were not detected from the running system.
- Show truthful desktop runtime, local profile storage and GitHub Releases update-service information.
- Label updater failures explicitly as `UPDATE FAILED` instead of the generic update-service state.

### Notes
- Settings and UI accuracy refinement only; no backend, networking or live infrastructure operations were added.


## 0.5.13 — Keyboard-accessible dialogs and command navigation

### Improved
- Move keyboard focus into every modal and command dialog when it opens, and restore focus to the invoking control when it closes.
- Keep Tab and Shift+Tab navigation inside the active dialog and support Escape to close it.
- Prevent background page scrolling while a modal or command palette is open.
- Expose the command palette as a searchable listbox with a programmatically announced active option.
- Add a persistent visual highlight for the command palette keyboard selection.

### Notes
- UI accessibility refinement only; no backend or live infrastructure operations were added.

## 0.5.12 — Accessible dialog and status feedback

### Improved
- Expose add/edit dialogs with dialog semantics and programmatic accessible names.
- Label icon-only dialog close controls for assistive technology.
- Announce updater state changes and transient application feedback through polite live regions.
- Expose the selected update channel and current navigation destination to assistive technology.
- Give the automatic update toggle an explicit accessible name and improve keyboard focus and touch targets.
- Add forced-colors focus and status treatments.

### Notes
- UI accessibility refinement only; no backend or live infrastructure operations were added.

## 0.5.11 — Narrow viewport and responsive layout corrections

### Fixed
- Remove the forced 1024px minimum page width so the interface can render at mobile viewport sizes.
- Keep inventory and report tables inside their own horizontal scroll containers instead of widening the whole application.
- Reflow compact headers, filters, notification rows, diagnostics, modals and update telemetry on narrow screens.
- Improve spacing and control sizing at 480px and 360px breakpoints.

### Notes
- UI/UX-only correction; no backend, discovery or live infrastructure operations were added.

## 0.5.10 — Responsive refinement and navigation accessibility

### Improved
- Add accessible labels and native hover titles to compact icon-only navigation items.
- Refine topology and update-center layouts for narrow mobile viewports, including branch summary cards, channel selection and download telemetry.
- Keep small-screen controls readable without horizontal overflow.

### Notes
- UI/UX-only refinement; no network discovery or live infrastructure operations were introduced.


## 0.5.9 — Navigation, topology and updater progress

### Improved
- Restyle application scrollbars with compact, rounded tracks and consistent hover states.
- Compact the sidebar navigation so all workspace destinations remain visible without an internal scrollbar.
- Rebuild the topology view around the registered branch directory, including branches with no assigned devices and per-branch health summaries.
- Redesign Settings into a structured workstation and update center with clear channel selection and status.
- Display update package size, downloaded bytes, remaining bytes and a live download progress bar using Electron updater transfer events.

### Notes
- Update transfer values are sourced from electron-updater metadata and download-progress events. Topology remains an illustrative local demo and does not perform network discovery.


## 0.5.8 — Complete workspace page design

### Improved
- Give Terminal, Remote Desktop and Help Center dedicated responsive workspace layouts instead of generic placeholder panels.
- Add clear, non-operational connection previews for SSH/PowerShell, RDP/Winbox and the future secure session workflow.
- Add searchable Help Center topic cards for inventory, monitoring, updates, security and reporting.
- Standardize page descriptions, workspace status in the top bar and page-specific inventory search.
- Improve device inventory context with matching-result counts and online/attention summaries.
- Refine branch cards, settings layout, page hierarchy, hover feedback and responsive workspace layouts.
- Make the Monitoring attention summary reflect the current demo inventory instead of a fixed number.

### Notes
- This is a UI/UX-only increment. Terminal and remote access remain disabled previews; no command or remote session is executed.


## 0.5.7 — UI/UX redesign

### Improved
- Rework the application visual hierarchy with a consistent typography scale, higher contrast, clearer spacing and more legible controls.
- Replace the forced 1024px minimum viewport with responsive layouts for desktop, tablet and narrow screens.
- Keep the navigation rail available while scrolling and make the application header sticky.
- Reduce unnecessary vertical space in dashboard cards, charts, banners and page sections.
- Restrict the global Add Device action to the Devices page and Add Branch to the Branches page.
- Replace the dashboard's duplicate Add Device shortcut with a direct route to device inventory.

### Notes
- This increment is a visual and interaction redesign only. It does not introduce backend, database or live network functionality.


## 0.5.6 — Branch registry management

### Added
- Add, edit and delete local demo branch records with stable branch IDs.
- Store warehouse ID, manager and deputy contact fields, and up to three branch link references.
- Persist branch records independently in local application storage.
- Calculate branch device counts, online availability and attention state from the current inventory instead of fixed sample numbers.
- Use registered branches as the branch selector source when adding or editing devices.
- Prevent deleting a branch while inventory devices are still assigned to it; renaming a branch updates those local device references.

### Notes
- Branch records remain local demo data. No WAN, router, warehouse or remote system configuration is performed.


## 0.5.5 — Inventory form validation

### Improved
- Validate IPv4 addresses before adding or editing a demo device.
- Prevent assigning an IP address already used by another inventory record.
- Require a non-empty device name and branch, and trim user-entered values before saving.
- Allow selecting the device type directly in the Add Device dialog.
- Reuse one device-type catalog across add and edit forms.


## 0.5.4 — Inventory data integrity

### Fixed
- Generate the next available demo device ID instead of deriving it from the current record count, preventing duplicate IDs after deletions.
- Validate persisted demo inventory before loading it; malformed or structurally invalid local data falls back to the seed dataset.
- Handle browser-profile storage write failures without crashing the demo UI.


## 0.5.3 — Persistent demo notifications

### Improved
- Preserve notification read/unread state in the local application profile when navigating between pages or restarting the app.
- Keep notification persistence local to the current Electron profile; no backend or external service is used.


## 0.5.2 — Update status and version accuracy

### Improved
- Display the actual packaged application version reported by Electron instead of a hard-coded demo version.
- Keep the selected update channel unchanged if the main process rejects a channel switch.
- Prevent channel changes while an update check, download, or installation handoff is in progress.
- Show a clear unsupported-state message when update controls are unavailable in an unpackaged build.
- Clean up the updater status subscription when the settings view is unmounted.
- Render the current date and Electron-reported application version in the application shell instead of stale hard-coded values.

## 0.5.1 — Command palette and interaction polish

### Added
- Open a searchable navigation command palette with Ctrl+K (or Cmd+K on macOS); press Enter to open the first matching page and Escape to close.
- Added animated command-palette entry, staggered content transitions and refined hover/press feedback across key demo views.
- Respected reduced-motion preferences so users who disable animation retain accessible interactions.

### Fixed
- Aligned the package base version and visible application version with the 0.5.x changelog.


## 0.5.0 — Three-channel update manager

### Added
- Select Main, Beta, or Develop from Settings; selection persists across restarts.
- Manually check for updates, inspect availability, start download, monitor progress, and explicitly restart to install.
- Enable or disable automatic update checks; the interval is 60 minutes.
- Store updater preferences in the Electron user-data directory, outside the application installation.
- Publish feature releases from all three branches to their matching update channels.

### Notes
- Main is the stable stream; Beta and Develop are prerelease streams.
- Switching channels may offer a lower version number; the updater is configured to permit intentional channel changes.
- Update checks require outbound HTTPS access to GitHub Releases. The demo app remains usable when offline.

# Changelog

## 0.4.0 — Develop preview

This release introduces the first in-app update path and improves device inventory management.

### Added
- **Automatic develop-channel updates:** the packaged Windows app checks GitHub Releases shortly after startup and every six hours while it remains open.
- **Background update downloads:** available updates download without interrupting work, followed by a prompt to restart and install.
- **Offline-safe update checks:** if GitHub is unreachable, the app continues running normally and retries later.
- **Device inventory editing:** edit a device's name, type, IP address, branch and simulated status.
- **Device inventory deletion:** remove a local demo record after confirmation.
- **Compound inventory filters:** filter devices by status, branch and device type, and clear filters in one action.
- **Update publishing assets:** develop releases include the NSIS installer and the update metadata/blockmap files used by electron-updater.

### Notes
- This is still the Phase 0 demo; device changes remain local and no live network operation is executed.
- The updater requires outbound access to GitHub Releases.
- Existing 0.3.0 installations need this updater-enabled 0.4.0 installer once. Subsequent develop-channel updates install from inside the application without manually downloading an installer.

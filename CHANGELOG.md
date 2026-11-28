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

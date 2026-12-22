HyperFamily Infrastructure — Windows x64 release installer

This installer deploys the browser-based application and its local Windows Service.
It does not install or launch Electron, Docker, or a separate database server.

Install:
1. Run the setup EXE as Administrator.
2. Allow the installer to configure and start the Windows Service.
3. Open http://127.0.0.1:4317/ in a browser on this PC.
4. Create the initial administrator account on first launch.

The service is intentionally bound to loopback. LAN access is disabled until the security
and HTTPS acceptance gates are complete. Branch/device inventory is persisted in SQLite.

Native Application Launcher:
- The installer deploys HyperFamily.Launcher.exe and registers the hyperfamily-launcher URI handler.
- The launcher runs as the signed-in Windows user, not as the LocalSystem service.
- Open Settings > Device Access and choose Browse for Winbox or Browse for TeamViewer.
  Windows opens its native file picker; the selected executable path is stored locally
  under %ProgramData%\HyperFamily\Infrastructure\launcher\config.
- The server service signs one-time launch tickets using a private RSA key stored in a
  SYSTEM/Administrators-only folder. The launcher validates the ticket with the public key.
  Executable paths and passwords are never sent in launch URLs.
- Winbox is started with the device's management IP and configured port (default 2121).
  TeamViewer is started with its partner ID; authentication remains inside TeamViewer.
- Each Windows workstation must have the relevant program installed and configured locally.
  The current application listener remains loopback-only, so browser and service run on
  the same PC until the separate LAN/HTTPS acceptance gate is completed.

Uninstall:
Use Windows Apps & Features. The service is removed, while application data under
%ProgramData%\HyperFamily\Infrastructure is preserved.

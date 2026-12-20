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

Winbox:
- Open Settings > Device Access and click Browse for Winbox.
- The browser opens its standard file chooser. Select winbox.exe or winbox64.exe.
- The selected file is validated and copied into %ProgramData%\HyperFamily\Infrastructure\winbox.
  The original file is not modified. The browser does not disclose the source file's absolute
  path, so HyperFamily keeps an application-managed local copy.
- The installer registers the hyperfamily-winbox URI handler machine-wide. Open in Winbox
  starts the configured executable in the interactive desktop session.
- Because the service currently listens only on 127.0.0.1, the browser and service must run
  on the same PC.

Monitoring jobs, topology and remote-desktop screens remain limited by their documented acceptance gates.

Uninstall:
Use Windows Apps & Features. The service is removed, while application data under
%ProgramData%\HyperFamily\Infrastructure is preserved.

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
Monitoring, jobs, topology and remote-access screens remain demonstrative; no live network
operations are enabled.

Uninstall:
Use Windows Apps & Features. The service is removed, while application data under
%ProgramData%\HyperFamily\Infrastructure is preserved.

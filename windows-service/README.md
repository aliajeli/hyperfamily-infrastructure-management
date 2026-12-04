# Windows Service Host

This project hosts the browser application as an unattended Windows Service. It does not create a desktop window, launch a browser or use Electron.

## Deployment layout

The service executable expects the following files beside it:

- runtime/node.exe — bundled Node.js 22 runtime.
- backend-dist/main.js and the compiled backend modules.
- node_modules/ — production Node dependencies, including native SQLite and Argon2 modules.
- wwwroot/index.html and the Vite production assets.
- backend/db/migrations/0001_core.sql — versioned database migrations.

The SQLite database is stored under %ProgramData%\HyperFamily\Infrastructure\hyperfamily-web.sqlite. It is not stored in the install directory.

## Runtime behavior

- The Windows Service supervises the NestJS child process and restarts it with bounded backoff if it exits.
- Service stop closes the child process standard input; the Node host handles EOF and closes Nest gracefully. A timeout falls back to terminating the child process tree.
- The backend binds only to 127.0.0.1:4317. LAN binding is deliberately unavailable.
- The host URL is http://127.0.0.1:4317/.
- HTTP is used only for host-local preview. Do not expose this listener to a LAN. HTTPS, durable rate limiting and Firewall acceptance remain mandatory before LAN access.
- The service runs under the Windows Service default identity unless the installer is extended with an explicitly reviewed service account and ACL policy.

## Build and smoke test

The Windows CI workflow builds the service self-contained for win-x64, stages the web/backend/runtime payload and installs it temporarily on a Windows runner. It checks the health endpoint and the served browser entry point, then stops and removes the test service.

Install and uninstall helpers require an elevated PowerShell session. Uninstall deliberately leaves ProgramData application data untouched.

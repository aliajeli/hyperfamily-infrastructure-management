# Repository and Engineering Rules

1. Keep exactly three long-lived branches: main, beta and develop. Do not create additional branches.
2. Develop features on develop; promote reviewed changes through the agreed release flow.
3. Keep no more than one open pull request. Preserve existing PR #1 from develop to beta.
4. Update README and relevant guidelines whenever product behavior, architecture or delivery status changes.
5. Never mark work DONE until implementation, automated tests, documentation and relevant Windows acceptance criteria are complete.
6. The production product is browser-only. Electron is retired legacy code and must not be built, packaged, launched, tested as a deliverable or published.
7. Backend services run unattended as Windows Services; users interact only through a standard browser. No desktop windows, tray apps or embedded browsers.
8. Keep backend loopback-only until HTTPS, authentication, origin/CSRF controls, durable rate limiting and Windows Firewall behavior pass acceptance.
9. Do not enable discovery, network polling, device APIs, endpoint agents or remote commands without dedicated approved implementation and tests.
10. Do not store credentials or secrets in source control, browser storage, logs or URLs.
11. Preserve application data on upgrade and uninstall by default. Never overwrite or delete legacy SQLite database automatically.
12. Keep UI language English and use approved HyperFamily brand palette.
13. Prefer accessible controls, explicit error states and recoverable user workflows.
14. Release notes must describe real user-visible changes; do not publish empty or misleading releases.
15. CI must validate backend, frontend, security/integration tests and Windows Service/web installer behavior. An Electron build is not an acceptable substitute.
16. Work on develop, never force-push, verify expected branch SHA before updates and keep changes coherent.
17. Distinguish implemented, automated-tested and Windows-accepted states in progress reports.

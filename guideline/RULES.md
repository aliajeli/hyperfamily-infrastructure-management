# Repository and Engineering Rules

1. Keep exactly three long-lived branches: main, beta, and develop. Do not create additional branches.
2. Develop features on develop; promote reviewed changes through the agreed release flow.
3. Keep no more than one open pull request at a time.
4. Update README and relevant guideline documents whenever product behavior, architecture, or delivery status changes.
5. Never mark work DONE until implementation, tests, documentation, and acceptance criteria are complete.
6. Phase 0 is a mock/demo. Never issue real network, device, endpoint, or credential operations.
7. Mark simulated values and actions with a visible DEMO indicator; do not imply mock results are live telemetry.
8. Do not store credentials or secrets in source control, browser storage, logs, or URLs.
9. Preserve application data on uninstall by default.
10. Keep UI language English and use the approved HyperFamily brand palette.
11. Prefer accessible controls, explicit error states, and recoverable user workflows.
12. Every published channel release must describe its user-visible changes or fixes in the release notes; do not publish an empty or misleading release.
13. Every code push to main, beta, or develop publishes to that branch's matching update channel. Documentation-only changes excluded by workflow path filters do not trigger packaging; manually dispatched runs publish only when explicitly requested.
14. Develop and beta releases use SemVer prerelease versions and include installer, updater metadata and blockmap assets. Main releases use stable versions and must remain isolated from prerelease channels.
15. The packaged Windows app checks the selected main, beta, or develop channel at startup and every 60 minutes when enabled. Downloads are explicitly operator-triggered, and installation requires an explicit restart action. Update failures must never block normal app startup or local operation.
16. Beta and main builds must not publish to the develop update channel.
17. The manual recovery workflow is artifact-only and must not create a second automatic release path.
18. Release workflows require contents: write permission and must not publish if the installer or update metadata is missing.

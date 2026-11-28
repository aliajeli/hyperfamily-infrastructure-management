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
12. Every develop-channel release must contain at least one user-visible feature or capability; release notes must explain what changed and how to use it.
13. Automatic develop releases are gated to Conventional Commit feature messages (`feat:` or `feat(...):`). Fixes and maintenance commits run build validation but do not publish a featureless release.
14. Develop releases use SemVer prerelease versions in the form 0.X.Y-develop.RUN_NUMBER and include installer, updater metadata and blockmap assets.
15. The packaged Windows app checks the selected main, beta, or develop channel at startup, downloads updates in the background and asks before restarting to install. Update failures must never block normal app startup or local operation.
16. Beta and main builds must not publish to the develop update channel.
17. The manual recovery workflow is artifact-only and must not create a second automatic release path.
18. Release workflows require contents: write permission and must not publish if the installer or update metadata is missing.

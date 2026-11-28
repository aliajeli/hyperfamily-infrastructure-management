# Repository and Engineering Rules

1. Keep exactly three long-lived branches: main, beta, and develop. Do not create additional branches.
2. Develop features on develop; promote reviewed changes through the agreed release flow.
3. Keep no more than one open pull request. Close the existing PR before opening another.
4. Update README and relevant guideline documents whenever product behavior, architecture, or delivery status changes.
5. Never mark work DONE until implementation, tests, documentation, and acceptance criteria are complete.
6. Phase 0 is a mock/demo. Never issue real network, device, endpoint, or credential operations.
7. Mark simulated values and actions with a visible DEMO indicator; do not imply mock results are live telemetry.
8. Do not store credentials or secrets in source control, browser storage, logs, or URLs.
9. Keep dependencies pinned through the lockfile; review licenses and security before release.
10. Preserve application data on uninstall by default.
11. Keep UI language English and use the approved HyperFamily brand palette.
12. Prefer accessible controls, explicit error states, and recoverable user workflows.
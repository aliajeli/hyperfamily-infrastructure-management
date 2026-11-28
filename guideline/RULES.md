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
13. Successful develop installer builds publish exactly one uniquely numbered prerelease tag (vX.Y.Z-demo.RUN_NUMBER) and GitHub Pre-release. The same workflow owns build, tag and release; do not use a tag-push trigger for a second automatic build. Documentation-only commits do not trigger installer releases. Beta and main pushes build and upload artifacts but do not auto-publish releases.
14. The separate release workflow is manual-recovery-only and must rebuild an explicitly selected existing tag and attach the Windows x64 installer. Never describe an Actions artifact as an official GitHub Release.
15. Release workflows require contents: write permission and must not publish if the installer file is missing.

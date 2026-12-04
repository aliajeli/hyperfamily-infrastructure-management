# Pull request

<!--
HyperFamily uses a three-branch promotion path. Base your pull request on the
branch you are promoting *into*, never on the branch you are promoting *from*:

  arena/* or feature branch  ->  develop     everyday work, reviewed and tested
  develop                    ->  beta        release candidate, tested on a workstation
  beta                       ->  main        production

Never open a pull request from `develop` straight to `main`, and never merge a
pull request whose base is the branch it came from.
-->

## What changed

<!-- One paragraph. What was broken or missing, and what the code does now. -->

## Why

<!--
Link the report, device, screenshot or symptom this addresses. For a device
fix, name the model and firmware: DS-7732NI-K4 running V4.32.116.
-->

## Channel

- [ ] `develop` — normal development
- [ ] `beta` — release candidate for a workstation test
- [ ] `main` — production release (version in `package.json` already bumped and not published)

## Verification

<!-- Paste the commands you ran and their result. "Tests pass" is not enough. -->

```text
npm run backend:build
npm run test:unit            # ... pass / ... fail
npm run test:integration     # ... pass / ... fail
npm run theme:build          # type-check + production build
```

Manual checks, for anything touching a device or a page:

-

## Risk and rollback

<!-- What could this break, and how is it undone? Note any migration. -->

- Migration added: <!-- 00NN_....sql, or "none" -->
- Rollback: <!-- revert the commit / previous release remains installable -->

## Checklist

- [ ] No device or application setting is changed without an explicit instruction.
- [ ] No password, token or key appears in logs, diagnostics, commits or screenshots.
- [ ] A failed API call is never reported as a device being offline.
- [ ] The change is limited to the problem described above.
- [ ] `CHANGELOG.md` has an entry if behaviour changed.
- [ ] `README.md` is updated if a documented behaviour changed.

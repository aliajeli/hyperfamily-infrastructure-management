# HyperFamily Endpoint Agent

Windows Service agent for client computers and POS terminals. It enrolls with
the central HyperFamily application using an operator-issued token, heartbeats
its version and liveness, and answers centrally requested work from a fixed
whitelist (`collect-diagnostics`, `check-update`). It performs no autonomous
scanning, no scheduled jobs and no internet access — only the configured
`centralUrl` is contacted.

**Scope:** clients and POS machines only. Do not install the agent on the
server that runs the central application, and do not install it on virtual
machines unless the existing design for that machine calls for it.

## Build

```powershell
dotnet publish agent/HyperFamily.Agent/HyperFamily.Agent.csproj `
  --configuration Release --runtime win-x64 --self-contained true --output agent-publish
```

The Windows CI workflow compiles this project on every push, so a change that
breaks the agent fails validation before it reaches a release branch.

## Install (manual fallback)

1. On the central application server, open **Settings → Agents** and create an
   enrollment token (valid 24 hours, shown once).
2. On the client, copy `agent-publish\*` to `C:\Program Files\HyperFamily\Agent\`.
3. Copy `agent-config.sample.json` to `agent-config.json` beside the executable
   and fill in `centralUrl` (the central application's address as reachable from
   this client) and the `enrollmentToken`.
4. From an elevated PowerShell in that directory:

   ```powershell
   ..\..\scripts\install-agent.ps1
   ```

   The script registers `HyperFamilyEndpointAgent` as an automatic-start
   Windows Service running as LocalSystem, starts it, and prints the service
   status. `scripts\uninstall-agent.ps1` stops and removes the service; the
   identity file under `%ProgramData%\HyperFamily\Agent` is left in place, so a
   re-install keeps the same agent identity.

5. Back in **Settings → Agents**, confirm the machine appears with a green
   liveness dot after its first heartbeat.

## Administrative accounts (GIG / OKCS)

`agent-config.json` may carry separate administrative accounts for the GIG and
OKCS domains. The agent selects the account that matches **its own domain**
(`Environment.UserDomainName`); the two domains are never treated as trusting
each other, and an unrecognised domain selects nothing. Passwords are stored
DPAPI-protected for the local machine with:

```powershell
..\..\scripts\protect-agent-credential.ps1   # prompts, prints base64
```

The agent never logs a password, never sends it to the central application,
and does not use it autonomously: no current request kind needs it. WinRM is
not used anywhere in this design.

## Security notes

- The agent bearer token is stored DPAPI-protected (LocalMachine) in
  `%ProgramData%\HyperFamily\Agent\agent-state.json` and never logged.
- Enrollment requires a token an operator created in the central application;
  an unconfigured agent cannot enroll itself.
- The central application must be reachable from the client. The server's
  listener is loopback-only until the LAN security gate (HTTPS, firewall
  acceptance) is completed — plan deployment accordingly.
- Agent runtime behavior is exercised through the central protocol tests
  (`tests/agents.test.cjs`); a live Windows client rollout is an operator
  acceptance step and has not been performed in CI.

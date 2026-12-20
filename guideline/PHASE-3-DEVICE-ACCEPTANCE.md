# Phase 3 — Device Integration Acceptance Runbook

This runbook is for operator acceptance on representative company equipment. It is intentionally read-only: do not change router, NVR, camera, switch, domain or endpoint configuration as part of these checks.

## Preconditions

- Install the same candidate build on the central Windows host and retain a verified database backup.
- Keep the central application loopback-only until the Phase 5 security gate is complete. A remote workstation or POS agent cannot enroll against a loopback-only listener; do not work around this by opening an unrestricted firewall rule or binding the service to all interfaces.
- Use dedicated read-only RouterOS and Hikvision accounts where the device supports them. Store credentials only in the application credential form; never paste passwords into tickets or diagnostic output.
- Record application version, device model/firmware, test time and sanitized result. Do not attach credentials, bearer tokens, enrollment tokens or full secret-bearing configuration exports.

## A. MikroTik RouterOS

1. Confirm the device is registered with type **Router**, correct branch and management IPv4 address. Do not register it as a switch.
2. Enter the RouterOS API username/password in the router credential settings and run the connection test.
3. Read device information and verify identity, board model, RouterOS version, architecture, serial, uptime, CPU load, memory and IP addresses against Winbox.
4. Read interface inventory. Compare interface name, type, MAC address, MTU and running state with Winbox. A running interface must be shown as up; a non-running interface as down; absent state must remain unknown.
5. Repeat after a short disconnect/reconnect to verify errors are surfaced and a later read succeeds.
6. Confirm no configuration has changed. The supported integration should issue read-only print requests only; it must not create, edit or remove RouterOS configuration.

**Pass evidence:** sanitized connection result, device identity/version, interface comparison and confirmation that no configuration changed.

## B. Hikvision NVR / camera channels

1. Confirm the NVR is registered with type **NVR**, correct branch and management IPv4 address.
2. Enter the existing NVR account in the application. This changes only the application's stored credential; it must not change the password on the NVR.
3. Run the connectivity/device-info test. Compare model, serial and firmware with the NVR local interface.
4. Run channel discovery. Compare discovered channel count, channel IDs/names and source input mapping with the NVR camera management page.
5. Verify a known connected camera reports online and a deliberately disconnected test camera (if an approved maintenance window permits) reports offline. If the firmware does not publish per-channel state, the application must show **unknown**, not infer offline.
6. Reconnect the test camera and verify the next read returns it to online.
7. Review diagnostics for HTTP status, selected ISAPI document and parse report if channel count differs. Do not enable Basic authentication or alter NVR settings to make the test pass.

**Pass evidence:** NVR model/firmware, expected versus discovered channel count, channel mapping, observed online/offline/unknown state and sanitized diagnostics. Camera MAC addresses are not guaranteed by the InputProxy channel documents; do not treat a missing MAC as an integration failure unless a supported source is explicitly added.

## C. Windows Endpoint Agent — GIG and OKCS

This section is gated by Phase 5. The central listener is intentionally loopback-only today, so a client/POS on another computer cannot reach it until HTTPS, origin/CSRF, firewall and LAN acceptance are complete.

After the security gate is accepted:

1. Build/publish the signed-off agent payload and install only on approved Windows clients/POS terminals. Do not install on the central application server.
2. Create a short-lived enrollment token in **Settings → Agents**. Use it once, on the intended endpoint, then revoke any unused token.
3. Verify the endpoint appears with the expected hostname, OS, domain and agent version, and that heartbeat changes its liveness to online.
4. Test a GIG-joined endpoint and an OKCS-joined POS separately. Confirm the agent selects only the matching configured domain account; an unknown domain must not select either account. Do not assume GIG and OKCS trust each other.
5. Request only the supported whitelisted operations: diagnostics collection and update check. Confirm the request is delivered once, the result is returned once, and the audit record contains no bearer token or password.
6. Stop the service and verify the endpoint becomes stale/offline after the heartbeat window; restart it and verify heartbeat recovery.
7. Confirm no WinRM, internet access, autonomous scanning or unrequested background task is used.

**Pass evidence:** sanitized enrollment/heartbeat/request IDs, agent version, domain classification, service state and audit verification. Never record enrollment or agent bearer tokens.

## Acceptance record

| Area | Operator | Build | Device / OS | Result | Evidence reference |
|---|---|---|---|---|---|
| RouterOS |  |  |  | Pending |  |
| Hikvision NVR |  |  |  | Pending |  |
| GIG endpoint |  |  |  | Blocked by Phase 5 LAN gate |  |
| OKCS POS |  |  |  | Blocked by Phase 5 LAN gate |  |

Phase 3 must not be marked 100% until RouterOS and Hikvision checks pass on representative equipment and both endpoint-agent domain workflows pass after the LAN security gate. CI success alone is not physical acceptance.

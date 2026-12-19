# Changelog

## 1.1.14 — Endpoint agent foundation, MikroTik RouterOS reads and hourly update checks

### Windows endpoint agents (foundation)
- Added the central agent registry: operator-issued enrollment tokens (24-hour TTL, revocable, hashed at rest), agent enrollment with per-agent bearer tokens stored only as SHA-256 hashes, heartbeats with liveness tracking, and a whitelisted request queue (`collect-diagnostics`, `check-update`) whose answers are shown in Settings → Agents.
- Heartbeats compare the agent build with the central application version and flag update availability; domain reporting selects the GIG or OKCS environment without assuming any trust between the directories.
- Added the .NET 8 Windows Service agent (`agent/HyperFamily.Agent`): automatic startup, one-time enrollment, DPAPI-protected identity and administrative-account configuration, heartbeat/poll loops that only answer centrally requested work, no autonomous scanning and no internet access beyond the configured central URL. The Windows CI workflow compiles the agent on every push.
- Added manual install/uninstall helpers (`scripts/install-agent.ps1`, `scripts/uninstall-agent.ps1`) and a DPAPI credential protector (`scripts/protect-agent-credential.ps1`).
- Agent routes authenticate with the agent bearer only; the Origin guard documents and enforces why the two agent-facing mutations are exempt from browser Origin checks (cookie-free credentials), and agent polling is exempt from the browser throttle while operator routes remain throttled.

### MikroTik RouterOS (read-only)
- Added a binary RouterOS API client (plain TCP 8291 with optional TLS, plain and legacy MD5-challenge logins, bounded replies) that issues only `print`-class commands — identity, resources, addresses and interfaces. No code path can change router configuration.
- Added per-router encrypted credential storage (migration `0028`), `/api/v1/routers` endpoints (sources, info, interfaces, credential test/save/clear with audit events) and a read-only Router details dialog on the branch page showing uptime, CPU, memory, addresses and interface states.
- Tests speak the real protocol against a local mock RouterOS server: plain and challenge login, credential rejection without secret leakage, trap reporting, chunked reply reassembly, encryption-at-rest and a print-only command assertion.

### Update system
- The service now checks its release channel automatically once an hour (first check two minutes after boot): read-only, never overwriting an in-flight download, install or completed notice, recording `lastAutoCheckAt` even when the network is offline. Disable with `HYPERFAMILY_DISABLE_UPDATE_CHECK=1`.

### Quality and UI
- Registered the previously unregistered `switch-vlan-change` suite in `test:unit` so its seven VLAN tests run in CI, and added `routeros` and `agents` suites to the unit run.
- Custom themed scrollbars (Firefox `scrollbar-color`/`scrollbar-width` plus WebKit pseudo-elements) and a global reduced-motion rule across all seven palettes; the sidebar still shows a scrollbar only when its content overflows.


## 1.1.13 — SNMP PVID, port reconciliation and terminal reliability

- Read BRIDGE-MIB dot1dBasePortIfIndex and join it to Q-BRIDGE-MIB dot1qPvid so VLAN IDs are mapped to the correct IF-MIB ifIndex.
- Keep SNMP VLAN unknown when the switch does not expose the bridge/Q-BRIDGE tables; never reuse an old CLI VLAN as if it were SNMP evidence.
- Canonicalize long and abbreviated Cisco interface names before persisting SNMP rows to avoid duplicate observations for the same physical port.
- Show the SNMP PVID in the switch's SNMP read table and add parser coverage for non-identical bridge-port and ifIndex values.
- Store the latest SNMP interface set in its own snapshot table. A later CLI refresh cannot remove the SNMP observation used by the manual-vs-SNMP comparison.
- Enforce a hard 24-session terminal limit. When all sessions are active, new sessions are rejected and their temporary resources are closed; eviction of an older closed session now performs cleanup before removing it from the in-memory registry.
- Distinguish SNMP PVID from CLI Access VLAN in the port details, SNMP results and comparison dialog.

## 1.1.12 — Manual vs SNMP port reconciliation

- Record whether the latest interface observation came from the Cisco CLI or SNMP.
- Add a read-only comparison between manually documented port status/VLAN values and the latest SNMP observations.
- Display matched ports, status/VLAN mismatches, ports missing from either inventory and ambiguous port-number matches. The comparison never modifies manual data.

## 1.1.11 — Port enrichment persistence and validation

- Corrected the interface upsert so optional PoE observations are only replaced when the switch successfully answers the PoE command; unsupported commands no longer overwrite the last known PoE state.
- Added end-to-end mock-switch coverage for Cisco port-mode/VLAN details, EtherChannel membership, STP role/state, PoE values, port-security, CDP/LLDP neighbor identity and err-disabled causes.
- Verified optional read semantics: command rejection preserves the last successful observation; an accepted empty table clears stale observations.

## 1.1.10 — Expanded IOS-XE port observability

- Collect and persist EtherChannel member mappings, spanning-tree role/state, PoE operational state/power/device/class/maximum power, per-interface port-security status and CDP/LLDP neighbors when the switch exposes those read-only tables.
- Normalize long and abbreviated IOS-XE interface names so observations from different command outputs are joined to the same port.
- Extend port details with neighbor identity/address and PoE/STP information. Database additions are additive and leave manually maintained port notes intact.

## 1.1.9 — Cisco IOS-XE operations, terminal reliability and SNMP

### Cisco IOS-XE-only Switch Manager
- The production adapter registry now exposes Cisco IOS-XE only. Legacy vendor values are normalized to Cisco IOS-XE, while unknown banners do not receive another vendor's write-capable command set.
- Structured port actions are initiated from the switch workflow without a separate Preview screen; the backend still validates the request, builds the CLI commands, executes and verifies the result.
- Switch-port records now carry switchport mode, access/native/allowed/voice VLAN data and err-disabled state/reason when available from IOS-XE.

### Terminal reliability
- Ordered WebSocket input queues prevent snippets and keystrokes from being sent while a socket is still connecting.
- Reconnect uses bounded exponential backoff with jitter.
- A structured operation locks the borrowed terminal session against interleaved manual input.
- Enforced a 24-active-session per-user limit and removed raw one-line input from audit JSON. SSH host-key pinning remains in place.

### SNMP monitoring
- Added encrypted per-switch SNMPv3 authentication/privacy credential storage (SHA/AES) and legacy SNMPv2c read-community compatibility.
- Added read-only sysDescr/system, IF-MIB and IF-X-MIB reads for registered Cisco IOS-XE switches.
- IF-X-MIB Counter64 varbinds are decoded from their raw eight-byte BER payload and retained as exact decimal strings when beyond JavaScript's safe integer range.
- Successful manual reads and opt-in scheduled reads update observed interfaces and append counter snapshots to interface history. Polling is disabled by default, configurable per switch from 30 seconds to 60 minutes, and bounded to three concurrent sessions. SNMP SET is not implemented.

### User interface
- Added seven persistent global themes: HyperFamily Light, HyperFamily Dark, Midnight Blue, Graphite, Ocean, Emerald and Sandstone.
- Port operations now use a single Apply action and display verified per-port results rather than requiring a separate Preview step.

## 1.1.8 — The port map looks like the switch, and the VLAN list is editable

Thirteen changes reported from use, all about the screen standing between the
operator and the hardware.

### Twenty-eighth review: IOS `#` is not always privilege 15, and the first terminal prompt is ready without Enter

The Telnet transcript showed `FMR-SWA-05-074#`, yet `show privilege` reported level 8; after manually entering `en` and the enable password, it reported level 15 and port configuration worked. IOS can therefore show `#` below the privilege required for configuration. The earlier fix only checked for a fresh prompt and still treated every `#` as fully privileged.

Cisco sessions now query `show privilege`, enter `enable` from `#` when below level 15, and verify level 15 before any port-change commands are sent. A second timing fault was found from the user's follow-up: the Telnet channel replays its current prompt when a listener subscribes, so the helper could send `enable` from that replay and then unconditionally send a blank Enter. On IOS that Enter can be consumed as an empty enable password before the real secret. The helper now skips the nudge when a prompt was already replayed, so the stored secret is the first response to `Password:`. The terminal also refreshes the prompt after the login transcript, so the operator does not need to press Enter to start typing. The Telnet login handshake in `telnet.client.ts` remains untouched. Regression coverage models an IOS session that starts at privilege 8, verifies the automatic escalation to 15 with exactly one password attempt, and confirms the prompt is ready after opening.

### Twenty-seventh review: the telnet screen types again, the switch's own refusal is named, and both port menus land in the side terminal

Reported as one round: the telnet connection is **working and must not be touched**; SSH typing
works fully, but on **telnet only one character can be typed and then the screen freezes**
(pressing Enter instead of the first character makes it work); enabling/disabling a port fails on
**both** paths — the right-click transcript shows `[previewing enable on Fa0/37]`, three
`terminal length 0` lines, `Command authorization failed.`, then `show running-config`,
`configure terminal`, `interface Fa0/37`, `no shutdown` and `end` each answered
`% Invalid input detected at '^' marker.`, closing with "The device did not accept the change";
the selection bar above the port fails the same way — **port operations must run in the side
Terminal in both cases**; and the side terminal's open/close effect "is not beautiful at all".

- **The one character was the echo.** A real vty echoes each keystroke the moment it arrives, so
  after the first character the screen reads `Switch#a` — and the terminal judged "am I at a
  prompt?" by that screen. The echo broke the match, every following keystroke was handed to the
  login's input path, and that path **dropped settled input on the floor**: one character typed,
  then silence — exactly the report (SSH never shared the path). The handshake is untouched: once
  the login has settled, anything typed at a screen that is not asking for an account now goes
  straight to the switch, and the login's input path only ever *holds* bytes for the pump to
  flush at the prompt. The mock gained a `charEcho` option — per-keystroke echo, the way a real
  device has — because line-at-a-time echo had been hiding the fault; the new test types
  `s`, `h`, `o`, `w`, Enter as five separate keystrokes and fails on the old code with the
  device having seen nothing after the login.
- **The refusal was the switch's own command authorization — and the app now says so.** The wire
  was captured byte for byte during a borrowed change: pure ASCII, exactly the previewed
  commands. `% Invalid input detected at '^' marker.` on commands that are plainly valid, mixed
  with `Command authorization failed.`, is how a switch answers when the account's AAA/TACACS
  command set does not include the command (or the session's privilege is below it) — published
  Cisco transcripts show this asymmetry with a `#` prompt. The failure message now names the
  device's own words, explains that the account's **command authorization (AAA)** refused the
  command, and says what to do: extend the command set for this account — `configure
  terminal`, `interface …`, `no shutdown`, `show running-config` — or run the change with an
  account that may configure the switch. `Command authorization failed.` was also added to the
  adapters' generic error patterns (it reads like a plain sentence, so probes used to believe
  a refused command had succeeded), and the prepare line is announced once instead of three
  times.
- **Both menus land in the side terminal.** The selection bar's Enable/Disable/VLAN used to open
  the operation dialog — a different route than the right-click menu, which opens the side
  terminal's form. Both now go through the same path: the sidebar opens with the action
  preloaded, its **Send** still gated on the switch's own privileged prompt, and the commands
  print on the session the page is already holding. The form carries the whole selection — a
  single right-clicked port stays a port picker, a multi-port selection shows as one entry and
  changes every port it names, in one preview, on the one screen.
- **The panel settles instead of slamming.** The open/close keeps its single transform (and the
  tab that rides it), but now eases out over a slightly longer beat — expo-out, so the panel
  *arrives* at its edge — while the contents fade in behind the leading edge and out first on
  the way back, which is what gives the movement its depth. Motion-reduce still switches the
  whole thing off.

Baseline: `npm run test:unit` **361 tests, 360 pass, 0 fail, 1 skipped**; Switch Manager HTTP
integration green (including the two new telnet regression tests); `tsc` backend + theme and
`theme:build` clean.

### Twenty-sixth review: the switch speaks first, the re-ask is the answer, and a no-login shell still enables

Reported as one round: the internal Switch Terminal **cannot log in automatically** — the telnet
connection to the Cisco switch opens, but the operator must type the username and password by hand
before the terminal is usable; the same account typed by hand works every time. The investigation
traced credentials from the connection dialog through the session API into the telnet handshake —
they arrive intact — and classified the fault as **prompt detection**, with two device shapes
failing in the handshake itself: a device that **re-asks** `Username:` when a line's ending is wrong
(correct account sent five times, then *"press Log in by hand"*), and a device that **counts the
client's own opening line as a failed attempt** (`% Login invalid` before any configured credential
was ever sent) — while a hand-typed session, which never sends such a line, walks straight in.

- **The switch speaks first.** The connection used to open by writing a line of its own — a nudge
  for servers that wait for one line — straight into whatever the device was showing, including a
  live `Username:` prompt. A build that counts empty lines at a login prompt answers
  `% Login invalid`, and the automatic login died on the client's own byte. The nudge is now armed
  rather than sent: it goes out only while the device has said **nothing at all** (1 s of
  silence, cancelled by any data, settle or fail). Every switch that greets on connect never sees
  it; a server that truly waits for a line still gets one — silence is the signal, the greeting
  stops it.
- **The re-ask is the answer.** The line-ending flip (`\r\n` ⇄ `\r`) waited for 2.5 s of device
  *silence* — but a device that drops a wrongly-ended line keeps talking: it re-asks `Username:`,
  so the timer never fired and the account was sent five times with the same wrong ending. The
  prompt itself is now the data: a second `Username:`, a second login `Password:`, or a second
  enable `Password:` flips the ending once, immediately, and resends — no fixed delay as the
  primary sync, exactly as the silence watch remains the fallback for a device that says nothing.
- **A rejection now needs an answer to refuse.** `REJECTION` matched anywhere in the stream —
  a banner mentioning `access denied`, the refusal of the opening line — before any credential
  existed to be refused, and the failure message blamed the stored account. A rejection counts
  only when an answer was actually sent (`userAnswers`, `passwordAnswers` or the enable secret);
  from there it is handled exactly as before, including the one-time alternate-password retry.
- **The password is bounded like the username.** Five answers, then the same actionable
  *"press Log in by hand"* message — a re-asking password prompt now fails loudly instead of
  riding the ready timeout to an unrelated *"went quiet"*.
- **A no-login shell still enables.** Scenario D+E: a device that opens `Switch>` with no
  authentication used to settle there even with an enable secret on file — the operator had to
  type `en` by hand. The enable step now runs from that first `>` too: `enable` → `Password:` →
  stored secret → `Switch#`, inside the same handshake.
- **The slow enable answer.** When the `enable` line arrived but the *secret* line was dropped,
  the silence watch used to resend `enable` — which a device waiting at `Password:` reads as the
  secret and refuses (`% Bad secrets`) on a device that was merely slow. It resends the secret
  now, answering the prompt actually showing.
- **Tests.** `tests/telnet-autologin.test.cjs` maps all ten acceptance scenarios onto real
  conversations (username/password, password-only, no-auth, automatic enable, wrong username,
  wrong password, wrong enable secret, connection timeout, negotiation, sequential commands) plus
  the two field shapes above as diagnostics; the mock gains `noAuth` and `rejectEmpty`. All
  twelve pass, `telnet-transport` stays 23/23, unit 349 (348 pass, 1 skipped) and integration
  3/3.

### Twenty-fifth review: the tab rides the panel, a restarted login answers itself, and a change configures itself in one go

Reported as one round: the open/close button must sit on the **left edge of the side panel and move
with it** when the panel opens and closes — not parked at the viewport corner — with a **beautiful,
professional animation**; telnet **still broken**: after the terminal opens the screen shows
`Username:[logging in over TELNET] [password sent] en [enable password sent] % Authentication failed`,
the switch asks for the username **again**, and typing the account **freezes** (nothing appears
until Enter); a port change is **too slow** — it first waits on `show running-config`, sends each
line and only the next after a pause, and still needs `en` + the enable password **typed by hand**;
and the standing rule: *when the switch asks, answer it* — `Username:` → the stored account,
`Password:` → the stored password, a granted `>` → `en`, the enable `Password:` → the stored enable
secret — handled as a matter of course, not per report.

- **The tab rides the panel.** The **Terminal** tab is now a child of the panel, hanging on its
  **left** edge (`-translate-x-full`), so opening and closing carries the control across the screen
  with the panel instead of leaving a button fixed at the viewport's corner. The panel is always
  mounted and slides between `translate-x-0` and `translate-x-full`; closed, it is `invisible`
  (out of the accessibility tree too) with the tab overriding `visible pointer-events-auto`, so the
  way back in is always shown and clickable.
- **The animation.** One transform, `duration-300` on a sheet-style easing
  (`cubic-bezier(0.32,0.72,0,1)`), `transition-[transform,visibility]` so the panel only becomes
  interactive as it lands, and `motion-reduce:transition-none` — no layout work, no jank, and
  reduced-motion preferences are honoured. The chevron still flips, the drag handle and header are
  unchanged.
- **A device that starts its login over.** The reported freeze had a precise cause: once the
  handshake settled (`Switch>` after `en` was refused), the console **stopped reading prompts** —
  a device that prints `% Authentication failed` and asks `Username:` again was answered by
  nobody, and the operator was left typing into a screen that showed nothing until Enter. The
  prompts are answered now, from the stored credentials, without tearing the session down:
  `Username:` → the stored account, `Password:` → the stored password, a granted `>` → `en` **once**
  (a refused secret sets `enableRejected` — never `en` again), `#` → privileged. Every answer is
  bounded (four account answers, six passwords), and the session stays alive: typed commands and
  reads keep working through the restart.
- **Who answers a `Password:`.** A prompt the console did not provoke — the enable question a
  *change* is driving, or a line the operator is typing — is **left to whoever asked it**: the
  console answering it too would put two lines at one prompt, and the loser would be read as a
  command (`% Invalid input detected`). The console only answers passwords it set up itself: the
  account of a login it restarted, or the enable secret it sent `en` for.
- **A change enters privileged mode by itself.** No more typing `en` + the enable password first:
  when the terminal's screen is not at `#`, the change runs the stored enable secret through the
  same session (`enterEnableMode`, 12 s), reads the prompt it reached, and only then refuses — with
  the screen's own answer quoted — if privilege still did not come. The secret may even be stored
  *after* the terminal was opened; it is read at the moment the change runs.
- **The block goes out at once.** The configuration lines are notes first (so every line is on the
  operator's screen) and then **one write** for the whole block — `configure terminal` /
  `interface …` / `shutdown|no shutdown` / `end` — waiting for the prompt that follows the *last*
  line instead of one round trip per line (`runConfigLines`: prompt-count completion, pager
  spaces, timeout reported as a timeout). The verification read and the running-config backup
  keep their own waits (the backup's cut from 30 s to 15 s).
- **One listener per command, detached when it finishes.** The shell channels' `onData`/`onClose`
  now hand back an unsubscribe, and `runInShell`/`enterEnableMode` detach in `finish` — a session
  lives as long as the operator's screen, and handlers that outlived their command kept appending
  to buffers nobody read (the subscribe-time replay is preserved, and a handler detached before
  its replay turn does not hear it).

### Twenty-fourth review: the terminal is a terminal — typed on the screen, resized, and closed by the same tab

Reported as one round: make the sidebar terminal *more beautiful and professional*; send commands
**inside the terminal itself** — typed on the screen like in any other terminal, not from a separate
row of controls; make the width **draggable** with the mouse; close the panel with **the same tab
that opens it**; delete the mini terminal so every command — the header's and the port map's *Read
device*, the right-click port actions (the form moves into the sidebar), the connection pop-up's
typed *Read switch* — runs on the sidebar session; and fix the telnet fault where a login typed by
hand left every command answered *"this terminal is still at its login prompt"*.

- **Typed on the screen.** Keystrokes travel over the session's own socket (the same `input`
  messages the Terminal page types on): the switch's own echo paints the line, Enter sends it, ↑↓
  walks a history kept on this screen (a recalled line is painted locally, and Enter reconciles it
  with the switch's line buffer so what runs is what is shown), a pasted block runs line by line,
  and Ctrl+C clears both sides. The status line still says where the switch is — privileged `#` or
  user `>` — with **Send en** while it sits at `>`.
- **The login that could not finish.** The reported telnet fault had a mechanical cause: a watching
  session refused every keystroke (the mini terminal's rule — the screen said *"finish the login in
  the terminal"* while the terminal refused the typing that would finish it) and a line sent as one
  piece bypassed the console's login state machine, so a hand-typed login never settled — and every
  read and command was refused with *"still at its login prompt"* while the screen showed a good
  `#`. The device's own screen is the evidence now: a tail ending in `#`/`>` means the login is over
  (commands and reads go through, *Save account* works), a tail ending in `Username:` still refuses
  with the step it is stuck on. All typed bytes go through one shared path — during an unfinished
  login the line belongs to the handshake, which now types the account **live, character by
  character** with the device's echo (the reported *"nothing appears until Enter"*), and on a
  hand-typed session every byte is the operator's, with the account captured from the first line
  typed at the login prompt so it can be stored afterwards.
- **The shape.** A proper terminal surface: a header with the switch's name, its transport and a
  live connection badge, the screen as the body, the change form and a single status line. The
  width **drags from the panel's left edge** (340–900 px, remembered as `hf-terminal-sidebar-width`), and the
  **Terminal** tab on the right edge is the only open/close control — the ✕ is gone, and the tab
  floats in the panel's own right gutter so it never covers the screen.
- **One terminal.** `mini-terminal-dialog` is deleted. The header's and the port map's *Read
  device* (and *Read again*) ask the sidebar to read over its session — a request made before the
  screen is ready waits instead of being lost; a right-click on a port opens the sidebar with the
  change form preloaded and **Send** gated on the switch's own prompt; the connection pop-up's
  typed *Read switch* is the one documented exception, because those credentials exist only inside
  that pop-up — it runs one short-lived session of its own and closes it (the Switch Manager's copy
  queues the login and hands the operator to the switch's page, which runs it). `OperationDialog`
  stays and keeps running on the sidebar session. With nothing stored to log in with, the sidebar
  offers **Log in by hand** — a telnet session the console does not log into — next to *Set the
  connection*.
- **Proof (fixture only, no hardware).** The watching-session block now asserts that a typed
  command **reaches** the switch (the old refusal assertion is inverted — it contradicted this
  round's instruction), and a new end-to-end block covers the reported fault: a telnet switch with
  no username → reading over the session is refused with *"login prompt"* → the account is typed
  character by character over the socket → the console's handshake answers the password and `en`
  (the fixture receives `admin`, `switch-pass`, then is privileged) → a typed `show version`
  reaches the device → the read over the same session returns 2 ports with no problem → *Save
  account* stores `admin`.

### Twenty-third review: the switch has a terminal sidebar, and everything goes through it

Reported as one flow: *when I click a switch in Switch Manager, a session to that switch opens as a
terminal page in a sidebar from the right — closed by default, open and closed with one click; every
command sent to the switch goes through that session; every command and answer is printed there; and
a command can be sent by hand from inside that terminal.*

- **The sidebar.** The switch page opens the session the moment it opens (the console performs the
  login and `en` and records every step), while the sidebar itself stays closed: one slim **Terminal**
  tab sits on the right edge, and one click opens the panel — transcript, status, hand-typed command
  line — and one click closes it again. The session is released when the page is left. A switch with
  no stored password gets an explanation and the connection pop-up instead of a login that cannot
  happen; a failed opening gets *Try again*.
- **One session, every command.** The read pop-up, the right-click port changes, the selection bar's
  changes and the counters collection now all run on *that* session (a login typed in the connection
  pop-up keeps a session of its own — it exists to try those credentials). The last flow that opened
  a connection of its own was the counters probe; with `terminalSessionId` it borrows the session,
  announces every command onto its screen first, and is refused if the session belongs to a different
  switch. The device-side proof is in the tests: one fixture receives `terminal length 0`, the port
  table and the counters command *on the connection it is already logged in over*, and all three
  appear in that session's transcript.
- **Everything printed.** Commands the console sends are echoed into the transcript before the
  device answers (the read and the change paths already did this); the device's answers stream onto
  the same screen — so the sidebar shows the login, `en`, every command and every answer, in order,
  from the first line of the replay.
- **Hand-typed commands.** A watching session takes no keystrokes by design, so the sidebar sends
  one whole line at a time through the deliberate door (`type line`): the command is echoed onto the
  transcript, then the switch answers, and a pasted block goes line by line. The panel also shows
  where the switch is — privileged `#` or user `>` — with a **Send en** button while it sits at `>`.

### Twenty-second review: the login and the enable step happen before any command

Reported as the order the mini terminal has to follow, in two shapes:

- **SSH** — the connection is made with the username and password from the settings, and *before
  anything else* `en` is sent, then the enable password from the settings.
- **Telnet** — the switch asks for a username (answered from the settings), then a password (also
  from the settings), then `en`, then the enable password from the settings.

Only after those steps are the commands sent. That order now runs where it can actually be observed:

- **Telnet already did it inside the login handshake** — one stream, one reader — and it is now
  asserted device-side: the fixture receives `admin`, `switch-pass`, `enable`, `enable-secret`, in
  that order, and reaches a privileged prompt before a single command.
- **SSH did not.** The transcript said `en` and `[enable password sent]` while nothing was ever
  written to the device: on SSH the account is handed over before a shell exists, so nobody was left
  to type `en`. A watching SSH session now sends `en`, answers the `Password:` prompt with the stored
  enable password, and prints `[in enable mode]` when the device answers `#`. A refused secret is
  said on the screen — the session stays open so the operator can type `en` themselves — instead of
  looking like a session that simply does not answer.
- **The transcript names the account** (`[logging in over SSH with the stored account admin]`), because
  an SSH login has no visible prompt of its own and naming it is the only way the screen says who got
  in.
- The mini terminal prints the same steps as they are performed, so the pop-up states the order even
  when a switch stays quiet.

### Twenty-first review: the Terminal page is tabs, snippets are names, and Send is a step

Seven reports, all of them about *where* a thing happens — the terminal, the snippet list and a port
command had each been put somewhere slightly wrong.

- **The whole Terminal page is a tab strip.** The first tab is the workspace: the card that used to be
  the top of the page (the figures, the host shells, the theme and font size), and below it *Terminal —
  Workspace* with every switch listed by branch, exactly as *Open a switch* does. Every switch opens as
  a tab beside it, and pressing a switch that already has a tab brings that tab forward instead of
  opening the session twice.
- **A switch tab has its snippets beside it.** The drawer on the right is collapsible, lists snippet
  **names**, and a press pastes the snippet's lines into the terminal in front of the operator — one
  line at a time, through the session, so it works whichever tab is mounted.
- **A snippet is a name with edit and delete.** The list shows the name only; the body is in the
  editor. Editing is a real edit: `PATCH /api/v1/switch-manager/snippets/:id` changes the stored
  commands (404 for an unknown id, 400 for an empty name or commands) and the list shows the new name
  at once.
- **A port command goes through the mini terminal, and Send is the last step.** Right-clicking a port
  and choosing *Enable*, *Disable*, *Set the description* or *Move to a VLAN* now opens the mini
  terminal on that port with the action chosen, logs the session in and runs `en`, and the **Send**
  button stays disabled until the switch itself answers at a privileged prompt (`hostname#`). Nothing
  is written before that press. A session the console drives refuses ordinary keystrokes by design, so
  the one line `en` is sent through `POST /api/v1/terminal/sessions/:id/type` — one short line at a
  time, echoed onto the transcript, audited as `terminal.line`.
- **Telnet: the terminal page opens, and the hand-typed login is on it.** If the automatic login fails,
  the tab says so and the tab strip offers *Log in by hand*, which opens the same switch with nothing
  stored so the username, password and `en` are typed on the screen.
- The `en` for a port change is typed the same way, so the prompt the change needs is reached on the
  screen rather than assumed.

### Twentieth review: a screen that is actually on the switch, and ports that stay their size

Four reports, and three of them were the same fault wearing different clothes: a terminal that had
the right text in its buffer and nothing on the glass.

- **The mini terminal was never created.** Its screen lives inside a portalled dialog, so on the
  render that opened it the holder did not exist yet — and the effect that creates it only depended
  on `open`, so it never ran again. Every line the read wrote went into a null terminator. The screen
  is now created on the next frame *after* the portal is in the document and has a size, and anything
  written before that is held and flushed in order.
- **A one-port group no longer stretches across the chassis.** The columns were `minmax(28px, 1fr)`,
  and `1fr` divides the row between however many columns *that group* has — so one port in a group
  of one took the whole width. The column width is fixed now (`JACK_WIDTH`, 30px): a port is the same
  size in a group of one and a group of 48, and a 48-port group is 24 columns of pairs.
- **The switch tab showed nothing and could not be typed into.** Three causes, all fixed: the pane is
  `flex-1` and was wrapped in a plain box, so xterm's absolutely-positioned holder had no height; a
  click selected the tab without focusing the screen, so the keyboard went to the page; and xterm
  blanks and reloads its rows in a `requestAnimationFrame` on becoming visible — the reload React's
  unmount cleanup interrupts — which left the buffer full and the screen empty. The wrapper is a
  flex column, a click focuses the screen, and every write is followed by one forced refresh so what
  is in the buffer is on the screen.
- **A clean read no longer closes the pop-up's session.** *After the read, if there was no error,
  close the connection* is a rule about a read the console performs on its own; the pop-up *is* the
  record of the read, so closing it at the end blanked the transcript the operator was reading.
- **The Terminal page opens on a dashboard, as its first tab.** *Home* sits at the head of the tab
  strip with the figures, the switch list and the host shells, and every switch opens as a tab beside
  it — so the page has something to say before anything is connected.

### Nineteenth review: the read happens on screen, and the terminal has a page of its own

Eleven more reports from use, and one of them was a fault in what had just been shipped: the read
pop-up opened, the data arrived, and **the mini terminal stayed empty**.

- **The mini terminal now shows the whole thing, from the login down.** The screen was empty because
  a login performed by the transport is invisible by nature — for SSH the account is handed over
  before a shell exists, for telnet the session is only handed over once the login is finished — so
  a terminal attached to it showed nothing. The pop-up now opens a **watching** session: the console
  logs in (telnet: the username and password from the settings), sends `en`, answers the enable
  password, and writes each of those lines into the session's transcript, with passwords shown as
  `[password sent]`. The read then announces **every command** before sending it, so the screen
  shows the same lines whether the device echoes them or not.
- **A change on one port is made in that terminal.** The read pop-up offers *Port*, *Change* and
  *Apply on this session*: the preview and the execution both name the session, so the change runs
  over the connection that is on screen — already logged in, already in `enable` — and the
  configuration lines appear there. A screen that is not privileged is refused with that sentence
  instead of sending configuration to a `>` prompt.
- **The read pop-up's button says *Read device***, as the page does.
- **On the GROUPS row the largest group is shown and the rest start hidden.** A stack used to open
  with every module drawn and the populated one buried; now `defaultHiddenGroups()` keeps the group
  with the most ports and hides the others, and *Show all* is still one press away.
- **A group of 48 ports fits.** The faceplate columns had `minmax(0, 1fr)`, which crushed each jack
  to a few pixels in a narrow window; the floor is now 28px and the chassis scrolls sideways rather
  than shrinking.
- **The Terminal page is a page.** It opens on a logo, a drawn terminal window and the switches as
  cards grouped by branch; pressing one opens a **tab on that page** and the terminal appears there.
  The floating panel is gone from every other page — what is left is a small notice that sessions
  are running, which takes you to the page.
- **PowerShell and Command Prompt work.** They were offered and refused: the feature needed two
  environment variables a Windows installation never sets. On Windows it is now on unless
  `HYPERFAMILY_LOCAL_SHELL=0`, and `HYPERFAMILY_LOCAL_SHELL_ALLOW` still restricts it to named
  accounts. Everywhere else the old rule stands.
- **A snippet can be written over several lines.** The one-line input became a text area, the saved
  snippet is shown as the lines it is, and the count is shown while it is written.
- **The vendor is Cisco IOS-XE everywhere.** The list is gone: the id is one constant on the server,
  `GET …/vendor` reports it, a value from an old client or a stored row is folded to it rather than
  refused, and the card names it instead of saying "vendor unknown" before the first read.

### Eighteenth review: the card opens the switch, and reading is one button on the port map

Eleven changes reported from use, all on the switch screens.

- **The port list is gone; its MAC column moved into the port map.** Reported: *the port list is
  extra — remove it, and put the MAC address in the port map's port list.* Each row of the map now
  carries the newest MAC learnt on that port, and a port with more than one address shows `+N` with
  the rest one hover away, so a port that has seen several devices says so instead of hiding them.
- **The Settings tab is gone, and so is the FTP account.** *The FTP account is not used either — remove
  it*, and with SNMP already out there was nothing left in that tab: `GET …/services` answers
  `snmp: { supported: false }, ftp: { supported: false }` and the save endpoint refuses every field
  by name rather than storing a credential nothing reads.
- **Groups can be hidden, so the map shows one group.** The map draws `Fa0`, `Gi0`, `Te1`… as chips;
  pressing one hides that group, and *Show all* brings the rest back. The group selector used to
  decide what was *read*; it now decides what is *shown*, and a hidden group's ports are still part
  of the table (`shownGroupsOf(groups, hidden)` is a pure function with its own tests).
- **The card opens the switch; the gear opens its connection.** Clicking the card (or pressing
  Enter on it — it is a `link`) goes to the switch's details with the port map, VLANs, MAC table,
  statistics and activity. The gear on the card opens a dialogue with the connection type
  (telnet/ssh), the username, the password and the **enable password**, saved from the pop-up.
- **Read device is at the top of the port map, in a window that stays on the page.** The old
  *Read device* and *Manage* buttons are gone from the card, and reading has its own pop-up centred
  over the details page with a mini terminal connected to the switch. Its *Read device* button reads
  the device on that very session: SSH logs in with the username and password, sends `en`, answers
  the enable password, reads, and closes on success without an error; telnet connects, then types
  the username, the password, `en` and the enable secret in that order. **Every line sent is visible
  in the terminal**, login lines included, so the screen shows what the switch was told.
- **A login typed in the pop-up is not written into the stored row.** It travels with the session
  only (`credentials` on `POST /api/v1/terminal/sessions`), so opening one read with a different
  account never changes what the next ordinary read does; a blank secret keeps the stored one.
  `closeAfterRead: true` asks the session to close itself once a read reports no problem, and a read
  that *does* report one keeps it open — the failure is on that screen and nowhere else.

### Seventeenth review: log in by hand, then one button reads the switch

Reported with the screen in hand: *“It says `Username :`, then `%Authentication faild`, and after a
few seconds `session closed: the device closed the session`.”* The console was logging in on a
device whose stored password it did not have — and answering a prompt with the wrong answer is not
something the operator can recover from inside a session that the console then closes.

- **SNMP is gone.** *If it is not needed at all, remove it* — it was not. The port table and the
  address table both come from the console session (`show interfaces status`, `show ip arp`,
  crossed with the MAC table), so the community string, its port, the discover route, the walker
  and the stored columns had no reader left. The settings now report `snmp: { supported: false }`,
  the save endpoint refuses the old fields instead of storing something nothing reads, and the
  `snmp/` module was renamed `switch-tables/` because it only feeds the tables the console fills.
- **“Log in by hand.”** Next to *Open terminal*, this opens the switch with **no login of the
  console's own**: the session resolves the moment the TCP session connects, sends nothing, and
  every prompt — `Username:`, `Password:`, `Switch> enable`, the enable secret — is answered by
  what the operator types. The keyboard is theirs, so the reported `%Authentication faild` followed
  by a closed session cannot happen from here. It is offered on telnet only, and says so on the
  button instead of failing after a press.
- **One button reads everything from that session.** *Read switch* uses the same session the
  operator is looking at: the prompt is read **off their screen** (`Switch#`) and waited for after
  each command, so a prompt that was already there is never mistaken for this command's answer.
- **The screen's history is not this command's output.** A channel replays what the device already
  printed; on a hand-logged-in session that history contains the same commands typed earlier. The
  read now drops everything that was on the screen before a command is sent, and matches the
  **last** echo of the command rather than the first. Without both, the tail of the operator's
  session — an earlier `% Invalid input` included — was returned as the answer, and the ports came
  back empty.
- **A command the operator typed is remembered.** When the adapter's own name is refused and they
  typed a name the device accepted (`show port-status` on a release whose table is not called
  `show interfaces status`), the read tries the names they used — after the adapter's own, and only
  if the answer parses. The accepted name is stored per device (migration
  `0020_switch_learned_commands.sql`, at most 40), so the next ordinary read needs no terminal.
  A line is only remembered when the device accepted it: the answer window is closed at each
  keystroke, so a refusal from an earlier command is never read as this line's verdict.

### Sixteenth review: the account the device asks for is typed in the terminal

Reported with the message in hand: *“The device asked for a username, but none is stored for this
switch: this vty needs an account.”* The message was right and the way out did not work — the
terminal, which is the one screen where that account exists, could not open. Its session only
resolved once the login was finished, and the login was waiting for a keystroke on the screen that
had not opened yet. Two minutes passed and the operator was told the device had gone quiet.

- **The recovery session is handed over at the prompt.** A telnet login with no stored account no
  longer resolves only when the login ends: it resolves the moment the device prints `Username:`,
  so the screen is there to type into. The handshake then finishes on the same session, and the
  timeout is re-armed from the keystroke, so waiting at a login prompt is never read as a device
  that stopped answering.
- **Only the account is typed on the wire.** The password, `enable` and the enable secret are
  answered by the login state machine from what is stored — sending the operator's keystrokes as
  well would answer the same prompt twice. Typed text is held until the device actually asks, so a
  line typed ahead of the greeting is not read as a command.
- **The account comes back and can be stored.** *Save username* in the terminal header saves the
  account the device accepted, and the ordinary read works from then on. It refuses while the login
  is unfinished, and says when there is no account to save (a line-password vty), instead of
  storing nothing.
- **A login that stops says why.** If the stored password is refused during a recovery login the
  session cannot reject — it is already open — so the reason is recorded and reported by *Read
  switch* and *Save username* (“This terminal could not log in: …”), and the screen stays a usable
  telnet client for finishing by hand.
- **A transport failure is no longer an opaque 500.** `{"statusCode":500,"message":"Internal server
  error"}` was what the operator got from a probe on this switch: the client's own sentence —
  the one naming the missing account — was logged and then dropped, because a transport error is
  not an HTTP exception. Both `TelnetError` and `SshError` now leave as a 400 carrying that
  sentence, and nothing else is remapped.
- **The reported account is the one that was sent.** A stored account is recorded as the login's
  username (so a read can say who it logged in as), and the rejection message only claims “an
  account was tried” when an account was actually sent.

### Fifteenth review: the connection type comes first, and telnet does not ask for a username

Reported, with the rejection message in hand: *ask the connection type first, and when telnet is
chosen do not ask for a username and password.*

- **Connection type is the first field.** It decides what the rest of the form may ask for, so it
  is no longer listed among the credentials. The options say what they mean: *SSH (encrypted,
  needs a username and password)* and *Telnet (password only, or an account if the vty has one)*.
- **Telnet asks for a password; the username is optional.** A vty with `password …` / `login` —
  and most console servers — have no account at all. The field says so, and left empty nothing is
  sent at a username prompt: the password is the whole credential. SSH still requires the account
  (ssh2 hands it to the server).
- **The backend accepts what the form now allows.** A telnet switch may be stored with an empty
  username; only SSH treats an emptied username as "clear the credentials". `credentialsFor()` and
  the terminal service refuse a missing *password* for telnet and a missing *account* for SSH, and
  say which one is missing.
- **A device that does ask for a username says so at once.** If none is stored, the client stops
  there with "this vty needs an account" instead of waiting out the 15-second timeout and
  reporting silence.
- **The rejection message names what was actually tried**: an account (username + password), a line
  password (no username stored), or a missing account — and whether the enable secret was also
  tried as the password. "Two passwords were tried" without saying which was the sentence that
  hid the cause.

### Fourteenth review: read the switch over the terminal session you are already in

Asked for directly: *open the terminal from the app, log in, run `enable`, then press one button
and collect the switch's data from that session.* It is the only path that works when the login
itself is the obstacle — the operator can solve it by hand (a TACACS+ fallback, a slow `enable`, a
vty quirk), and the read then uses a session already proven to work instead of opening a second
one that would fail the same way.

- The terminal's header gained **Read switch**. It runs the *same* read the console runs by
  itself — `show version`, the port table (with its fallback), the forwarding table under
  whichever name the release answers to, `show vlan brief`, `show ip arp`, and the states — over
  the session's own channel, and stores the result in the same tables. Every page (port map, MAC
  table, IP per port, activity) shows it exactly as if the console had connected on its own,
  because it is the same code: `readDevice()` and `storeDeviceRead()` are now shared by both
  paths instead of living inside `probe()`.
- The result is reported in the pane: ports, VLANs, MAC entries, addresses, the command that
  produced the port list, and any note about a table the device refused.
- Safety: a local shell is refused (it is not a switch), a session that is closed or belongs to
  another account is refused before any command is sent, and the read is read-only — it sends
  the same `show` commands a probe sends and nothing else.

### Thirteenth review: a login that waits for an auth server is given time — and named

Reported with the connection test's own output: *telnet went quiet at the login for 15 s*, on the
switch whose configuration holds `aaa authentication login telnet group tacacs+ local`.

That output is the whole diagnosis, and the code was wrong about it twice:

- **The client gave up while the device was waiting.** With a `group tacacs+` method list, the
  device asks the TACACS+/RADIUS server *first* and falls back to the local account only after
  that server's own timeout. Silence is not a refusal — it is a wait. The connection test now
  waits up to 45 s for the login (a read keeps its shorter patience, which is right for a device
  that answers), and a test proves a login stalled 4 s by an auth server still succeeds.
- **It said "did not answer in time" without saying what that means.** The summary now states how
  long it waited, that the device accepted the connection without asking for or answering a
  password, and the exact two remedies: make the TACACS+/RADIUS host reachable, or let the vty
  check the local account first (`aaa authentication login telnet local group tacacs+`, or
  `login local` on the `line vty` lines). It also says plainly that this side cannot make a
  switch skip a configured server.
- **A stalled telnet login now falls back to SSH,** as a refused one already did. SSH on the same
  box may use a different method list and answer immediately; the log line says so.
- **The test no longer runs `show clock`.** On a Catalyst running 12.2 that is not an IOS exec
  command, so a working session answered `% Invalid input` and the test reported a healthy
  connection as broken. The commands are now taken from the vendor adapter — `show version`,
  then the port table — which every release answers.

### Twelfth review: a read needs no SNMP, and a failure says which step failed

Reported twice in one message: *telnet still fails* — and *can this not be read over telnet
without SNMP at all?* Two answers, one of them a correction in the code.

- **A console read never depends on SNMP.** The read collects the port table, the VLANs, the
  forwarding table and `show ip arp` over the same telnet/SSH session, and uses those addresses.
  It *was* still walking SNMP whenever the console returned no ARP pairs — so a switch read
  only over telnet could look as if part of it needed SNMP, and a stored community made that
  walk happen silently. Now the SNMP walk runs only when the operator has explicitly chosen the
  SNMP method in the switch's settings; the ARP method (and a switch nobody has configured)
  sends nothing to port 161. The read's own report says `method: arp` when the console supplied
  the addresses.
- **A failed connection now names the step that failed.** Settings gained *Test connection*: it
  logs in, checks privileged mode, runs one harmless read-only command (`show clock`), then
  `show version` and `show interfaces status`, and reports each step with the device's own words
  and how long it took. The summary sentence points at the failing step — an account problem, an
  unreachable device, an unprivileged session (no enable secret), or a command the release does
  not have. It is read-only, needs no SNMP, and sends nothing that changes the switch.

### Eleventh review: no exec channel on telnet, and no MAC hunt

Two corrections, one of them a withdrawal of the previous round's scope.

- **Camera MACs are withdrawn.** The previous review made every NVR check ask each camera for
  its MAC so a camera could be placed on a switch port by MAC. That is not wanted: an NVR check
  checks the cameras and reports them, as before. Nothing of it remains — the migration was
  reverted, the probe payload is back to its earlier shape, and the switch IP-per-port read
  keeps its existing fallbacks (the switch's own ARP table, then a port-name match).
- **Telnet has no command transport to choose.** The connection settings offered
  *Command transport: SSH exec channel* on a telnet device, and a stored `exec` from an earlier
  SSH setup could make a telnet session try an exec channel it does not have — an eight-second
  stall on the first command, and a read with no output, which then looked like a switch that
  would not answer. Telnet is one interactive stream: the session now says so, the runner drives
  it over its shell regardless of the stored preference, the stored value is reported as `shell`
  for that transport, and the settings page explains it instead of offering a choice that cannot
  exist.
- **A refusal now says what to prove.** `% Authentication failed` with both stored passwords
  offered *and* a username prompt means the account, not the login style: the message now names
  a temporary `username test privilege 15 secret 0 <password>` to test the password directly, and
  `login local` on the `line vty` lines (or reordering the method list) when even that fails.

### Tenth review: what a real `show running-config` proved

A Catalyst running **12.2** with `aaa authentication login telnet group tacacs+ local` and
`line vty 0 4 / login authentication telnet` was still unreadable. Two independent causes,
both visible in that configuration:

- **The forwarding table was asked for by a name that release does not have.** `show mac
  address-table` arrived in 12.2(25)SE; a 12.2 box only knows `show mac-address-table`. The
  read sent the modern name, the switch answered `% Invalid input`, and the result was stored
  as *no MAC entries* — so no port could ever be given an address, and no message said why. A
  command may now have **alternatives**: the adapter offers both names, `runFirstAccepted`
  keeps the first the device accepts, the accepted command is recorded (`macSourceCommand`),
  and a total refusal is reported as a sentence (`macNote`) instead of an empty table.
- **A refusal caused by an unreachable TACACS+/RADIUS server now says so.** With `aaa
  authentication login telnet group tacacs+ local`, every telnet login is checked against that
  server *before* the local account is consulted; when the server cannot be reached the device
  stalls or refuses, and the local password is irrelevant. The read still falls back to SSH
  once, and now logs that the failure looks like an authentication-server problem. A device
  that goes silent at a login prompt is also reported with the step it stopped in, and the
  hint that a `tacacs+`/`radius` method list can cause exactly that.

### Ninth review: the port map redesigned as a faceplate over an inspection table

The earlier rules for the port map are set aside; this is a fresh design.

- **Two truths, two layers.** A switch is an *object* (48 holes in a 1U box, in pairs, each
  with an LED) and a set of *state* (number, VLAN, link, address, description). One widget
  asked to be both did neither, so the panel now draws both, from one selection:
  - **the faceplate** — 24 columns of pairs, the odd number above the even, exactly as the
    silkscreen reads. Each port is a jack with a link LED and its number, and a hairline of
    the VLAN's colour. Pointing at an inspection row rings the matching jack.
  - **the inspection table** — the same ports as data, in columns that line up: number
    plate, status word, VLAN chip, **address in its own column**, description, speed. The
    header and the rows share one `grid-template-columns`, so the columns are comparable
    down the page.
- **Filtering never hides the object.** The faceplate stays complete while the table is
  narrowed, so the shape of the switch is never lost while looking at one port.
- **The summary is the filter.** The proportional bar's segments are buttons: pressing one
  isolates that state across both layers. Every segment carries a sentence in `aria-label`.
- **Nothing is claimed where it cannot be shown honestly.** The faceplate does not print an
  address (at 23px a cell cannot hold one); the address lives in the table, and its tooltip.
  The address column never prints an empty gap — it says *no address*.
- **A flaky test in the SNMP walk is fixed.** The GETBULK-refusal fixture detected the PDU
  type by scanning the whole request for the byte `0xa5`; the request id is random, so about
  **0.6%** of runs misread a GETNEXT as a GETBULK (measured: 243 of 40 000 requests). It now
  reads `parseRequestMeta(request).pduTag`, which the payload cannot confuse.

### Eighth review: a vty with only a line password, and a port map designed around the address

Three changes.

- **A `Password:` prompt with no username is answered with the password.** A Cisco vty with
  `line vty 0 4` + `password …` + `login` (no `login local`) never prints `Username:` — it
  asks for the line password only. The client was waiting for a username prompt, so it
  answered the password prompt with the *username*, and the device replied
  `% Authentication failed`: a client bug wearing the device's words, and the reported
  symptom. The prompt itself says which of the two it wants, so when no username was ever
  asked for, the password is sent. A test names the shape
  (`tests/support/mock-telnet-server.cjs` `linePasswordOnly`), and the refusal message now
  says which kind of login it was: *"The device never asked for a username — that is a vty
  with `password …` and `login`…"*.
- **The port map is redrawn as a data view with two densities.** See the design note:
  `design/port-map-design.html` (generated from the real component by
  `scripts/design-port-map-preview.cjs`).
  - **Detail** (default): cards of at least 96px, so number, VLAN, state and address are all
    legible. Physical reading order kept — odd numbers, then even — wrapped to the width
    available.
  - **Face**: the exact 2 × 24 physical arrangement, number/VLAN/state only, for "what is
    unplugged". Why two modes: 48 ports in 2 × 24 at a 1440px screen is **23px per port**,
    and an IPv4 address needs about 85px to be readable. No type scale fixes that; the
    layout has to.
  - A port card carries the VLAN as a top band *and* a tinted chip, the link state as a left
    rail *and* a dot *and* a word, the port number at 16px monospaced, and the address on
    its own line — or the words *no address* instead of a blank.
  - Above the grid: four counts and a **proportional status bar** (the switch's health as a
    shape before a number), a search over port number/description/VLAN/address, and the VLAN
    key that highlights one VLAN across the map.

### Seventh review: the two passwords telnet may need, the cameras found on the switch, and a port map that reads

Four changes reported from use.

- **Telnet tries the other stored secret before calling the password wrong.** A Cisco
  login that keeps being refused after a correct username is often not refusing *that*
  password: many images want the `line vty` secret, which is a different string from the
  connection password. When the stored enable secret is not the same string, it is now
  used for one retry — from the visible prompt, answering what the device just asked,
  not re-sending the last line — and the error, if both are refused, says that two
  passwords were tried and names `transport input telnet` / `all` as the next thing to
  check. Both secrets are redacted from every log.
- **A telnet login the device refuses falls back to SSH once.** When the same account
  works over SSH and telnet is closed on the vty lines, every telnet attempt is refused
  regardless of the stored password. The read now opens the session over SSH with the
  same credentials, and says in the log that it did: *"Telnet refused the login; the
  session was opened over SSH instead."* The telnet error is still the one reported if
  SSH does not answer either.
- **The read cross-references the switch's tables with the NVR's camera list.** The read
  now collects `show ip arp` beside the forwarding table, so `IP → MAC` and `MAC → port`
  describe the same moment; every camera address in the inventory is then joined to a
  port three ways — by the camera's own MAC, by the MAC the switch's ARP table holds for
  that address, and, when there is no MAC at all, by the name on the patch panel. An
  address that came from the NVR is marked `camera` everywhere it is shown, so it is
  never presented as something the switch reported. A camera on another subnet, which
  the switch never routes, still lands on its port.
- **Addresses are labelled with who answered** — `ARP`, `SNMP`, `sweep`, `camera`,
  `typed` — in the pop-up, the port list and the map. The storage gained a `source`
  column (migration `0019`) so the two kinds of evidence cannot be confused.
- **View details → Port IP is no longer empty.** The field read only the operator's
  typed note. It now answers in order of authority: a typed address, then an address the
  read learned, then a stored binding — with the source printed beside it — and prints a
  dash only when there really is none. One pure function (`theme/src/lib/port-address.ts`)
  decides the answer for the map, the pop-up and the tests, so they cannot drift.
- **The port map is redrawn as a card per port.** Each card carries a coloured status
  bar and dot, the port number at 13px, the VLAN as a chip in its own colour (the same
  colour is the card's top edge, so a VLAN is a band across the map), the IP in its own
  monospaced line and the state in words. A port with no address says *no address*
  instead of leaving a blank line. The summary above the map counts ports, online ports,
  VLANs and ports with an address. The socket vector was removed: the operator permitted
  it, and a picture of a socket cannot show a number, a VLAN and an address legibly. The
  physical arrangement is unchanged — odd numbers on the top row, even on the bottom,
  one group open at a time.

### Sixth review: a telnet login that adapts to the device, and one read that also finds the addresses

- **Telnet refuses correct credentials — the mechanical causes are handled.** A device
  that only accepts a bare CR used to drop every line sent with CR LF and ask again; a
  client that read the repeated prompt as a rejection reported "wrong username or
  password" for a correct account. The login now recognises being asked the same thing
  again, retries once with the other line ending, remembers the ending that worked for
  that host, and sends every later command with it. A device that stays completely
  silent is reported as silent — not as a bad password — because that is a different
  thing to fix.
- **The rejection message carries the device's own words** (`% Login invalid`,
  `% Bad secrets`) instead of a generic sentence, and names the usual cause on Cisco
  images (line vty credentials rather than a local user).
- **Prompts are matched as lines, anywhere in the new text.** A `Username:` followed by
  its own newline, or a prompt after a banner, no longer leaves the login unanswered.
- **`Read device` finds the IP addresses itself.** The read already collects the
  forwarding table, and that is what ties an address to a port, so the second source
  (the switch's ARP table over SNMP, or a sweep of the subnet) now runs as part of the
  read. The address behind each port is printed under its number on the port map, listed
  in the port details, and counted in the read's own summary. A failed address pass is
  reported in a sentence and never fails the read.
- **The separate "IP address per port" button is gone** from the ports page. The choice
  of method and the subnet now live in the switch's *SNMP and FTP* card, next to the
  community string they depend on.

### Fifth review: a telnet login that survives odd prompts, IP per port, and a download that uses the line

- **Telnet login is read from the device's own answers.** Each step now reads only the
  text that arrived since the previous answer, so a `% Login invalid` printed earlier in
  the session can no longer be mistaken for a rejection of the password that was just
  sent. The user prompt is matched as `User Name:`, `Username:`, `Login:` or `User:`,
  which is what the field actually prints.
- **A transport error now says what happened.** The terminal used to collapse every
  failure into "TELNET connection failed."; the device's own message is shown instead.
- **IP per port, both ways, chosen by the operator.** A switch only knows
  `port → MAC`, so an address is resolved by a second source: `arp` sweeps the subnet
  from the console and reads its own ARP cache, `snmp` reads the switch's
  `ipNetToMedia` table. Either way the address is tied to a port through the MAC the
  switch learned there, and the result appears on the port details and in the port list.
  The choice and the subnet are stored per switch.
- **The map shows the address behind a port** even when no MAC table has been read yet,
  and says so explicitly instead of showing a blank that looks like an empty port.
- **Downloads use the whole line.** A large package is fetched as several byte ranges
  over up to sixteen connections, each writing into its own offset of one pre-allocated
  file; a dropped connection resumes only its own range, and a server that refuses
  ranges falls back to one stream instead of corrupting the file.
- **The progress bar moves.** Samples are coalesced (about five a second, instead of one
  status-file write per chunk) and the percentage is monotonic in the service and eased
  in the page, so it cannot sit at 0 and then leap to 100.
- **Installing is faster.** The archive is streamed out of one open archive object
  instead of `Expand-Archive` re-scanning it per entry, a delta base is copied with a
  single .NET recursive copy, and every file's hash is verified once.
- **Old release packages are removed** when a new version is downloaded — the package of
  the running version, its `.part` leftovers and its resume sidecar — so the disk does
  not fill with one full package per update.

### Fourth review: telnet, a wider details pop-up, and the address behind a port

- **Telnet is a transport now.** A switch can be stored as `ssh` or `telnet`; the port
  follows the protocol (22 / 23) when it is switched, and the client answers the telnet
  negotiation instead of choking on it. SSH and telnet are presented to the rest of the
  application as the same session, so the probe, the changes and the terminal all work
  unchanged. Telnet carries no host key, and the settings warn that it is in clear text.
  The login password is masked on its way into any transcript, because a telnet device
  with echo on prints back what was typed.
- **`enable` still comes first.** Every change enters privileged mode with the stored
  enable secret over *either* transport and refuses to send anything if it cannot — the
  telnet fixture proves the order (`enable`, the secret, `terminal length 0`, then the
  work) rather than assuming it.
- **Port details are horizontal.** The pop-up is wide and short — identity and facts on
  the left, counters and addresses on the right — so it fits the page instead of
  running off the bottom.
- **The address behind a port** is now one click away: *Devices on this port* reads the
  forwarding table on demand and lists the MAC addresses learned there. A switch never
  reports an IP, so the pop-up says so and points at the manual note / ARP as the way to
  turn the MAC into an address.
- **Settings order**: *Device and connection* → *Capabilities* → *SNMP and FTP*, all in
  the same two-column grid, so Capabilities sits under SNMP and FTP with its left edge
  aligned to Device and connection.

### Second review of the map: the colour now marks the number, the blue marks the selection

Four more points from the operator:

- **The selection bar sits beside the tabs, not above them.** It shares the row with
  the tab strip and ends where the strip ends, so it spans the tabbed content instead
  of the whole page. Its height is **reserved** — with nothing selected the same row
  and the same height are kept — so selecting the first port no longer pushes the
  tabs and the map down the page.
- **The VLAN colour is on the port number**, not on the socket: the number is painted
  in its VLAN's palette colour, and the socket face is plain metal. The VLAN key at
  the top keeps showing the same colour next to the VLAN id, so the two read together.
- **A selected port turns its socket blue.** The selection is read off the socket
  itself (`bg-primary/5` cell, selection-blue body and metal face), so nothing has to
  be inferred from a ring around the tile.
- **The sockets are bigger without leaving the card.** The vector's `viewBox` is
  cropped from the 160 × 160 canvas it arrived on to the drawing itself
  (`17 30 126 100`), so the empty margin is no longer paid for out of the column
  width: the same grid tracks now hold a visibly larger socket, and the 48 ports still
  fit the card's width without scrolling.

### Third review: the socket is themed, and the VLAN key answers questions

- **The socket metal is a theme token, not a hex.** `--socket`, `--socket-face` and
  `--socket-edge` (dark: a darker steel; light: a cooler grey) are mixed per theme, so
  the socket reads as metal on the navy page *and* on a white one.
- **The selection blue is a theme token too** (`--socket-selected*`) and a step
  lighter than before, so a selected port is obvious without being a warning colour.
- **The VLAN colour is themed per slot** (`--vlan-1…8`): the same eight slots keep their
  identity, in a bright mix for the dark page and a deeper mix for the light one, so
  the number stays legible in both.
- **The VLAN key is interactive**: pressing a VLAN lights the ports in it and dims the
  others (pressing again, or *clear highlight*, undoes it), which answers "where is
  VLAN 20" without removing the shape of the switch.
- **The selection bar is capped at the tab strip's own measured width** and scrolls
  inside itself, so selecting ports can never wrap the tabs onto a second line.
- **Capabilities moved below SNMP and FTP**, into the same two-column grid as *Device
  and connection* instead of spanning the full width underneath.

### The port is the operator's own vector

Each port is drawn from the vector the operator supplied (`switch-port-icon.tsx`),
with only the fills driven by data:

| Part | Means |
| --- | --- |
| **socket face** | metal — selection blue while the port is selected |
| **jack opening** | **online** (green), **offline** (slate), **disabled** (amber), **unknown** (dim) |
| **number** | the port's **VLAN**, in the palette colour of that VLAN, printed above the top row and below the bottom row — never inside the socket |

Refinements from the operator's review of the first attempt:

- both sockets are turned **180°** from the drawing as supplied — the top row carries
  the rotation and the bottom row keeps the drawing's own orientation — which is the
  orientation the operator confirmed in review; the number stays outside the rotation
  so it is never upside down;
- the socket carries **no text**, so the drawing stays the operator's drawing;
- **speed is only in the details**, never on the map;
- the **VLAN key at the top** lists every VLAN with its colour, its number and how many
  ports are in it — a colour is only useful next to the number it stands for;
- the sockets are spaced with a column gap, and the spacing belongs to the gap rather
  than to each cell, so it does not double up between neighbours;
- **one group open at a time**, the first one open by default, and every group drawn
  with the same socket size: the column count is measured across all groups, so
  opening a second group never changes the size of the ports in the first;
- **View details is a pop-up**: it opens from the right-click menu (or a double-click)
  and shows the same content as before in a modal, so the map keeps the full width it
  needs for 48 ports. The menu now opens the details of the port it was raised on,
  not of the first port in a Ctrl-built selection.

### The port map is the front panel

- **Odd ports on the top row, even ports on the bottom row**: `1 3 5 … 47` over
  `2 4 6 … 48`, so a 48-port switch reads as two rows of 24 — the shape you see
  standing in front of the rack. The rows are derived from the port numbers the
  device reported, so an 8-port, a 24-port and a 48-port all lay out by the same
  rule, and a stack with two chassis keeps its groups.
- **Each tile is the operator's RJ45 vector**: body, metal face, jack opening, contact
  pins and the bottom detail line, with the port number in the middle and the speed
  underneath when the device reports one.
- **VLANs are colour-coded**: every VLAN gets a stable palette slot (in VLAN-id order,
  so the colour does not move between reloads) applied to the socket body. The VLAN id
  is in the tooltip and in the port details panel — colour alone would be unreadable
  for anyone who cannot tell two hues apart.
- **A click selects, a right-click opens the menu**, and the details are a pop-up from
  that menu. Ctrl-click still adds to the selection and Shift-click extends it.
- **All 48 ports are on screen side by side**, two rows, scaled from the card's width
  so the whole switch is visible without scrolling.

### Changes now always go through privileged mode

- A port change enters `en` with **the enable secret from the settings** and
  confirms the `#` prompt before anything else; `terminal length 0` follows. If the
  session cannot reach privileged mode, **nothing is sent** and the error quotes
  the switch's own answer. Previously the connection could stay at `Switch>` and
  the commands were sent anyway, which made every change fail as `% Invalid input`.
- The preview warns when no enable secret is stored, before the change is run.
- The same rule now governs a VLAN change.

### Port list and MAC table sort like a person counts

- **Port list**: sorted by port group first, then by port number, so `2` comes
  before `10` instead of the device's own listing order.
- **MAC table**: sorted by port number naturally (`1, 2, 3, 10, 19, 20`), and a
  row with no port — the switch's own CPU address — goes last rather than first.

### VLANs can be created, renamed and deleted

- New / edit / delete on the VLAN tab. The commands are built by the vendor
  adapter (Cisco: `vlan N` + `name`; Comware: `system-view` + `vlan N` + `name`),
  sent in privileged mode, and then **the VLAN list is read back** — the answer is
  what the device reports, never what the command echoed.
- A delete is refused while ports still belong to the VLAN, and says which ports.
- A name is validated before it can reach a command (letters, digits, dot, dash,
  underscore, spaces; 32 characters).

```text
POST   /api/v1/switch-manager/switches/:id/vlans        { kind, vlanId, name }
PATCH  /api/v1/switch-manager/switches/:id/vlans/:vlanId { name }
DELETE /api/v1/switch-manager/switches/:id/vlans/:vlanId
```

### Statistics says what it is for, and can be filled

- The tab now explains itself and offers **Collect counters now**, which reads
  every port once and stores the counters. Reading the ports alone never collected
  counters, which is why the tab was always empty.
- Utilisation still needs two collections and a known port speed, and still shows
  a dash rather than a guess when either is missing.

### Settings and Terminal

- **Run a command is gone from Settings.** It duplicated the Terminal with a
  narrower view and its own confirmation path.
- **Snippets are global and belong to the Terminal page**: save, copy and delete
  them there, for every switch. They were per-vendor entries on a per-switch
  settings tab, which meant retyping the same command per device.
- **The terminal no longer opens on the switch page.** A session started from a
  switch is created quietly and the operator is taken to the Terminal page, so the
  port map stays readable.

## 1.1.7 — The MAC address table is read, stored and shown

Reported: the MAC table was the one capability that would not turn green, after
four releases of fixing everything around it.

### Why it never could

It had not been implemented. `macTable` was listed as a capability so the UI could
show it as *unsupported*, and the interface list was quietly reading the
operator's own port notes (`device_ports`) and calling the result a MAC table. No
connection fix could ever satisfy it, and no amount of green chips was evidence
that it worked. That is now recorded as a real capability instead of a label.

### What it does now

- Reads the forwarding table from the switch in the same session as the ports:
  `show mac address-table` (Cisco IOS/IOS-XE), `display mac-address` (HPE
  Comware) and `show mac-address` (HP ProVision).
- Stores it as a **snapshot** in `switch_mac_entries` (migration 0016), replaced on
  every read: an address that ages out on the switch disappears here, and one that
  moves port does not leave a stale row behind.
- Normalises every address format to one key (`aa:bb:cc:dd:ee:ff`), so the Cisco
  dotted form, the HPE dashed form and a bare hex blob all match each other.
- Handles the shapes that break a naive reader: several ports on one row
  (`Gi1/0/5, Gi1/0/6`), self/CPU entries with no port, port-channels (`Po1`) and
  long names (`TenGigabitEthernet1/0/1`). The column order is read from the table's
  own heading, because Comware prints VLAN before port and ProVision after.
- Answers both questions the table exists for:
  - **The MAC table tab** — every address with its port, VLAN and type, filterable
    by port, VLAN, type, or a *fragment* of an address (`1b2f` finds
    `00:1b:2f:3a:4c:5d`), because that is what is printed on a label.
  - **The port map** — each port shows how many addresses are behind it, and the
    port details panel says how many devices were learned on it.

### API

```text
GET /api/v1/switch-manager/switches/:id/mac-table?interface=&mac=&vlan=&limit=
GET /api/v1/switch-manager/switches/:id/mac-summary
```

The probe result gained `macEntries`, and Activity now reports the count with the
rest of the read.

Verified live against a 48-port switch: 48 interfaces and 5 MAC rows read in one
session, the table returned by the API with a repeated address on two ports and a
self entry, a lookup by fragment resolving to one port, and a second read replacing
the snapshot.

## 1.1.6 — 48 ports read where 0 were reported, and the read finally appears in Activity

Reported on a **Cisco IOS-XE · WS-C3560-48PS**: *"Cisco IOS-XE · WS-C3560-48PS: 0
interfaces, 10 VLANs read in 63573 ms over an interactive shell"* — the VLANs were
found, the ports were not, and Activity still showed nothing.

Three separate causes, all of which had to be fixed for that sentence to be true.

### 1. The pager (why it took 63 seconds)

`terminal length 0` was sent by the service **after** the adapter had already run
its first command, so the port table was printed with the pager on: one screenful,
then `--More--`, then silence. Nothing answered it, the wait expired at its
timeout, and the table arrived truncated — a header and no rows. `show vlan brief`
is short enough to fit one screen, which is exactly why the VLANs survived.

- `terminal length 0` is now sent **inside the session**, before its first command.
- Any `--More--` prompt is answered with a space, and its presence is reported.
- A command whose wait expired without the prompt is returned as `failed: 'timeout'`
  rather than as an empty success, so a cut-off read can never again look like a
  switch with no ports.

### 2. The table shape (why the ports were 0 even when they arrived)

`show interfaces status` does not have one column layout. On a Catalyst 3560/3750
the `Name` column sits between the port and its status, and a name longer than its
pad (`TenGigabitEthernet1/0/1`) pushes the status into the same field. Either one
made every row fail the row test silently.

- The parser now finds the status by name anywhere in the row, handles a `Name`
  column, keeps long interface names, and re-splits a status glued to the next
  column.
- When the table still yields no rows, `show ip interface brief` is asked instead
  — a different command with a different shape, so one bad layout cannot hide
  every port. Which command produced the ports is reported.

### 3. Activity (why the tab was empty)

A read only wrote an audit event, and the Activity tab lists operations — so
"what happened when I pressed read" left no trace there. A failed read wrote
nothing at all.

- Every read is now an entry: outcome, reason, the command that produced the
  ports, and the ports themselves.
- A failed row shows its reason in the message column (colour-coded), instead of
  appearing blank because the change view had priority.
- A read that collected nothing says `(none read)` instead of looking empty.

Verified live against a 48-port switch with the pager on and the 3560 column
layout: **48 interfaces in 1.4 s**, `portSourceCommand: show interfaces status`,
and the read visible in Activity, followed by a failed read recorded with its
reason.

## 1.1.5 — A read that fails now says why, and the exec channel stops lying

Reported: every capability except the MAC table was green, the switch answered in
the terminal, and reading it still failed — with **no message anywhere**, and an
Activity tab that recorded nothing.

### The cause: the transport was set to exec, which cannot be privileged

A switch whose session needs `enable` cannot be driven over the SSH **exec**
channel: exec has no way to answer `Password:`. The stored transport on the
reported switch was `exec`, and in that mode the app did three wrong things:

1. it reported `privileged: true` **without ever trying** to become privileged;
2. it ignored the enable secret entirely;
3. it treated an empty answer as a successful read.

So every command returned nothing, the port table was empty, every capability
stayed green from the earlier detection, and the failure was stored as a success.
There was nothing for the UI to show, because nothing had been recorded as wrong.

### What is fixed

- **Exec mode is no longer trusted blindly.** It now enters privileged mode on a
  short-lived shell first (the only place a password prompt can be answered),
  and reports what it actually proved. An empty answer from an exec channel is a
  reported failure, never a successful empty read.
- **The reason is stored with the switch.** The last read's outcome, message and
  the text the device printed are kept in `device_capabilities` (migration 0015)
  instead of in a shared in-memory field, so the details page still explains a
  failed read after a reload — and a connection failure is recorded too, not only
  a change.
- **The details page shows it.** A banner appears whenever the last read did not
  collect ports, saying which of these happened: unprivileged session (with what
  the switch answered), exec transport that returned nothing, vendor not
  recognised, or a device that genuinely has no Ethernet ports. The capability
  chips are labelled as vendor support rather than as evidence the ports are
  unreadable.
- **Settings warns before it bites.** Choosing “SSH exec channel” now states that
  it cannot answer an enable prompt, shows the transport measured on the last
  connection, and recommends automatic detection.
- **The command box no longer stores silence as success.**

### Why the exec choice matters on this switch

Vendor detection only runs when it is not forced, so a wrong vendor cannot hide
the problem; the transport, however, *is* stored per device, and a switch that
accepts an empty exec channel keeps that choice forever. Setting Command
transport to **Detect automatically** lets the app drive a shell whenever the
switch needs one.

Verified against a device in exactly the reported state (exec remembered, enable
required): the read returns an actionable explanation instead of nothing, the
same device reads 24 ports once the transport is automatic, and the explanation
survives a page reload.

## 1.1.4 — The enable secret, so the switch actually lets commands through

Reported: it still fails. The switch has an admin account, and typing `enable`
asks for a password before privileged mode.

### The cause: the session never reached privileged mode

Authenticating over SSH only gets you to `Switch>`. Reading ports, VLANs and
statistics — and changing anything — needs `Switch#`, which on IOS means typing
`enable` and answering `Password:`. The app never did that, so it was logged in,
unprivileged, and the device refused **every** command. A refused command prints
nothing useful, which is why it looked like "the switch returns no ports".

### What is new

- **Enable secret** in the switch connection settings, stored encrypted like the
  SSH password and never returned by the API (`hasEnableSecret` only).
- The session enters privileged mode once per connection, before anything else:
  `enable` → the secret → `terminal length 0` → the real command. Then it stays
  in that mode for reads, operations and the command box.
- Privilege is decided by the **`#` prompt**, never by "the command printed no
  error" — an unprivileged IOS refuses everything, so that check would lie.
- The secret is sent **once**. A wrong secret is reported as a wrong secret
  rather than retried, because three failures lock the account on many firmware
  revisions.
- With **no** secret stored, `enable` is not sent at all: the device would sit at
  `Password:` and the session would hang. The app opens unprivileged and says so.
- Reads that fail this way are now unmistakable: the probe returns
  `privileged: false` with what the switch printed, and the UI says the session
  never reached privileged mode and to add the enable secret — instead of
  reporting "0 interfaces".

### Also fixed

- A shell channel that received its banner before the reader attached lost that
  output, so the app could wait for a prompt that had already arrived. The
  channel now keeps its recent output and replays it.
- The switch list carries `hasEnableSecret`, so the warning can tell "no secret
  stored" from "the stored secret was refused".

Verified against a device that requires the enable step: the session reports
`privileged: true`, reads 24 ports from `show interfaces status`, and a
description change is applied, read back and verified on the device.

## 1.1.3 — Devices without an SSH exec channel, and a readable `generic` adapter

Reported: SSH works in the terminal and SNMP is fixed, but reading the switch
still fails and the Capabilities card shows **Generic (read-only)**.

### The cause: the terminal and the probe use different SSH channels

The terminal opens an interactive **shell**. The probe, the operations and the
command box used the SSH **exec** channel. Plenty of network firmware implements
only a shell and refuses exec outright, so every read died with "Unable to exec"
while the terminal on the same device worked — and the failure was reported as a
vendor detection failure, which is why the UI said `generic`.

The service now opens the connection once and decides how to drive it:

1. try a real exec channel;
2. if the device refuses it, open a shell and answer commands through it, waiting
   for the device's own prompt instead of guessing where the output ends;
3. **remember which one worked** per device, so the next read does not repeat the
   probe. Settings shows the measured transport and lets it be forced to
   `exec` or `shell`.

Operations go through the same transport, so a device without exec can now be
**changed**, not just read.

### Vendor detection no longer gives up on a bare prompt

The banner was used when it was non-empty, and `show version` only when it was
blank. A device that greets with nothing but `switch>` therefore matched no
adapter — the exact case reported. `show version` is now always read and both
texts are used for detection.

When the vendor genuinely is not recognised, the Capabilities card no longer only
labels the device: it says the vendor was not recognised, shows **the text
detection ran on**, and points at the vendor selector.

### `generic` now reads the port table

A read-only adapter that reads *nothing* was useless. The generic adapter now
parses a port table from the three common shapes (Cisco-style, Comware-style, and
ProCurve's numbered `Port Status` table) and still claims **no write capability**,
so nothing unverified is offered. Once the vendor is chosen explicitly, the full
adapter takes over.

### Verified

- 280 unit tests (279 pass, 1 pre-existing Windows-only skip) and 3 HTTP
  integration tests.
- Against a real SSH server that **rejects exec and only answers on a shell**:
  adapter detected as `cisco_ios`, 24 ports read, mode remembered as `shell`, and a
  disable operation returned `succeeded` with "Verified on the device."
- **Still not verified on physical hardware.**

## 1.1.2 — SNMP discovery actually reads a switch

Reported after 1.1.1 fixed SSH: the terminal connects, but SNMP returns nothing.

### The cause: discovery sent up to 144 datagrams, one at a time

Reading a switch meant one GET per column per port — `ifDescr`, `ifAlias`,
`ifOperStatus`, `ifType`, `dot1qPvid` and `ifHighSpeed`, six columns times
`ifNumber` — as six serial chains. On a 24-port switch that is 144 round trips
with a 3-second timeout each, so any device that answers slowly, rate-limits or
filters SNMP between hosts timed out part-way and the whole discovery failed,
while a single GET from the same machine answered fine.

Discovery now **walks** each column with GETBULK. A 24-port switch is a handful of
datagrams instead of 144, and the walk stops exactly at the end of the column
instead of wandering the MIB.

Two behaviours matter for real firmware and are both tested:

- A device that refuses GETBULK outright (some old firmware answers `noSuchName`
  for the PDU type) is walked with GETNEXT instead — slower, still correct.
- A table indexed by a string rather than by ifIndex is no longer misread: the
  walker records the instance suffix instead of assuming the last OID arc is the
  port number.

### The saved SNMP port was ignored

Discovery always sent to port 161 regardless of the port saved on the switch's
Settings page, so a device configured for another agent port could never be read.
The stored port is now used (request → saved → default).

### Also in this release

- SNMPv2 exceptions (`noSuchObject`, `noSuchInstance`, `endOfMibView`) are decoded
  as exceptions rather than as values, so a walk can no longer invent a port.
- The discovery timeout is 4 seconds, and a real agent that answers with an empty
  table now says so ("answered, but no Ethernet interfaces were found") instead of
  reporting a timeout.

### Verified

- 274 unit tests (273 pass, 1 pre-existing Windows-only skip) and 3 HTTP
  integration tests.
- The walk is proven against a real `net-snmp` agent holding a 24-port IF-MIB
  table: 72 varbinds across three columns in about 10 ms, and a full discovery
  through the REST API returned 24 ports with the correct 20 up / 4 down.
- **Still not verified against a physical switch**; the agent is a real SNMP
  implementation, but the device is not.

## 1.1.1 — SSH negotiation with older firmware, and stored SNMP/FTP settings

Two fixes reported from a real installation.

### "SSH negotiation failed; the device does not accept this client configuration"

That message came from the transport dying **before the password was ever sent**,
so it was not a credential problem. ssh2 only *offers* modern algorithms by
default (curve25519, ECDH, group14-sha256, AES-GCM/CTR), while older Cisco IOS,
Comware 5, ProCurve, ArubaOS-Switch and RouterOS 6 firmware offers only the legacy
set (`diffie-hellman-group14-sha1`, `ssh-rsa`, `aes128-cbc`, 3DES). With no
overlap the handshake failed with "no matching key exchange algorithm".

The legacy suites are now offered **after** every modern one, so a device that
supports both still negotiates the strong one, and a device that supports only the
old one can connect. Only algorithms the installed ssh2 can actually execute are
listed. The failure message also keeps the device's own reason in parentheses
instead of flattening it into one sentence.

This is pinned by `tests/ssh-algorithms.test.cjs`, which stands up a server that
offers *nothing but* the legacy suite and completes a real exec through it. That
test fails with the previous client configuration.

### SNMP and FTP settings are now stored and editable

Each switch's Settings page records the values the operator configures on the
switch itself:

- the SNMP read community (`snmp-server community <name> ro`) with its port, and
- the FTP account (`ip ftp username` / `ip ftp password`) with its port.

They are sealed with AES-256-GCM like every other credential and are never
returned by the API — only "stored / not stored" is disclosed. A blank field keeps
the stored value, and a separate control clears it. Port discovery now uses the
saved community instead of requiring it to be typed on every run.

Migration `0012_switch_device_services` adds the `device_services` table.

### Verified

- 264 unit tests (263 pass, 1 pre-existing Windows-only skip) and 3 HTTP
  integration tests.
- The legacy-only handshake is proven against a real SSH server on 127.0.0.1.
  **Still not verified: a physical switch.** Vendor command syntax and parsers
  remain tested against recorded output, not hardware.

## 1.1.0 — Switch Manager and an integrated terminal

`1.1.0` adds the two pieces 1.0.0 did not have: a Switch Manager that reads a
registered switch over SSH and can change its ports, and a terminal that is a
real session rather than a preview.

### Switch Manager

- **A switch list grouped by branch**, with search, branch filter and sorting.
  Every row is a switch already registered in the inventory; nothing is
  discovered or invented. Port counts come from the device once it has been read,
  and from the operator's own port rows before that — the row says which.
- **A details page per switch** with the header, the four stat cards (total,
  connected, disconnected, PoE), and the six tabs: Port map, Port list, VLANs,
  Statistics, Settings, Activity.
- **The port map is generated** from the identifiers the device reported, grouped
  by the module or stack they belong to, so an 8-port, 24-port or 48-port switch
  with or without uplinks all read correctly. It is a logical grid, not a
  photograph of a model.
- **Selection works the way an operator expects**: click, Ctrl/Cmd-click,
  Shift-click over the visible order, and a right-click that either acts on the
  selection it landed in or replaces it. The same model drives the map and the
  list, and the count is always shown with a way to clear it.
- **Every change is previewed as its exact command list**, confirmed, executed,
  and then **verified by reading the device again**. A command the CLI accepted
  that did not change the state is reported as a failure, not a success. A bulk
  change reports each port separately.
- **Nothing unsupported is offered.** Capabilities are measured when the device is
  read, and an action the adapter cannot build is shown as unavailable with the
  reason instead of failing after a confirmation.

### Vendor adapters

`cisco_ios`, `cisco_iosxe`, `hp_comware`, `hp_procurve`, `aruba_os`,
`mikrotik_routeros`, and a `generic` adapter that claims nothing beyond reading
the running configuration. Detection uses the device's own banner, an explicit
vendor choice never falls back silently, and a write command exists only where the
adapter has a template for it. The output parsers are tested against captured
output shapes, including the awkward ones: a description containing spaces, a
port list where 10 must sort after 2, and a table with no separator line.

### Integrated terminal

- **SSH sessions to registered switches** using the stored credentials: the
  browser never receives a password, and the session is opened by device id.
- **A local shell** (PowerShell, Command Prompt, or a POSIX shell) through a real
  pseudo-terminal — a real shell, not a simulation — but only when the
  installation enables it *and* lists the account.
- **Tabs, split view, resizable panes, search, copy, clear, scrollback, font size,
  themes and full screen.** Sessions are a backend process, so navigating away
  does not close one; a reconnect replays the scrollback the server kept.
- **The websocket is authenticated during the upgrade**: the session cookie is
  validated and the `Origin` header must match the request host before a terminal
  object is reachable at all.

### Credentials and security

- Per-switch username, password, SSH port, protocol and vendor, stored with
  AES-256-GCM (the same helper the camera credentials use) and never returned by
  any endpoint, not even to an administrator.
- **SSH host keys are pinned** on first use and a different key is refused. There
  is no setting that skips the check; an operator can only clear the pin when the
  device was replaced.
- Every session is recorded to a server-side audit log under a file mode of 0600,
  a session cannot be attached to by another account, and a session left open by a
  restart is closed with that reason at the next start.

### Database

Migration `0011_switch_manager` adds `device_credentials`, `device_capabilities`,
`switch_interfaces`, `switch_vlans`, `interface_snapshots`, `switch_operations`,
`config_backups`, `command_library`, `command_snippets` and `terminal_sessions`,
with indexes on device/time and interface/time. The operator's `device_ports` rows
are never overwritten by a probe: the device's own view is stored next to them.

### Host binding

Loopback remains the default. A LAN address is now possible, but only as an
explicit operator decision (`HYPERFAMILY_ALLOW_LAN=1` plus a named address, never
a wildcard), because it changes who can reach the API. There is still no TLS in
this build, which is why the default did not change.

### Verified

- 255 unit tests (one Windows-only scheduler test is skipped on other platforms)
  and 3 HTTP integration tests, all passing.
- The adapter, selection, SSH lifecycle, preview/confirm/verify, credential
  sealing, host-key pinning, websocket authorization and local-shell authorization
  paths are covered.
- **No physical switch, Windows host or ConPTY was exercised here.** Every SSH path
  is tested against a mock SSH server that speaks the real protocol and returns
  recorded CLI output; the vendor syntax and parsers are therefore verified
  against fixtures, not against hardware.

## 1.0.0 — First production release

`1.0.0` is the first release promoted to `main`. It contains everything from
`0.9.0` — switch ports defined by hand or read over SNMP, and the Updates page
fixed so it can actually check, download and install — promoted to the stable
channel after passing both CI validation suites on a real Windows runner.

### What 1.0.0 means for this installation

- **The stable channel now exists.** Until now only develop and beta
  prereleases had ever been published, so `main` had no release and nothing to
  diff against. `v1.0.0` publishes the installer, the full update package, an
  incremental package built against the newest beta payload, and
  `SHA256SUMS.txt`.
- **Updates from `1.0.0` onward are incremental.** The next stable release is
  built against this payload, so a workstation on `v1.0.0` receives the changed
  files only.
- **Everything below is unchanged and already documented** in `0.9.0`: measured
  device status, the release channels that publish themselves, cameras, the
  resumable updater, and switch ports by hand or over SNMP.

### A first stable release no longer fails on its own guard

The stable-release guard asked GitHub whether `v1.0.0` already existed. For a
brand-new version the honest answer is a 404, and that is precisely the case the
guard has to allow — but GitHub's `pwsh` wrapper ends every step with
`exit $LASTEXITCODE`, so the failed lookup left the step exiting with 1 and the
job died before the installer was even compiled. It could only ever have worked
on a second attempt.

The step now captures the lookup's output and exit code explicitly, reports what
it found, exits 0 once the guard has decided, and still **refuses to republish**
a version already published from another commit — the one case that must stop a
release.

### Supported and verified at 1.0.0

- 165 backend unit tests, 2 HTTP integration tests, and both CI validation suites
  green on Ubuntu and Windows.
- Windows Service validation registers and runs the update helper through Task
  Scheduler, installs an immutable release, rejects a deliberately broken
  upgrade, and verifies the rollback.

## 0.9.0 — Switch ports, by hand or from the switch, and an Updates page you can use

### Switch ports can be defined

The `device_ports` table has existed since the first schema, and the API could
already create a port — but nothing in the console could reach it, so a switch's
ports could not be defined at all. There is now a **Ports** action on every
device of type *Switch*, and two ways to fill it in.

**1. Enter them by hand.** Port number (1–4096), label, VLAN (1–4094), status
and a free-text note. This is the path for a patch panel: the label and the note
are facts about the building, not about the switch.

**2. Read them from the switch over SNMP.** One request per switch reads the
interface table with SNMPv2c and shows the port name, link state and access VLAN.
Details that matter:

- **`ifAlias` beats `ifDescr`.** On a real switch the operator's own description
  is the useful name; `GigabitEthernet0/1/1` is what is left when nobody named it.
- **Only physical interfaces.** `ifType` 6 (`ethernetCsmacd`) is kept; loopback,
  VLAN and tunnel pseudo-interfaces are excluded, because listing `Vlan1` as a
  patch-panel port is misleading.
- **The VLAN is the real one.** `dot1qPvid` (Q-BRIDGE-MIB) is read, because an
  unnamed interface is not necessarily untagged on VLAN 1.
- **A manual port is never destroyed.** A port typed in by an operator keeps its
  label and note; a query only refreshes its measured status and VLAN. A port the
  switch no longer reports is removed only if a query recorded it in the first
  place.
- **A failed query writes nothing.** A timeout, a wrong community string or an
  unreachable switch leaves the inventory exactly as it was, and the failure is
  reported as the thing that actually went wrong — timeout, unreachable,
  authorization error, or a `noSuchName` for a single OID.
- **The community string is not stored.** It is used for that one request and is
  not written to the database, the log or browser storage. The SNMP UDP port is
  configurable for switches that do not use 161.

The SNMP client is hand-written against `node:dgram` rather than added as a
dependency: it needs one PDU type, and a second vendored module inside a 54 MB
installer is not worth it. It is a real BER encoder and decoder, tested by
building and parsing actual packets.

### The Updates page no longer reloads in a loop

After an installation the helper records `completed` in the status file, and
nothing ever cleared it. Every visit to the Updates page therefore read a
finished installation, showed **“Installed — reloading”**, and reloaded itself —
and the “already reloaded” marker lived in memory, which the reload discarded. The
loop repeated indefinitely and the operator could not reach Check or Download.

Three changes break it: the service now clears the notice when the page
acknowledges it (`POST /api/v1/updates/acknowledge`) and falls back to `idle`
with the installed version as its message; the “already reloaded for this
version” marker is kept in `localStorage`, so it survives the reload; and a
reload happens at most once per installed version. A stale `completed` state
found on first load is acknowledged immediately, so an installation that finished
while the tab was closed no longer traps the page.

## 0.8.1 — Updates that download, resume, install and prefer the delta

Three update failures were reported: *sometimes it does not download*,
*sometimes it does not install*, and *sometimes it downloads the full installer
instead of the changes*. Each had a separate cause, and all three are fixed.

### The download survives a bad network

A transfer was a single `fetch` piped to a file: no timeout, no retry, no
resume. One dropped connection, one half-open socket, one CDN hiccup ended the
download permanently, and the received bytes were thrown away. Downloads now go
through a resumable transfer:

- **Up to five attempts**, each resuming from the byte the previous one reached
  with an HTTP `Range` request. A 90 MB package interrupted at 88 MB no longer
  starts again from zero.
- **A 45 second no-bytes timeout.** A stalled connection is detected and
  retried instead of hanging the page for ever. The abort is wired into the
  stream pipeline, not only into `fetch`, so a body that opens and then goes
  silent is genuinely interrupted.
- **Backoff** of 2, 4, 8, 16 seconds, capped at 30, with jitter.
- **The partial file is kept** after a failure (`<package>.zip.part`), so the
  retry — and a retry after a service restart — resumes rather than restarts.
- **Truncation is caught before the bytes are trusted.** A body shorter than the
  announced content length, or one whose SHA-256 does not match the release
  manifest, is rejected and the corrupt partial is deleted so it is never
  resumed.
- **The asset URL is re-resolved per attempt**, because GitHub signs download
  URLs for only a few minutes and a long retry would otherwise fail on an
  expired token.
- **The page can stop a download** and later resume it, and it shows the attempt
  number, whether the transfer resumed, and the byte it resumed from.

### The install actually registers and is not declared failed

- **Task registration retries transient Task Scheduler conflicts** (sharing
  violations, an RPC hiccup, a previous one-shot task still being cleaned up)
  instead of failing the whole install once. The task definition itself was left
  exactly as the Windows CI job proves it registers.
- **A healthy install is no longer reported as failed.** The service restarts
  *during* the install, so the first thing the new process sees is an
  `installing` record written by the helper. Recovery was called with “helper is
  not running” instead of checking the helper PID, which declared every live
  install dead and turned a successful update into “the installation failed”.
- **Progress during the offline window.** The status now says plainly that the
  page goes offline while the service restarts, instead of a bar that appears
  frozen.
- **Disk space is checked first** (512 MB minimum, with a named error), abandoned
  `.staging-*` directories are removed, and staging the new release retries
  three times to survive antivirus file locks.
- **The installed package is deleted on success.** The verified zip (about
  90 MB) and its `.part` file used to stay in `ProgramData` for ever; they are
  now removed after a completed install, and kept after a failure so the retry
  is cheap.

### The full package is a decision, not a surprise

The incremental package was silently abandoned whenever its metadata or checksum
could not be used, or when the installed version was not the delta's base — the
operator just saw a much larger download.

Publishing had its own gap: a channel with no earlier release yet (the first
**beta** release, for instance) was published full-only, so every workstation
that installed it could never be offered an incremental update. `beta` now falls
back to the newest `develop` payload and `main` to the newest `beta` or
`develop` payload when its own channel has no predecessor. The delta is still
applied only when the installed version matches its base exactly, so this never
turns into a guess. Every fallback now carries a reason
shown in the Updates page (no incremental package, unusable metadata, checksum
mismatch, base version mismatch), and **Download the full package instead** lets
the operator choose it deliberately. The check also reports the delta and full
sizes side by side, so the saving is visible before downloading.

## 0.8.0 — Status is measured, and every channel publishes itself

### Device status is no longer a dropdown

The Add/Edit device form asked the operator to *choose* a status: Online,
Warning, Offline or Maintenance. That meant the inventory recorded an opinion
rather than a fact, and a device could claim to be Online while it was dead on
the floor. Status is now measured.

- **Creating a device never asks for a status.** A new device starts as
  `Unknown`, is probed immediately in the background, and is then updated by the
  monitoring probe on the interval configured in **Settings → Monitoring
  policy**. The HTTP response does not wait for the network round trip.
- **The API rejects a hand-typed status.** `online`, `warning` and `offline` are
  no longer accepted on create or update; the request fails with an explanation.
- **`maintenance` is the one value an operator may set.** It pins a device out
  of automatic updates while it is being serviced. The probe still records its
  measurements; it just does not overwrite the pin. Clearing the pin back to
  `unknown` returns the device to automatic updates.
- **A probe failure is not an outage.** A result of `error` (no ping utility,
  spawn failure) maps to `warning`, never `offline`, because it is evidence
  about the monitoring host rather than about the device.
- **`Unknown` is its own state.** A device with no management IPv4 address, or
  one that has not been measured yet, shows `Unknown` and is never counted as
  needing attention. It is no longer displayed as `Warning`.
- **The browser stays current.** The console re-reads measured device status
  every 10 seconds while it is open, pausing when the tab is hidden and
  refreshing immediately when it returns. The Devices page also shows the
  `Last checked` time for every device.

### "Other devices" are monitored by default

Because status can no longer be typed, the non-router monitoring schedule
(migration `0010`) is enabled by default at **30 seconds**. The interval remains
operator-editable from 1 to 60 seconds in Settings, and router monitoring is
unchanged. A device with a malformed management address no longer aborts the
whole scheduled run: it is skipped and the rest are still measured.

### Every channel publishes itself

- **`develop`, `beta` and `main` each build and publish on push**, in one
  workflow, with the channel carried in the tag:
  `0.8.0-develop.<run>` and `0.8.0-beta.<run>` are prereleases, `v0.8.0` is the
  production release. A pull request validates and never publishes.
- **Publishing is idempotent.** `scripts/publish-release.ps1` creates the
  release or uploads to it with `--clobber`, so a failed publish is retried from
  the Actions tab instead of producing a second tag.
- **An incremental package is always attempted**, diffed against the previous
  release payload on that channel, with the full package published alongside it
  as the fallback.
- **The updater understands the new tags.** The `beta` channel accepts only
  `-beta.` builds (never a develop build), `stable` accepts only untagged
  semver releases, and a delta is applied only to the exact payload it was built
  from.
- Merging to `main` fails loudly if the `package.json` version is already
  published from a different commit, so a production release can never silently
  reuse a version.

### Pull requests

Added `.github/pull_request_template.md` and `.github/CODEOWNERS` documenting the
promotion path (`arena/* → develop → beta → main`), the verification commands
and the review-owned paths.


## 0.7.6 — A Cameras page an operator can read at a glance

The 0.7.5 fix made the K4 answer. This release is about reading the answer:
with one recorder it was fine, with several sites it was a wall of cards.

### Changed
- **Recorders are grouped by branch.** Each branch is its own section with a
  heading, its recorder count and its own camera totals, so you read one site at
  a time instead of scrolling a mixed list. An "All cameras" card on top gives
  the overall numbers.
- **The counts are large and the hardware strings are small.** Every recorder
  shows **cameras / online / offline / unknown** as four big numbers; model,
  firmware and serial are a small one-line caption under the name, because they
  are what you quote when something breaks, not what you scan for. The numbers
  are deliberately sized to be legible without dominating the card.
- **Cameras appear under the recorder that reported them.** The separate
  "Remembered cameras" table is gone; its rows now sit inside the matching
  recorder card, below the branch list.
- **Every visit to the Cameras page re-checks all recorders**, plus a
  **Check all now** button for the whole page and **Check now** per recorder.
  The header shows how long ago the check ran.

### Kept from 0.7.5
- A recorder that cannot be reached keeps showing the cameras it reported last
  time, with a note saying so. A failed request never marks a camera Offline —
  Unknown stays separate from Offline.
- Credentials are stored encrypted, never returned to the browser and never
  logged.

## 0.7.5 — The NVR that answered everything and listed no cameras

### Root cause
Reported on a **DS-7732NI-K4** (firmware `V4.32.116`). The device answered
HTTP 200 for `deviceInfo`, `InputProxy/channels`, `StreamingProxy/channels` and
`Streaming/channels`, the console showed the model and firmware, and every
channel list came back empty.

The parsers located records with a regex that required the element to start
immediately after `<`:

```js
new RegExp(`<${blockName}>[\s\S]*?</${blockName}>`, 'g')
```

K4 firmware writes the elements with attributes and namespace prefixes
(`<InputProxyChannel version="2.0">`, `<ns:InputProxyChannel>`), so the pattern
never matched, `parseChannelsXml` returned `[]`, and the console reported "no
channels" for a recorder with cameras. The old code had no way to say *why* it
found nothing, which is why this took a field report to surface.

### Fixed
- **Hand-written element scanner** (`findElements`) that accepts an optional
  namespace prefix, an optional attribute list and arbitrary whitespace, and
  finds records by depth rather than by regex. Nested `<id>` elements no longer
  truncate a record.
- **Camera IP, port and manufacturer are read** from
  `sourceInputPortDescriptor`, which the old parser discarded. Analogue inputs
  correctly report no IP instead of an empty-looking camera.
- **`chanDetectResult` is captured** and shown next to each camera.
- **Unknown is not Offline.** `state` is `'online' | 'offline' | 'unknown'`;
  a missing status row, a failed request or an unparsable document leaves the
  camera Unknown. `ChannelState` keeps `online` as `boolean | null` all the way
  to the UI so nothing can silently coerce it to false.
- **`System/Video/inputs/channels`** is now a primary source alongside
  `InputProxy/channels`. Streaming documents are supplementary only: they are
  used when nothing authoritative answers, never to count cameras, because one
  camera exposes several streams.
- **Empty 200 is not success.** The discovery result carries
  `authoritative`, and every attempt records its path, HTTP status, content type,
  byte count and parser verdict (`ParseReport`: root element, element census,
  candidate elements, error, bounded excerpt).
- **Permission errors are named.** A 403 reports "the account needs Remote:
  Configure and Camera Management permission" instead of looking like an empty
  device.
- **Cameras are remembered** (migration `0009_cameras.sql`): one row per
  device+channel, upserted on every successful probe. A camera that disappears
  from a listing becomes Unknown and is never deleted; a failed probe writes
  nothing at all. New `GET /api/v1/cameras/stored` returns them grouped by
  branch and NVR, and the Cameras page renders a "Remembered cameras" table so a
  refresh or an offline recorder cannot blank the page.

### Diagnostics
`GET /api/v1/cameras/sources/:deviceId/diagnose` now reads each document with
the parser that applies to it and reports status, content type, bytes, root
element, element census, parser error and a bounded excerpt. Passwords are never
included. The Cameras page renders this per path.

### Tests
`tests/isapi.test.cjs` grew from 8 to 18 end-to-end tests against loopback
recorders with real digest authentication, including the exact K4 payload shape,
namespaced elements, empty bodies, invalid XML, 403, and cross-document merging
by channel id. New `tests/cameras-persistence.test.cjs` covers the seven
persistence rules (no duplicates, no deletion, no false offline, branch/NVR
scoping, cascade on device delete). Suite total: 126 unit tests + 2 integration
suites.

### Also fixed
- `tests/cameras.test.cjs` had a flaky assertion: it tampered with the last
  base64 character, which can decode to identical bytes. It now flips a byte.

## 0.7.4 — Cameras found on DVRs and standalone cameras, plus device diagnostics

### Fixed — "the NVR model is detected but no cameras appear"
The console only ever asked for `/ISAPI/ContentMgmt/InputProxy/channels`. That
document belongs to NVRs. A **DVR** answers
`/ISAPI/ContentMgmt/StreamingProxy/channels` and a **standalone camera** answers
the legacy `/ISAPI/Streaming/channels`, both of which the device rejected as
unknown — so a recorder that reported its model perfectly still listed zero
cameras.

- The channel list is now read from whichever endpoint the device family
  answers, in order: InputProxy (NVR) → StreamingProxy (DVR) →
  Streaming/channels (camera). The first answer with at least one channel wins.
- Each family is parsed with its own element names
  (`<StreamingProxyChannel>`, `<DVRChannel>`, `<StreamingChannel>`, …) and its own
  name/id fields (`channelName`, `dvrChannelID`, `videoInputChannelID`).
- Channel state also understands `<enabled>`, which DVRs use instead of
  `<online>`.
- A device that answers but lists nothing now says so, with the reply from every
  endpoint it tried, instead of rendering an empty card.

### Added — device diagnostics
- `GET /api/v1/cameras/sources/:deviceId/diagnose` asks the device for
  `deviceInfo`, `InputProxy/channels`, `InputProxy/channels/status`,
  `StreamingProxy/channels` and `Streaming/channels` and returns the status and
  a short excerpt of each reply.
- The Cameras page gains a **Diagnose** button per device that shows those rows,
  so an unsupported document, a missing permission and a device with no inputs
  enabled can be told apart at a glance.
- `tests/isapi.test.cjs` now runs the client against loopback recorders that
  behave like an NVR, a DVR and a standalone camera (8 end-to-end tests).

## 0.7.3 — Working update/install console, fuller ISAPI reads, dependency refresh

### Fixed — updates and installation
- **The Updates page never moved.** It read the status once when Settings opened
  and then stopped, so pressing Download or Install looked like nothing happened.
  The page is now its own sub-page (`views/settings/updates.tsx`) that polls while
  an operation runs, shows a real progress bar with bytes and rate, and reloads
  itself once when the service returns with the new build.
- **"Install and restart" was offered at the wrong time.** It was enabled
  whenever a check reported an available release, but the service refuses to
  install before a verified download. It is now enabled only after a verified
  download, and the reason is spelled out on the page.
- **The `stable` channel was rejected.** Settings offered `develop`, `beta` and
  `stable`; the service only accepted `main`, so choosing stable returned
  "Channel must be main, beta or develop". `stable` is now mapped to `main` and
  the accepted set is documented by `normalizeChannel`.
- **A production workstation could be offered a prerelease.** Channel selection
  is now a pure, tested predicate (`releaseMatchesChannel`) so `main` can never
  match a `-develop.` tag.
- **Every upstream failure was an opaque HTTP 500.** GitHub being unreachable,
  a proxy failing, or a DNS error became "Internal server error". They are now
  reported as 503 with the real, redacted reason.
- **The update helper could abort on a diagnostic.** `Set-UpdateStatus` called
  `Get-Process` outside a `try`, so a denied process query ended the installation
  before it started. Diagnostics can no longer fail an update.
- The helper script is now resolved from the active release when the service
  working directory is not the package root.
- New `GET /api/v1/updates/installed` reports the running build and the active
  immutable release (version, path, activation time), shown on the page.

### Added — Hikvision ISAPI
- Channels now take their online state from
  `GET /ISAPI/ContentMgmt/InputProxy/channels/status`, because the plain channel
  listing on most firmware carries no `<online>` element. A channel whose state
  is unknown is reported as unknown (`null`) instead of being shown as offline.
- `isStreaming` is read as well, and shown as a "live" marker.
- `POST /api/v1/cameras/sources/:deviceId/test` tests a username/password
  against the device **before** it is stored. Settings → Camera accounts uses it,
  so a rejected password is never silently saved; "Save anyway" is still offered
  for a device that is temporarily offline.
- New `tests/isapi.test.cjs` runs the real client against a loopback server that
  performs genuine digest authentication (12 parser tests + 5 end-to-end tests).

### Fixed — release pipeline
- The Windows workflows had been failing at payload staging since the previous
  interface was added to the payload: `src/` is tracked but `dist/` is
  git-ignored, so CI never had the bundle to copy. CI now builds both the legacy
  interface and the theme and asserts both outputs exist.
- The committed lockfile was generated from a Linux-only install, so
  `npm install` on Windows never fetched `@rollup/rollup-win32-x64-msvc` and the
  theme build died with `MODULE_NOT_FOUND`. The lockfile is regenerated and every
  workflow now installs with `npm ci`.
- Staging copies production `node_modules` with `robocopy` (deep trees and
  junctions) and verifies the payload before any installer step runs; build and
  test failures surface a readable annotation instead of a bare exit code.

### Changed — dependencies
- `argon2` 0.41.1 → 0.45.2 (the only safe in-major upgrade available; password
  hashing verified after the change). Every other dependency is already on its
  newest compatible release; the remaining published majors are held back
  deliberately — see the dependency matrix in `guideline/PROJECT_HANDOFF.md`.

## 0.7.2 — Sign-in finally works in the shipped build; settings restructured

### Fixed
- **Sign-in returned no error but never appeared.** The single-file build used
  for `/` injected a `window.__THEME_PREVIEW_FILE__ = true` flag, so the shipped
  application believed it was a local file preview, skipped its 401 handler and
  showed an `Unauthorized` banner instead of the sign-in card. The flag is gone;
  a local file is now detected from `window.location.protocol` alone, so the
  deployed build talks to the service and returns to sign-in on any 401.
- Signing out and session expiry both land on the sign-in card, with a message
  saying whether the session expired or the operator signed out.

### Changed
- Monitoring policies (router checks, other devices, history retention) moved
  from Monitoring to **Settings → Monitoring**.
- Settings is split into sub-pages: Monitoring, Camera accounts, Updates,
  Backups, Service.
- **Settings → Camera accounts** now holds the NVR username and password. Saving
  a password immediately tests the device and reports the result, because the
  Cameras page needs credentials that are configured here.
- The Cameras page links to Settings for password entry instead of collecting it
  itself.

## 0.7.1 — Cameras page, Remote desktop in the menu, reliable sign-in

### Added
- **Cameras** page. It lists every device of type NVR or camera and reads the
  attached channels live from the device with Hikvision ISAPI
  (`/ISAPI/ContentMgmt/InputProxy/channels`, plus `/ISAPI/System/deviceInfo` for
  model, serial and firmware).
- Camera credentials per device, stored **encrypted** (AES-256-GCM) in a new
  `camera_credentials` table. The password is never returned by the API, not even
  to an administrator, and is wiped when the device is deleted.
- Digest authentication against the devices; Basic auth is not required and no
  write or streaming endpoint is used.
- New endpoints under `/api/v1/cameras`: `GET sources`, `GET sources/:id/probe`,
  `POST probe`, `PUT|DELETE sources/:id/credentials`. All require a session.
- Remote desktop is reachable from the sidebar again, next to Terminal.

### Fixed
- **Sign-in screen.** A 401 from any request (missing session, expired token,
  revoked cookie) now returns the operator to the sign-in card instead of leaving
  a half-loaded page. The screen is re-checked when the tab regains focus and
  every two minutes while signed in.
- The sign-in card now distinguishes a wrong password (401/403) from a stopped
  service (network error) instead of showing one generic message.

### Notes
- Camera failures are reported exactly as the device answered: unreachable host,
  rejected password, unsupported response, or no channels attached. Camera rows
  are never fabricated.
- Unit tests cover the credential encryption round-trip, tamper detection,
  digest header construction and the ISAPI XML parsers (9 tests).

## 0.7.0 — The new console becomes the application

### Changed
- The rebuilt console now serves at `/` on the installed service. Every page is
  ported: Dashboard, Branches, Branch details (Overview / Equipment / Ping
  history / Contacts), Branch editor, Devices, Device editor, Monitoring,
  Topology, Diagnostics, Reports, Notifications, Settings (updates, service
  runtime, backups), Terminal, Remote desktop and Help centre.
- The previous interface is still shipped, unchanged, at `/legacy`, so a
  rollback to the old look needs no reinstall.
- Dark mode is the default with a light mode toggle remembered per browser.
- Branch and device editors keep the existing validation rules (unique branch
  name, IPv4 format, duplicate management IP) and write through the same
  endpoints as before.
- Monitoring keeps the product contract: router and other devices 1-60 seconds
  independently, router history retention 1-30 days.

### Unchanged
- The backend, database schema, endpoints, rate limiter and Windows service are
  untouched. The theme maps the service's snake_case rows in one place.
- Root dependencies and the backend test suite are unchanged; the theme keeps
  its own package.json, tsconfig and node_modules.

### Validation
- Type-check and production build of the theme pass.
- Verified against a live service: every read endpoint used by the pages returns
  200, and branch create, device create/update/delete, monitoring policy and
  retention writes all succeed. Test records were removed afterwards.

## 0.6.19 — Theme preview actually included in the release

Fixes 0.6.18, which patched the wrong workflow: the develop prerelease is
published by `windows-service-validation.yml`, not `windows-release.yml`.

- The publishing workflow now builds the single-file theme and copies it into
  `staging/wwwroot/theme`, so `http://127.0.0.1:4317/theme/` exists after an update
- The staging step fails loudly if the theme build is missing, so a release can
  never silently ship without it
- Reverted the incorrect patch in `windows-release.yml`, which is not the
  publishing path for the develop channel

## 0.6.18 — Review the new theme from the installed app

### Added
- The develop release now publishes the theme preview next to the application at
  `http://127.0.0.1:4317/theme/`. It is built as one self-contained HTML file and
  copied into `wwwroot/theme/`, which the service already serves statically.
- The theme reads live data on that route because it shares the service origin;
  sign in with the usual credentials.
- `theme/scripts/inline.mjs` plus `theme:build:single` produce the single-file
  preview; `preview/theme-preview.html` is a ready-to-open copy for machines with
  no Node, and it states clearly that it shows demo data.

### Unchanged
- The shipping application at `/` and every existing dependency and test are
  untouched. The theme keeps its own package.json, tsconfig and node_modules.

## Unreleased — theme prototype (isolated)

- Add an independent `theme/` workspace (React 19, Vite 7, Tailwind 4, shadcn/ui-style
  components) rebuilding the console shell from the MIT-licensed Tailwind Admin
  template. It builds and runs on its own; the shipping application, its
  dependencies and its build are unchanged.

## 0.6.17 — Fixed viewport-fitting dashboard layout

### Changed
- Remove the redundant page heading on the dashboard (date eyebrow, "Infrastructure overview" title and description). The dashboard keeps only a slim status/action toolbar; other pages keep their heading and Add buttons.
- Lay the dashboard out as three fixed rows: four statistics cards at exactly 25% each, Probe engine and Monitoring policy side by side on one line, and Branch connectivity underneath.
- Branch connectivity always shows at least eight branches without scrolling the page (four columns by two rows). Branches beyond eight scroll inside the panel, so the page itself stays fixed.
- Add automatic compact mode below 820px viewport height so a short laptop still fits all three rows.
- Show the branch count in the Branch connectivity header.
- Remove the optional Quick actions card; those destinations remain in the sidebar and command palette.
- Remove drag, drop and resize from the dashboard together with the `react-grid-layout`, `react-resizable` and `@types/react-grid-layout` dependencies and the browser-stored layout module.

### Fixed
- The dashboard no longer depends on a saved layout that could drift between browsers; the arrangement is identical for every operator.

### Validation
- `npm test`: 87 unit tests pass (1 intentionally skipped) plus 2 HTTP integration tests; the ping-latency chart helpers keep dedicated coverage in `tests/dashboard-charts.test.cjs`.
- `npm run build` type-checks and builds the browser bundle with the two grid dependencies removed.
- Visual acceptance of the three rows at 1366×768, 1440×900 and 1920×1080 remains required on a real workstation.

## 0.6.16 — Widget dashboard, branch pages, ping-latency charts and full-page editors

### Added
- Dashboard is now a mobile-style widget board built on `react-grid-layout`: every panel (statistics, branch connectivity, probe engine, monitoring policy, quick actions) has a drag handle and a resize corner, and the arrangement is saved per breakpoint in browser storage with a "Reset layout" action.
- Selecting a branch opens a dedicated full-page branch view instead of an inline expansion. It has Overview, Equipment, Ping history and Contacts tabs, router ping statistics (latest/average/min/max) and an explicit branch check.
- Adding or editing a branch opens a full-page editor with grouped fields (identity, contacts, three link references), inline validation, a live summary sidebar, assigned-device list and delete protection.
- Adding or editing a device opens a full-page editor with name/type/network/status sections, inline IPv4 and duplicate-address validation, branch selection and a live preview that shows whether the device is eligible for ICMP monitoring.
- Router charts now plot **ping latency in milliseconds** instead of a reachable/no-reply step line, with padded Y-axis, real gaps for no-reply samples and a latency-scaled branch sparkline.

### Changed
- Branch cards on the dashboard have a distinct elevated surface (teal-tinted gradient, border and shadow) so they no longer blend into the page background.
- Reduced page bulk so most views fit in one viewport: Notifications and Reports use a compact summary strip instead of four metric cards, report tables are height-capped, and list rows are tightened.
- Removed the inline modal dialogs for branch and device creation; all inventory editing now happens on dedicated pages.

### Fixed
- The dashboard widget layout survives reloads and rejects corrupted, duplicated or out-of-range stored layouts, always falling back to a complete default arrangement.

### Validation
- `npm test`: 93 unit tests pass (1 intentionally skipped) plus 2 HTTP integration tests; new `tests/dashboard-layout.test.cjs` covers layout persistence/merging and the latency chart helpers.
- `npm run build` type-checks and builds the browser bundle.
- Visual acceptance of drag/resize across the seven themes and multiple viewport sizes remains required on a real workstation.

## 0.6.15 — Dashboard request consolidation, shared probe queue and live diagnostics

### Fixed
- Remove the dashboard `ThrottlerException: Too Many Requests` failure. The overview previously polled the latest results every second and re-fetched full router history for every registered router, reaching roughly five requests per second against a global limit of 60 requests per minute.
- Replace that polling with a single batched `GET /api/v1/monitoring/dashboard` request per refresh cycle (8 seconds), so request volume no longer grows with the number of routers. Display refresh never launches ICMP probes.
- Keep the global NestJS throttler at 60 requests per 60 seconds; abuse protection is unchanged and a regression test asserts that a request flood is still rejected with `429` plus `Retry-After`.
- Show a friendly rate-limited/stale status instead of a raw API error, with automatic retry and no lost last-known data.

### Added
- Batched dashboard payload with latest results, both schedules, retention, bounded per-router history and probe metrics in one authenticated response.
- Incremental router-history refresh using an `after` cursor, client-side de-duplication by sample id and a bounded in-memory window (2,000 samples per router).
- Exponential backoff with jitter for `429` responses, honoring the server `Retry-After` hint, capped at 60 seconds.
- Shared backend probe queue for manual and both scheduled runs: at most five concurrent wins, a bounded 250-entry wait list, per-device in-flight de-duplication, exponential error backoff (5–60 seconds) for repeated probe failures, and guaranteed slot release with process cleanup on module destroy.
- Probe metrics endpoint and dashboard "Probe engine" card exposing active/queued probes, concurrency, totals, skipped overlap/backoff/queue-full counts, errors and last probe duration.
- Authenticated `GET /api/v1/system/status` operational status: service uptime, runtime, memory, SQLite integrity (`quick_check`), foreign keys, journal mode, query latency, page usage, applied migrations, record counts and latest verified backup.
- Diagnostics page now runs 4 inventory checks plus 5 live service/database checks every 30 seconds instead of a demo checklist; demo labels removed from that page.
- Tests: 7 dashboard data unit tests, 6 monitoring queue/dashboard unit tests and a dedicated HTTP integration test covering the batched endpoint, input validation, request volume, service status and preserved throttling.

### Changed
- Health/update status polling interval remains independent from probe scheduling; both remain bounded well inside the API throttle budget.

### Validation
- `npm test`: 84 unit tests (83 pass, 1 skipped by design) and 2 HTTP integration tests pass.
- `npm run build` type-checks and builds the browser bundle.
- Real Windows workstation acceptance for installer, upgrade, rollback, service restart and 100–500 device probe load remains required.

## 0.6.14 — Independent 1–60 second monitoring schedules and 1–30 day retention

### Changed
- Configure router and non-router ICMP schedules independently from 1 to 60 seconds; apply changes at runtime without restarting the Windows Service.
- Exclude routers from the non-router scheduler to prevent duplicate ICMP probes.
- Configure router-history retention from 1 to 30 days and enforce the same limits in the API, database constraints and dashboard controls.
- Preserve schedule state and history during migration; normalize legacy intervals outside the new range safely.
- Retain bounded batches, five concurrent probes and per-scheduler overlap protection; use a 250 ms scheduler tick so a one-second interval is schedulable.

### Validation
- Add boundary, independent-scope, migration and retention regression coverage. Windows timing and real-network acceptance remain required.


## 0.6.13 — Continuous router monitoring and branch trend cards

### Added
- Add a persistent router-only monitoring schedule, enabled by default at 60 seconds and configurable from 30 seconds to one hour in Settings.
- Keep the existing opt-in all-device ICMP schedule independent; router polling never probes switches, clients, POS or other device types.
- Run router checks from the Windows Service with overlap protection, batches of 25, at most five concurrent probes, durable last/next-run status and audit events.
- Add real-data router sparklines to collapsed branch cards and retain the larger history chart in the expanded branch detail.
- Keep non-router equipment limited to its latest reachability result and preserve configurable router-history retention.

## 0.6.12 — Branch connectivity and router history

### Added
- Add selectable branch cards showing real router and checkout/POS ICMP reachability.
- Add branch drill-down with a router connection timeline and latest status for every branch device.
- Persist router-only ICMP history separately from latest per-device results; non-router devices remain latest-status-only.
- Add authenticated history queries and configurable 7/30/90/180/365-day retention in SQLite.
- Refresh dashboard results every 30 seconds without silently triggering probes; support an explicit branch-wide check in bounded batches.

### Fixed
- Retry cleanup of temporary Windows updater-test directories while Task Scheduler releases its working-directory handle.


## 0.6.11 — Operational dashboard

### Added
- Replace the illustrative dashboard chart and sample activity with a data-backed overview sourced from the authenticated inventory and monitoring APIs.
- Show registered devices, monitoring targets, latest ICMP reachability, branch-level check coverage, scheduled monitoring state and recent saved checks.
- Add dashboard refresh, bounded manual ICMP check action and navigation shortcuts.

### Fixed
- Remove demo labels and claims that monitoring is only preview data from the dashboard; clearly distinguish unchecked targets and ICMP no-reply results from confirmed device outages.


## 0.6.10 — Scheduled monitoring reliability

### Tests
- Strengthen scheduler concurrency regressions with a registered inventory target and an assertion that the in-flight device-check operation is actually entered before changing the schedule.

### Fixed
- Calculate the next scheduled check from the completion time rather than the start time, preventing immediate catch-up loops after long runs.
- Apply interval changes made during an active run to the next execution.
- Preserve a disabled schedule when an in-flight check completes, including its next-run state.
- Record completion timestamps and bounded error details for failed scheduled attempts.


## 0.6.9 — Scheduled ICMP monitoring

### Added
- Add an opt-in, persistent ICMP monitoring schedule with configurable intervals from 5 minutes to 24 hours.
- Run scheduled checks only against registered devices with management IPv4 addresses; process targets in bounded groups of 25 and probes in batches of five.
- Persist schedule state, next/last run timestamps and bounded error details in SQLite.
- Audit schedule changes and distinguish system-triggered checks from administrator-triggered checks.
- Keep scheduled monitoring disabled by default; no discovery, SNMP or remote configuration is enabled.

# Changelog

## 0.6.8 — Manual ICMP monitoring foundation

### Added
- Add authenticated, on-demand ICMP reachability checks for registered device management IPv4 addresses only.
- Limit each run to 25 registered targets and execute bounded batches without shell invocation.
- Persist the latest result, timestamp, latency and diagnostic detail per device; record each check in the audit ledger.
- Replace the Monitoring page's simulated ICMP card with real results and explicit warnings about ICMP filtering.

### Safety
- No network discovery, port scanning, SNMP, SSH, Telnet, MikroTik API, NVR API or remote configuration is enabled.
- A missing ICMP reply is reported as no reply, not definitive device-offline status.
- The backend listener remains loopback-only; LAN access is still gated on security acceptance.



## 0.6.7 — Offline backup recovery rehearsal

### Added
- Add a non-destructive recovery verification utility that validates a backup manifest, file size and SHA-256 before copying the snapshot into an isolated temporary workspace.
- Reopen the recovered copy, run SQLite integrity and foreign-key checks, apply any pending application migrations to the copy only, and verify inventory counts remain unchanged.
- Emit a machine-readable JSON report and optionally retain the isolated recovered copy for inspection.
- Add regression coverage proving corrupt snapshots are rejected and the live database remains unchanged.

### Safety
- The utility never stops the Windows Service, replaces the live database or deletes/overwrites source backup files.
- This is a recovery rehearsal, not an operator restore command; production recovery still requires a separate Windows workstation acceptance procedure.



## 0.6.6 — Read-only backup inspection

### Added
- Inspect verified SQLite backup snapshots directly in the browser Settings page without installing a separate database viewer.
- Display saved branches, devices and switch-port records with manifest counts and schema version.
- Recheck SHA-256, SQLite integrity, foreign keys, schema version and row counts before showing snapshot contents.
- Limit each preview table to the first 100 rows and explicitly indicate when a section is truncated; the downloaded database remains complete.
- Add authenticated preview API coverage and regression tests for snapshot content and tamper rejection.

### Safety
- Preview uses a read-only SQLite connection and fixed SELECT queries only.
- No backup import, overwrite, restore, SQL console or arbitrary table query is exposed.


## 0.6.5 — Operational SQLite backups

### Added
- Create consistent SQLite online snapshots without stopping the application.
- Generate an initial backup when no snapshot exists and automatically check for a daily 02:00 workstation-local backup.
- Validate each snapshot with SQLite integrity and foreign-key checks before publishing its manifest.
- Record SHA-256, file size, schema version, inventory counts and backup trigger in a manifest.
- Retain the 30 newest valid snapshots outside immutable application release folders.
- Add authenticated API endpoints and a Settings workflow to list, create and download backups.
- Recheck file size and SHA-256 before every download.
- Add unit and HTTP integration tests for snapshot contents, validation, authorization and download.

### Safety
- Browser-based restore is not exposed. Restore remains an offline operation requiring the Windows Service to be stopped and the current database to be preserved separately.
- The Settings header now distinguishes the active local inventory service from the still-preview monitoring and operational modules.


## 0.6.4 — Persistent authentication throttling

### Security
- Persist per-source-address login and first-administrator bootstrap attempt counters in SQLite.
- Limit login to five attempts per 15-minute window and bootstrap to five attempts per one-hour window.
- Store only a SHA-256 bucket key derived from the route scope and socket remote address; never store the raw source IP in the limiter table.
- Keep the limits active across Windows Service restarts and expire old buckets safely.
- Add an additive SQLite migration and regression tests for existing-database upgrades, restart persistence, source/scope isolation and window expiry.

### Notes
- The generic API-wide throttle remains process-local; loopback-only binding stays in place and LAN access is still gated on the remaining security acceptance work.


## 0.6.3 — Updater end-to-end validation release

### Validation scope
- Publish a new Develop release after the LocalSystem Task Scheduler updater fix.
- Exercise the real incremental-update selection, SHA-256 verification, Task Scheduler handoff, Windows Service stop/start, and post-update health check from an installed 0.6.2 Develop build.
- Retain the previous immutable release so rollback remains available if the update fails.

### Notes
- This is a validation release. It does not introduce a new user-facing inventory or monitoring feature.
- The release payload carries the new 0.6.3 build identity so the installed 0.6.2 client can discover and apply it through Settings.
- The Windows Release and update channels remain separate; this is a Develop prerelease.

## 0.6.3 — Persistent manual switch-port inventory

### Added
- Add SQLite-backed switch-port list/create/update/delete operations through Electron main-process IPC and the restricted preload API.
- Reuse the existing `device_ports` schema with switch-only ownership, unique per-switch port numbers, VLAN and IPv4 validation, manual source attribution, and audit history.
- Add a manual port editor inside the switch device editor, including port number, label, administrative state, VLAN, IP address and notes.
- Keep port inventory strictly manual; no SNMP collection or remote switch configuration is performed.
- Add repository tests for port persistence, validation, uniqueness, audit history, switch deletion cascade and inventory counts.


## 0.6.2 — Persistent SQLite device inventory

### Added
- Move device inventory list, create, update and delete operations into the local SQLite database through the Electron main-process repository and restricted preload IPC.
- Import the existing browser device inventory once using the `0003_legacy_device_import` marker after the branch registry has been migrated.
- Enforce registered branch references, supported device types and statuses, IPv4 validation, unique management IP assignments, management VLAN bounds and same-branch parent-device relationships.
- Persist vendor, model, hostname, MAC address, management VLAN, location, notes and optional parent-device references for future inventory form expansion.
- Record device create, update, delete, legacy import and demo reset operations in the audit ledger.
- Reset persistent device records together with the existing sample branch registry and keep browser preview behavior available.
- Add repository tests for device CRUD, reopen persistence, validation, parent relationships, one-time import, audit history and reset behavior.

### Notes
- Device status values remain manually maintained demo/inventory values; this increment does not introduce monitoring, SNMP, discovery, ping, MikroTik API, NVR API or Agent communication.
- The existing schema is reused; no destructive table rebuild or data migration is required.


## 0.6.1 — Persistent SQLite branch registry

### Added
- Add a native SQLite database in the Electron main process using better-sqlite3, WAL journaling, foreign-key enforcement and the existing versioned core migration.
- Move branch create, edit, list and delete operations from browser-only state into the workstation database, with a browser demo fallback for Vite preview.
- Seed the initial six sample branches only when the branch table is empty; subsequent launches load persisted database records.
- Import the existing browser branch registry once during the first database startup, then record a migration marker so stale browser storage cannot overwrite newer database changes.
- Add server-side validation, case-insensitive duplicate-name protection, generated branch IDs and audit events for create/update/delete/reset.
- Prevent branch deletion when a database device references it, using the existing foreign-key constraint.
- Add a database status endpoint and automated repository tests for initialization, persistence, duplicate protection, referential integrity, audit history, legacy import and reset behavior.

### Notes
- Branch registry records are persistent local SQLite data in the packaged Electron app. Device records and monitoring states remain demo data in this increment.
- No live network requests, discovery, SNMP, router changes, NVR operations or remote commands are enabled.
- The database is stored under the application's per-user data directory and is not removed by the installer uninstall setting.

## 0.6.0 — Phase 1 core schema and API/security contract

### Added
- Add the first versioned SQLite migration for the single-administrator account, revocable authentication sessions, branch registry, normalized device inventory, manually maintained device ports and audit events.
- Add relational constraints and indexes for branch ownership, parent-device relationships, device types/statuses, unique port numbering, VLAN ranges and audit lookup.
- Define the versioned REST API surface, one-time administrator bootstrap, Argon2id password hashing, hashed opaque session tokens, secure cookie requirements and server-side authorization boundaries.
- Document the Phase 1 implementation sequence and acceptance criteria.

### Notes
- This is the Phase 1 foundation increment. The schema and API contract are not yet connected to the running app; the UI remains in explicitly disclosed demo mode.
- No default credentials, device secrets, network discovery, SNMP, ICMP, remote commands or endpoint-agent operations were added.
- Phase 0 UI/UX implementation is complete; manual Windows installation and visual acceptance remain in Phase 0.5 QA.

## 0.5.22 — Dashboard and inventory UX accuracy

### Improved
- Replace hard-coded dashboard activity claims with a transparent summary derived from the current local inventory and demo job queue; remove misleading router-check and agent-heartbeat events.
- Include every registered branch in the device branch filter, including branches with no assigned devices, while retaining legacy inventory branch values.
- Add pressed-state semantics to inventory and notification filters and provide a clear, actionable empty state when inventory filters return no results.
- Report the full registered branch count rather than only branches currently represented by devices.
- Compact the sidebar further in very short desktop windows so all navigation destinations remain visible without an internal scrollbar.

### Notes
- UI/UX and local-data accuracy only; no backend, discovery or network operations were introduced.

## 0.5.21 — Safer report exports

### Improved
- Keep generated CSV object URLs alive briefly after the browser receives the download click, then revoke them to avoid interrupting downloads.
- Append the temporary download anchor to the document before clicking and remove it immediately afterward.
- Neutralize spreadsheet formula prefixes in exported values to reduce CSV formula-injection risk when files are opened in spreadsheet software.

### Notes
- Report export UX and output safety only; no backend, discovery or network operations were introduced.

## 0.5.20 — Dashboard sample-data clarity

### Improved
- Remove the inert dashboard period selector and present the chart window as a non-interactive sample label.
- Calculate the displayed sample availability average from the chart series instead of showing an unrelated fixed percentage.
- Identify the dashboard chart as illustrative data for assistive technology and clarify its time range.
- Replace the misleading refresh action with a clear local-demo data indicator; no live refresh is implied.

### Notes
- UI/UX accuracy only; no live monitoring, discovery or network operations were introduced.

## 0.5.19 — Interaction reliability and updater feedback

### Improved
- Prevent an earlier toast timeout from dismissing a newer notification.
- Handle update check, download and install promise failures in the UI and surface actionable error state instead of unhandled rejections.
- Revert the automatic update toggle when persisting the preference fails.
- Prevent update actions from being triggered in incompatible updater states and improve busy-state feedback.

### Notes
- UI/UX reliability only; no live monitoring or remote network operations were added.

## 0.5.18 — Data-driven dashboard and responsive interaction polish

### Improved
- Replace the fixed notification badge with an alert count derived from current device attention states and queued/running demo jobs.
- Calculate online device percentage and operational branch ratio from the local inventory instead of presenting fixed percentages.
- Clarify dashboard status labels so sample trends and attention states are not presented as live or critical telemetry.
- Improve dense-width layouts, mobile page reflow, disabled-control feedback and keyboard focus visibility for scrollable content.

### Notes
- UI/UX and demo-data accuracy only. No live monitoring, discovery, backend or remote operations were added.

## Earlier v0.5.x releases
See the GitHub release history for the complete UI/UX increments.

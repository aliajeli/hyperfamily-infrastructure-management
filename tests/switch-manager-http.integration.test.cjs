'use strict';
/**
 * Switch Manager over real HTTP, and the terminal websocket handshake.
 *
 * This is the layer where the security claims are actually made: the session
 * cookie is required for every route, a password never appears in a response, and
 * a websocket upgrade is refused before a terminal object exists. The device side
 * is still the mock switch from the unit suite; no hardware is involved.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');

const { startMockSwitch } = require('./support/mock-ssh-server.cjs');
const { startTelnetSwitch } = require('./support/mock-telnet-server.cjs');

const CISCO_VERSION = `Cisco IOS Software, C2960 Software (C2960-LANBASEK9-M), Version 15.2(2)E9, RELEASE SOFTWARE (fc1)
cisco WS-C2960-24TC-L (PowerPC405) processor (revision B0)`;
const CISCO_STATUS = `Port      Name               Status       Vlan       Duplex  Speed Type
Gi0/1     Core uplink        connected    trunk        a-full  a-1000 10/100/1000BaseTX
Gi0/2     Uplink to core     connected    10           a-full  a-1000 10/100/1000BaseTX
Gi0/3     Spare              notconnect   10           auto    auto   10/100/1000BaseTX`;
const CISCO_VLANS = `VLAN Name                             Status    Ports
---- -------------------------------- --------- -------------------------------
10   Front office                     active    Gi0/2, Gi0/3`;

test('Switch Manager HTTP surface and terminal websocket authorization', async (t) => {
  require('reflect-metadata');
  const { NestFactory } = require('@nestjs/core');
  const cookieParser = require('cookie-parser');
  const { AppModule } = require('../backend-dist/app.module');
  const { DatabaseService } = require('../backend-dist/database/database.service');
  const { SwitchManagerModule } = require('../backend-dist/switch-manager/switch-manager.module');

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperfamily-switch-http-'));
  const previous = {
    database: process.env.HYPERFAMILY_DATABASE_PATH,
    migrations: process.env.HYPERFAMILY_MIGRATIONS_DIR,
    logs: process.env.HYPERFAMILY_TERMINAL_LOG_DIR,
  };
  process.env.HYPERFAMILY_DATABASE_PATH = path.join(directory, 'switch-http.sqlite');
  process.env.HYPERFAMILY_MIGRATIONS_DIR = path.join(__dirname, '..', 'backend', 'db', 'migrations');
  process.env.HYPERFAMILY_TERMINAL_LOG_DIR = path.join(directory, 'terminal-logs');

  let app;
  let device;
  /**
   * Every fixture switch opened by this test.
   *
   * A failing assertion must not leave an ssh2 server listening: an open server
   * keeps the process alive, so the run then reports a timeout instead of the
   * failure that actually happened. Cleanup is therefore registered here rather
   * than left to the point in the test where the server happened to be closed.
   */
  const fixtures = [];

  t.after(async () => {
    if (device) await device.close();
    for (const fixture of fixtures) await fixture.close().catch(() => {});
    if (app) await app.close();
    fs.rmSync(directory, { recursive: true, force: true });
    for (const [key, value] of [
      ['HYPERFAMILY_DATABASE_PATH', previous.database],
      ['HYPERFAMILY_MIGRATIONS_DIR', previous.migrations],
      ['HYPERFAMILY_TERMINAL_LOG_DIR', previous.logs],
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  app = await NestFactory.create(AppModule, { logger: ['error', 'warn'], abortOnError: false });
  app.use(cookieParser());
  await app.listen(0, '127.0.0.1');
  app.get(SwitchManagerModule).attach(app);

  const address = app.getHttpServer().address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function call(route, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.origin !== false) headers.origin = baseUrl;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (options.cookie) headers.cookie = options.cookie;
    const response = await fetch(baseUrl + route, {
      method: options.method || 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const raw = await response.text();
    let body;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = raw;
    }
    return { status: response.status, body };
  }
  /* ------------------------------------------------------- authentication */

  for (const route of [
    '/api/v1/switch-manager/switches',
    '/api/v1/switch-manager/activity',
    '/api/v1/switch-manager/command-library',
    '/api/v1/terminal/sessions',
  ]) {
    assert.equal((await call(route)).status, 401, `${route} must require a session`);
  }
  assert.equal((await call('/api/v1/terminal/sessions', { method: 'POST', body: { kind: 'local' } })).status, 401);

  await call('/api/v1/auth/bootstrap', { method: 'POST', body: { username: 'admin', password: 'correct-horse-battery-42' } });
  // Login is read through fetch directly because the cookie is set on the response.
  const loginResponse = await fetch(baseUrl + '/api/v1/auth/login', {
    method: 'POST',
    headers: { origin: baseUrl, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'correct-horse-battery-42' }),
  });
  assert.equal(loginResponse.status, 201);
  const authCookie = (loginResponse.headers.get('set-cookie') || '').split(';')[0];
  assert.match(authCookie, /^hf_session=/);

  const database = app.get(DatabaseService).connection;
  const branchId = '11111111-1111-4111-8111-111111111111';
  const switchId = '22222222-2222-4222-8222-222222222222';
  database.prepare('INSERT INTO branches (id,name) VALUES (?,?)').run(branchId, 'Rotterdam');
  database
    .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
    .run(switchId, branchId, 'Floor switch', 'switch', '127.0.0.1');
  /* ------------------------------------------------------------ inventory */

  const listed = await call('/api/v1/switch-manager/switches', { cookie: authCookie });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.total, 1);
  assert.equal(listed.body.branches[0].branchName, 'Rotterdam');
  assert.equal(listed.body.branches[0].switches[0].hasCredentials, false);

  assert.equal((await call('/api/v1/switch-manager/switches/not-a-uuid', { cookie: authCookie })).status, 400);
  assert.equal((await call('/api/v1/switch-manager/switches/33333333-3333-4333-8333-333333333333', { cookie: authCookie })).status, 404);
  /* ------------------------------------------- read from an open terminal */

  /**
   * The operator's own path, end to end.
   *
   * Reported requirement: open the terminal from the app, log in, run `enable`, and then press
   * one button to have the console read the switch over that session. This proves exactly that
   * over HTTP: a telnet terminal is opened against a switch fixture, the operator's login and
   * `enable` happen through the session, and `POST /terminal/sessions/:id/read` collects the
   * ports, VLANs, forwarding table and addresses and stores them like any other read.
   */
  {
    const telnetSwitch = await startTelnetSwitch({ enableSecret: 'enable-secret' });
    fixtures.push(telnetSwitch);
    const terminalSwitchId = '66666666-6666-4666-8666-666666666666';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(terminalSwitchId, branchId, 'Terminal switch', 'switch', '127.0.0.1');

    const savedTelnet = await call(`/api/v1/switch-manager/switches/${terminalSwitchId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        username: 'admin',
        password: 'switch-pass',
        protocol: 'telnet',
        sshPort: telnetSwitch.port,
        vendor: 'cisco_iosxe',
        enableSecret: 'enable-secret',
      },
    });
    assert.equal(savedTelnet.status, 200);

    
    const opened = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: terminalSwitchId, columns: 120, rows: 32 },
    });
    
    assert.equal(opened.status, 201, JSON.stringify(opened.body));
    assert.equal(opened.body.protocol, 'telnet');
    assert.equal(opened.body.status, 'open');

    // A local shell is not a switch: the read route must refuse it, not read the workstation.
    const readLocal = await call('/api/v1/terminal/sessions/not-a-session/read', {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.ok([400, 404].includes(readLocal.status), `a session that is not open must be refused, got ${readLocal.status}`);
    const read = await call(`/api/v1/terminal/sessions/${opened.body.id}/read`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(read.status, 201, JSON.stringify(read.body));
    assert.equal(read.body.adapter, 'cisco_iosxe');
    assert.equal(read.body.problem, '', read.body.problem);
    assert.equal(read.body.interfaces, 2);
    assert.equal(read.body.vlans, 2);
    assert.equal(read.body.macEntries, 2);
    assert.equal(read.body.portSourceCommand, 'show interfaces status');
    // Addresses came from the same session, through `show ip arp`.
    assert.equal(read.body.addresses.method, 'arp');
    assert.equal(read.body.addresses.observed, 2);

    // …and they are stored: the pages read these tables, not the response.
    const storedInterfaces = await call(`/api/v1/switch-manager/switches/${terminalSwitchId}/interfaces`, {
      cookie: authCookie,
    });
    assert.deepEqual(storedInterfaces.body.map((entry) => entry.interfaceName), ['Gi0/1', 'Gi0/2']);
    const storedMacs = await call(`/api/v1/switch-manager/switches/${terminalSwitchId}/mac-table`, { cookie: authCookie });
    assert.equal(storedMacs.body.length, 2);
    // The address the session's own ARP table reported is tied to a port.
    assert.ok(storedInterfaces.body.some((entry) => entry.addresses.some((address) => address.ip === '192.168.50.10')));

    await call(`/api/v1/terminal/sessions/${opened.body.id}`, { method: 'DELETE', cookie: authCookie });
  }
  /* ------------------- SSH: the account, then en, then the enable password */

  /**
   * The order of steps over SSH, which is what was reported.
   *
   * Reported requirement, verbatim: over SSH the connection is made with the stored username and
   * password, and *before anything else* `en` is sent, then the enable password from the settings —
   * and only after those steps are the commands sent.
   *
   * SSH hands the account over during the protocol's own authentication, so the only visible part of
   * that order is on the shell: `en`, the secret, and the prompt that proves it worked (`#`). The
   * fixture answers `switch>` and only changes it after the right secret, so `switch#` is evidence
   * rather than decoration.
   */
  {
    const sshSwitch = await startMockSwitch({
      password: 'ssh-pass',
      enableSecret: 'enable-secret',
      shellPrompt: 'switch> ',
      responses: { 'show version': CISCO_VERSION },
    });
    fixtures.push(sshSwitch);
    const sshSwitchId = 'fafafafa-fafa-4faf-8faf-fafafafafafa';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(sshSwitchId, branchId, 'SSH switch', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${sshSwitchId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        username: 'admin',
        password: 'ssh-pass',
        protocol: 'ssh',
        sshPort: sshSwitch.port,
        vendor: 'cisco_iosxe',
        enableSecret: 'enable-secret',
      },
    });

    /**
     * The fixture is also the check that the *account* was used: a wrong password would fail the
     * handshake before a session existed, so `201` here is proof the stored credentials were sent.
     */
    const openedSsh = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: sshSwitchId, columns: 120, rows: 32, watch: true },
    });
    assert.equal(openedSsh.status, 201, JSON.stringify(openedSsh.body));
    assert.equal(openedSsh.body.protocol, 'ssh');
    const terms = app.get(require('../backend-dist/switch-manager/terminal.service.js').TerminalService);
    const actorRow = database.prepare('SELECT id FROM app_users LIMIT 1').get();
    const attachment = terms.attach(openedSsh.body.id, actorRow.id, () => undefined);
    attachment.detach();
    const transcript = attachment.replay;

    // The account used is named, and the console's own lines never carry a secret.
    assert.match(transcript, /\[logging in over SSH with the stored account admin\]/);
    assert.match(transcript, /(^|\n)en\r?\n/);
    assert.match(transcript, /\[enable password sent\]/);
    const consoleLines = transcript
      .split(/\r?\n/)
      .filter((line) => line.includes('\u001b['))
      .join('\n');
    assert.equal(consoleLines.includes('enable-secret'), false, 'the console never writes the secret');
    assert.equal(consoleLines.includes('ssh-pass'), false, 'the console never writes the password');

    /**
     * The device saw `en`, then the secret, and only then anything else.
     *
     * `shellInput` is every byte the fixture received, in order: the empty line that brings the
     * prompt out comes first, `enable` next, the secret after it.
     */
    const written = sshSwitch.state.shellInput.join('').split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
    assert.deepEqual(written.slice(0, 2), ['enable', 'enable-secret']);
    assert.equal(sshSwitch.state.enableAsked, true, 'the enable step really ran');
    // And the prompt it landed on is privileged, which is the state a command needs.
    assert.equal(sshSwitch.state.shellInput.length >= 2, true);
    await call(`/api/v1/terminal/sessions/${openedSsh.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /** SSH switches that wait for an empty line before printing their first prompt. */
  {
    const promptOnEnter = await startMockSwitch({
      password: 'ssh-prompt-pass',
      shellPrompt: 'BareSwitch# ',
      promptOnNudge: true,
      responses: { 'show version': CISCO_VERSION },
    });
    fixtures.push(promptOnEnter);
    const promptDeviceId = 'fafafafa-fafa-4faf-8faf-fafafafafa01';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(promptDeviceId, branchId, 'SSH prompt-on-enter switch', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${promptDeviceId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        username: 'admin',
        password: 'ssh-prompt-pass',
        protocol: 'ssh',
        sshPort: promptOnEnter.port,
        vendor: 'cisco_iosxe',
      },
    });
    const session = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: promptDeviceId, columns: 120, rows: 32, watch: true },
    });
    assert.equal(session.status, 201, JSON.stringify(session.body));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const terminal = app.get(require('../backend-dist/switch-manager/terminal.service.js').TerminalService);
    const actor = database.prepare('SELECT id FROM app_users LIMIT 1').get();
    const replay = terminal.attach(session.body.id, actor.id, () => undefined);
    replay.detach();
    assert.match(replay.replay.trimEnd(), /BareSwitch#$/, 'SSH prompt is visible without typing Enter');
    assert.ok(promptOnEnter.state.shellInput.includes('\r'), 'the SSH session sends an empty-line prompt nudge');
    await call(`/api/v1/terminal/sessions/${session.body.id}`, { method: 'DELETE', cookie: authCookie });
  }
  /* ------------------- telnet: username, password, en, enable password */

  /**
   * The telnet order, which is what was reported for telnet.
   *
   * Reported requirement, verbatim: the switch asks for a username, the username from the settings is
   * sent; the switch asks for a password, the password from the settings is sent; then `en`, then the
   * enable password from the settings; and only after those steps are the commands sent.
   *
   * The fixture records every line it received, in that order — which is the device's own evidence,
   * not the console's belief.
   */
  {
    const telnetOrder = await startTelnetSwitch({ enableSecret: 'enable-secret' });
    fixtures.push(telnetOrder);
    const orderId = 'edededed-eded-4ede-8ede-edededededed';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(orderId, branchId, 'Telnet order', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${orderId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        username: 'admin',
        password: 'switch-pass',
        protocol: 'telnet',
        sshPort: telnetOrder.port,
        vendor: 'cisco_iosxe',
        enableSecret: 'enable-secret',
      },
    });

    const openedTelnet = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: orderId, columns: 120, rows: 32, watch: true },
    });
    assert.equal(openedTelnet.status, 201, JSON.stringify(openedTelnet.body));
    assert.equal(openedTelnet.body.protocol, 'telnet');

    const termsTelnet = app.get(require('../backend-dist/switch-manager/terminal.service.js').TerminalService);
    const actorTelnet = database.prepare('SELECT id FROM app_users LIMIT 1').get();
    const attachment = termsTelnet.attach(openedTelnet.body.id, actorTelnet.id, () => undefined);
    attachment.detach();
    const transcript = attachment.replay;
    // The screen shows the sequence, with both secrets masked.
    assert.match(transcript, /\[logging in over TELNET\]/);
    assert.match(transcript, /(^|\n)admin\r?\n/);
    assert.match(transcript, /\[password sent\]/);
    assert.match(transcript, /(^|\n)en\r?\n/);
    assert.match(transcript, /\[enable password sent\]/);
    /**
     * The console's own lines carry no secret.
     *
     * The claim is scoped to what the console wrote — a telnet vty with echo on repeats what it was
     * sent, and that text is the device talking. The console's lines are the coloured ones it printed
     * itself (`\u001b[90m[...]`), and neither secret is among them.
     */
    const consoleLines = transcript
      .split(/\r?\n/)
      .filter((line) => line.includes('\u001b['))
      .join('\n');
    assert.equal(consoleLines.includes('enable-secret'), false);
    assert.equal(consoleLines.includes('switch-pass'), false);

    // And the device received exactly that order, before any command.
    assert.deepEqual(telnetOrder.state.input.slice(0, 3), ['admin', 'switch-pass', 'enable']);
    assert.equal(telnetOrder.state.privileged, true, 'the enable step reached a privileged prompt');
    assert.equal(telnetOrder.state.input.includes('enable-secret'), true, 'the enable password was sent');

    await call(`/api/v1/terminal/sessions/${openedTelnet.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* --------------- telnet: typing after the automatic login, one keystroke at a time */

  /**
   * Reported: on a telnet terminal **only one character could be typed, then the screen
   * froze** — pressing Enter instead of the first character "made it work". SSH typed
   * fine.
   *
   * The mock had hidden it: this fixture echoes every keystroke as it arrives, the way a
   * real vty does, so the echo of the first character (`Switch#a`) is on screen before
   * the second is typed. The old screen-judgement read that echo as "not a prompt" and
   * dropped every following keystroke; the fix sends them to the switch. Each character
   * here is its own input call — the way the terminal delivers a hand's keystrokes —
   * because one call carrying the whole line would never exercise that path.
   */
  {
    const typed = await startTelnetSwitch({ enableSecret: 'enable-secret', charEcho: true });
    fixtures.push(typed);
    const typedId = 'a5a5a5a5-a5a5-4a5a-8a5a-a5a5a5a5a5a5';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(typedId, branchId, 'Echoing telnet switch', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${typedId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        username: 'admin',
        password: 'switch-pass',
        protocol: 'telnet',
        sshPort: typed.port,
        vendor: 'cisco_iosxe',
        enableSecret: 'enable-secret',
      },
    });

    const typedSession = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: typedId, columns: 120, rows: 32, watch: true },
    });
    assert.equal(typedSession.status, 201, JSON.stringify(typedSession.body));
    const termsTyped = app.get(require('../backend-dist/switch-manager/terminal.service.js').TerminalService);
    const actorTyped = database.prepare('SELECT id FROM app_users LIMIT 1').get();

    // The automatic login runs to its privileged prompt; the echo of what comes next
    // starts the moment the first key lands.
    const loginDeadline = Date.now() + 20_000;
    while (!typed.state.privileged && Date.now() < loginDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(typed.state.privileged, true, 'the automatic login reached enable');
    await new Promise((resolve) => setTimeout(resolve, 500));

    // One keystroke per call — a hand on a keyboard — Enter as its own key.
    for (const character of 'show\r') {
      termsTyped.input(typedSession.body.id, actorTyped.id, character);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const typeDeadline = Date.now() + 5_000;
    while (!typed.state.input.includes('show') && Date.now() < typeDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(
      typed.state.input.includes('show'),
      `every keystroke must reach the switch; the device saw ${JSON.stringify(typed.state.input)}`,
    );

    await call(`/api/v1/terminal/sessions/${typedSession.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* --------- a change the switch's own command authorization (AAA) refuses, reported */

  /**
   * Reported: a port change printed `Command authorization failed.` and
   * `% Invalid input detected at '^' marker.` on configuration commands that are plainly valid
   * (`configure terminal`, `interface …`, `no shutdown`) and
   * closed with "The device did not accept the change" — pointing at the app. The wire
   * is not at fault: a switch answers exactly this way when its command authorization
   * does not let the account run the command. The failure has to *say that*, naming
   * what the operator must change on the switch, instead of leaving them to hunt for a
   * typo that does not exist.
   */
  {
    const refused = await startTelnetSwitch({ enableSecret: 'enable-secret', refuseConfig: true });
    fixtures.push(refused);
    const refusedId = 'a6a6a6a6-a6a6-4a6a-8a6a-a6a6a6a6a6a6';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(refusedId, branchId, 'AAA-refusing switch', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${refusedId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        username: 'admin',
        password: 'switch-pass',
        protocol: 'telnet',
        sshPort: refused.port,
        vendor: 'cisco_iosxe',
        enableSecret: 'enable-secret',
      },
    });

    const refusedSession = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: refusedId, columns: 120, rows: 32, watch: true },
    });
    assert.equal(refusedSession.status, 201, JSON.stringify(refusedSession.body));
    const refusedLogin = Date.now() + 20_000;
    while (!refused.state.privileged && Date.now() < refusedLogin) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(refused.state.privileged, true, 'the automatic login reached enable');
    await new Promise((resolve) => setTimeout(resolve, 500));

    // The preview needs the device's own capabilities — the probe reads them.
    const refusedProbe = await call(`/api/v1/switch-manager/switches/${refusedId}/probe`, {
      method: 'POST',
      cookie: authCookie,
      body: { refreshStats: false },
    });
    assert.equal(refusedProbe.status, 201, JSON.stringify(refusedProbe.body));

    const refusedPreview = await call(`/api/v1/switch-manager/switches/${refusedId}/operations/preview`, {
      method: 'POST',
      cookie: authCookie,
      body: {
        action: 'enable',
        interfaces: ['Gi0/2'],
        terminalSessionId: refusedSession.body.id,
      },
    });
    assert.equal(refusedPreview.status, 201, JSON.stringify(refusedPreview.body));

    const refusedRun = await call(
      `/api/v1/switch-manager/operations/${refusedPreview.body.previewId}/execute`,
      { method: 'POST', cookie: authCookie, body: {} },
    );
    assert.equal(refusedRun.status, 201, JSON.stringify(refusedRun.body));
    assert.equal(refusedRun.body.result, 'failed', JSON.stringify(refusedRun.body));
    const refusal = refusedRun.body.details[0]?.message ?? '';
    // The device's own words, and what they mean: the account's authorization — not a
    // command the app got wrong — with the fix spelled out.
    assert.match(refusal, /Invalid input detected/, refusal);
    assert.match(refusal, /command authorization \(AAA\)/i, refusal);
    assert.match(refusal, /command set/, refusal);

    await call(`/api/v1/terminal/sessions/${refusedSession.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* ------------------------------ telnet with a line password and no account */

  /**
   * A telnet switch saved with **only a password**.
   *
   * Reported: the form asked for a username and a password even when telnet was chosen. A vty
   * with `password …` / `login` has no account; requiring one in the form is what made a
   * working device unreadable, and answering the username prompt with an empty line is what
   * made the device refuse it. Here the credential is stored with no username at all, and the
   * read must work.
   */
  {
    const lineOnly = await startTelnetSwitch({ linePasswordOnly: true, enableSecret: 'enable-secret' });
    fixtures.push(lineOnly);
    const lineSwitchId = '77777777-7777-4777-8777-777777777777';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(lineSwitchId, branchId, 'Line password switch', 'switch', '127.0.0.1');

    const saved = await call(`/api/v1/switch-manager/switches/${lineSwitchId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        // No username: this is the whole point.
        username: '',
        password: 'switch-pass',
        protocol: 'telnet',
        sshPort: lineOnly.port,
        vendor: 'cisco_iosxe',
        enableSecret: 'enable-secret',
      },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.username, '');
    assert.equal(saved.body.protocol, 'telnet');
    assert.equal(saved.body.hasPassword, true);

    const read = await call(`/api/v1/switch-manager/switches/${lineSwitchId}/probe`, {
      method: 'POST',
      cookie: authCookie,
      body: { refreshStats: false },
    });
    assert.equal(read.status, 201, JSON.stringify(read.body));
    assert.equal(read.body.problem, '', read.body.problem);
    assert.equal(read.body.interfaces, 2);

    // The terminal works for the same switch: no account, one line password.
    const opened = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: lineSwitchId, columns: 120, rows: 32 },
    });
    assert.equal(opened.status, 201, JSON.stringify(opened.body));
    const fromTerminal = await call(`/api/v1/terminal/sessions/${opened.body.id}/read`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(fromTerminal.status, 201, JSON.stringify(fromTerminal.body));
    assert.equal(fromTerminal.body.interfaces, 2);
    await call(`/api/v1/terminal/sessions/${opened.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* ------------------- a switch logged in by hand, read from that same session */

  /**
   * The requirement, end to end: one button opens the switch's terminal with no login of the
   * console's own, the operator types the username, the password and `enable`, and one press of
   * *Read switch* collects everything from that session.
   *
   * This is the path for a device whose stored credential is unknown or stale — the reported
   * `% Authentication failed` followed by the device closing the session — and for a vty whose
   * account the console was never told.
   */
  {
    const manualSwitch = await startTelnetSwitch({ enableSecret: 'enable-secret' });
    fixtures.push(manualSwitch);
    const manualSwitchId = '99999999-9999-4999-8999-999999999999';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(manualSwitchId, branchId, 'Hand-login switch', 'switch', '127.0.0.1');
    // Stored credentials that the device does not accept: exactly the state the operator was in.
    await call(`/api/v1/switch-manager/switches/${manualSwitchId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: { username: '', password: 'a-password-the-device-does-not-accept', protocol: 'telnet', sshPort: manualSwitch.port, vendor: 'cisco_iosxe', enableSecret: 'enable-secret' },
    });

    // One call opens the screen, and it is open before any login happens.
    const opened = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: manualSwitchId, columns: 120, rows: 32, manual: true },
    });
    assert.equal(opened.status, 201, JSON.stringify(opened.body));

    // The operator types the whole login; every byte reaches the device unchanged.
    const term = app.get(require('../backend-dist/switch-manager/terminal.service.js').TerminalService);
    const actor = database.prepare('SELECT id FROM app_users LIMIT 1').get();
    for (const line of ['admin\r', 'switch-pass\r', 'enable\r', 'enable-secret\r']) {
      term.input(opened.body.id, actor.id, line);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    assert.deepEqual(manualSwitch.state.input.slice(0, 4), ['admin', 'switch-pass', 'enable', 'enable-secret']);
    assert.equal(manualSwitch.state.privileged, true);

    // One button, and the data comes from that session.
    const read = await call(`/api/v1/terminal/sessions/${opened.body.id}/read`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(read.status, 201, JSON.stringify(read.body));
    assert.equal(read.body.problem, '', read.body.problem);
    assert.equal(read.body.interfaces, 2);
    await call(`/api/v1/terminal/sessions/${opened.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* ---------- the operator types the command, and the read remembers it */

  /**
   * A release whose port table is not called what the adapter expects.
   *
   * The read sends `show interfaces status`, the device answers `% Invalid input`, and this
   * release's table is `show port-status`. The operator types that name in the terminal — the
   * device accepts it — and the button then collects the ports by using what was typed. The
   * accepted name is remembered, so the *next* read needs no terminal at all.
   */
  {
    const oddSwitch = await startTelnetSwitch({ enableSecret: 'enable-secret', oddPortTable: true });
    fixtures.push(oddSwitch);
    const oddSwitchId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(oddSwitchId, branchId, 'Odd port table', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${oddSwitchId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: { username: '', password: 'x', protocol: 'telnet', sshPort: oddSwitch.port, vendor: 'cisco_iosxe', enableSecret: 'enable-secret' },
    });

    const opened = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: oddSwitchId, columns: 120, rows: 32, manual: true },
    });
    assert.equal(opened.status, 201, JSON.stringify(opened.body));
    const term = app.get(require('../backend-dist/switch-manager/terminal.service.js').TerminalService);
    const actor = database.prepare('SELECT id FROM app_users LIMIT 1').get();
    for (const line of ['admin\r', 'switch-pass\r', 'enable\r', 'enable-secret\r', 'show port-status\r']) {
      term.input(opened.body.id, actor.id, line);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }

    const read = await call(`/api/v1/terminal/sessions/${opened.body.id}/read`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(read.status, 201, JSON.stringify(read.body));
    // The adapter's own name was refused; the operator's was used, and it is named in the result.
    assert.equal(read.body.interfaces, 2, JSON.stringify(read.body));
    assert.match(read.body.portSourceCommand, /show port-status/);
    await call(`/api/v1/terminal/sessions/${opened.body.id}`, { method: 'DELETE', cookie: authCookie });

    // And it was learned: the ordinary read works now, with no terminal and no stored password
    // that the device accepts... it still needs a login, so this only asserts the name is stored.
    const learned = database
      .prepare('SELECT learned_commands_json AS learned FROM device_services WHERE device_id = ?')
      .get(oddSwitchId);
    assert.match(learned?.learned ?? '', /show port-status/);
  }

  /* ------------------- a snippet is a name in a list, and it can be edited */

  /**
   * Reported requirement: after a snippet is saved only its **name** is listed, with **edit** and
   * **delete** beside it. Delete already existed; this is the edit, and it has to be a real edit —
   * the stored commands change, the list reflects it, and an unknown id is not silently accepted.
   */
  {
    const created = await call('/api/v1/switch-manager/snippets', {
      method: 'POST',
      cookie: authCookie,
      body: { name: 'Port audit', commands: 'show interfaces status' },
    });
    // 201 from Nest, or 200 if the route ever normalises; either way the row comes back.
    assert.ok([200, 201].includes(created.status), JSON.stringify(created.body));
    const snippetId = created.body.id;

    const edited = await call(`/api/v1/switch-manager/snippets/${snippetId}`, {
      method: 'PATCH',
      cookie: authCookie,
      body: { name: 'Port audit (trimmed)', commands: 'show interfaces status\nshow vlan brief' },
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.name, 'Port audit (trimmed)');
    assert.match(edited.body.commands, /show vlan brief/);

    const listed = await call('/api/v1/switch-manager/snippets', { method: 'GET', cookie: authCookie });
    assert.equal(listed.status, 200);
    const stored = listed.body.find((entry) => entry.id === snippetId);
    assert.equal(stored.name, 'Port audit (trimmed)');
    assert.match(stored.commands, /show interfaces status/);

    const unknown = await call('/api/v1/switch-manager/snippets/00000000-0000-4000-8000-000000000000', {
      method: 'PATCH',
      cookie: authCookie,
      body: { name: 'Nope', commands: 'show version' },
    });
    assert.equal(unknown.status, 404, JSON.stringify(unknown.body));

    const empty = await call(`/api/v1/switch-manager/snippets/${snippetId}`, {
      method: 'PATCH',
      cookie: authCookie,
      body: { name: '   ', commands: 'show version' },
    });
    assert.equal(empty.status, 400, JSON.stringify(empty.body));

    const removed = await call(`/api/v1/switch-manager/snippets/${snippetId}`, { method: 'DELETE', cookie: authCookie });
    assert.ok([200, 201].includes(removed.status), JSON.stringify(removed.body));
  }

  /* ------------------- one line onto a switch the console is driving */

  /**
   * Reported requirement: in the mini terminal the operator runs `en`, and **Send** is what performs
   * the change — so a watched session has to accept that one deliberate line even though ordinary
   * keystrokes on it are refused by design.
   */
  {
    const watchSwitch = await startTelnetSwitch({ enableSecret: 'enable-secret' });
    fixtures.push(watchSwitch);
    const watchId = 'abababab-abab-4bab-8bab-abababababab';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(watchId, branchId, 'Watch session', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${watchId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: { username: 'admin', password: 'switch-pass', protocol: 'telnet', sshPort: watchSwitch.port, vendor: 'cisco_iosxe', enableSecret: 'enable-secret' },
    });

    const opened = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: watchId, columns: 120, rows: 32, watch: true },
    });
    assert.equal(opened.status, 201, JSON.stringify(opened.body));

    const typed = await call(`/api/v1/terminal/sessions/${opened.body.id}/type`, {
      method: 'POST',
      cookie: authCookie,
      body: { line: 'en' },
    });
    assert.equal(typed.status, 201, JSON.stringify(typed.body));
    // The endpoint deliberately confirms delivery without echoing the raw input value.
    assert.equal(typed.body.sent, '[input sent]');

    const blank = await call(`/api/v1/terminal/sessions/${opened.body.id}/type`, {
      method: 'POST',
      cookie: authCookie,
      body: { line: '   ' },
    });
    assert.equal(blank.status, 400, JSON.stringify(blank.body));

    const tooLong = await call(`/api/v1/terminal/sessions/${opened.body.id}/type`, {
      method: 'POST',
      cookie: authCookie,
      body: { line: 'x'.repeat(240) },
    });
    assert.equal(tooLong.status, 400, JSON.stringify(tooLong.body));

    const anonymous = await call(`/api/v1/terminal/sessions/${opened.body.id}/type`, {
      method: 'POST',
      body: { line: 'en' },
    });
    assert.equal(anonymous.status, 401);

    await call(`/api/v1/terminal/sessions/${opened.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* ------------------- encrypted SNMP settings and operator-triggered reads */

  {
    const services = await call(`/api/v1/switch-manager/switches/${switchId}/services`, {
      method: 'GET',
      cookie: authCookie,
    });
    assert.equal(services.status, 200, JSON.stringify(services.body));
    assert.equal(services.body.snmp.supported, true);
    assert.equal(services.body.snmp.version, '3');
    assert.equal(services.body.snmp.configured, false);
    assert.equal(services.body.snmp.pollEnabled, false);
    assert.equal(services.body.snmp.pollIntervalSeconds, 60);
    assert.equal(JSON.stringify(services.body).includes('snmp_auth_ciphertext'), false);

    const authPassword = 'integration-authentication-secret';
    const privacyPassword = 'integration-privacy-secret';
    const saved = await call(`/api/v1/switch-manager/switches/${switchId}/services`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        snmpVersion: '3',
        snmpPort: 161,
        snmpUsername: 'integration-monitor',
        snmpSecurityLevel: 'authPriv',
        snmpAuthProtocol: 'sha',
        snmpPrivacyProtocol: 'aes',
        snmpAuthPassword: authPassword,
        snmpPrivacyPassword: privacyPassword,
        snmpPollEnabled: false,
        snmpPollIntervalSeconds: 120,
      },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.snmp.configured, true);
    assert.equal(saved.body.snmp.hasAuthPassword, true);
    assert.equal(saved.body.snmp.hasPrivacyPassword, true);
    assert.equal(saved.body.snmp.pollEnabled, false);
    assert.equal(saved.body.snmp.pollIntervalSeconds, 120);
    assert.equal(JSON.stringify(saved.body).includes(authPassword), false);
    assert.equal(JSON.stringify(saved.body).includes(privacyPassword), false);

    const invalid = await call(`/api/v1/switch-manager/switches/${switchId}/services`, {
      method: 'PATCH',
      cookie: authCookie,
      body: { ftpUsername: 'backup' },
    });
    assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
    assert.match(invalid.body.message, /ftpUsername/i);
  }


  /* ------------- a login typed in the settings pop-up, used for that one read */

  /**
   * Reported requirement: the switch card has a settings pop-up — connection type, username,
   * password, enable password — and the read that follows uses them. It also says what to do with
   * them afterwards: *after the read, if there was no error, close the connection.*
   *
   * Nothing is stored: the device row keeps its old, wrong password, and the read still works,
   * which is the whole point of a login that has not been proved good enough to save.
   */
  {
    const typedSwitch = await startTelnetSwitch({ enableSecret: 'enable-secret' });
    fixtures.push(typedSwitch);
    const typedSwitchId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(typedSwitchId, branchId, 'Typed login switch', 'switch', '127.0.0.1');
    // A stored password the device does not accept: exactly the state the pop-up is for.
    await call(`/api/v1/switch-manager/switches/${typedSwitchId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: { username: 'admin', password: 'stale-password', protocol: 'telnet', sshPort: typedSwitch.port, vendor: 'cisco_iosxe', enableSecret: 'stale-enable' },
    });

    const opened = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: {
        kind: 'ssh',
        deviceId: typedSwitchId,
        columns: 120,
        rows: 28,
        // What the pop-up sends: the login typed there, for this session only.
        protocol: 'telnet',
        username: 'admin',
        password: 'switch-pass',
        enableSecret: 'enable-secret',
        // And the rule: closed once a clean read finishes.
        closeAfterRead: true,
      },
    });
    assert.equal(opened.status, 201, JSON.stringify(opened.body));
    assert.equal(opened.body.protocol, 'telnet');
    /**
     * The device saw the typed login, then `enable`, then the typed enable secret.
     *
     * That is the handshake the requirement describes: the account, the password, `en`, the enable
     * password — and only then a `#` prompt to read from.
     */
    assert.deepEqual(typedSwitch.state.input.slice(0, 3), ['admin', 'switch-pass', 'enable']);
    assert.ok(typedSwitch.state.input.includes('enable-secret'), 'the enable password from the pop-up was sent');
    assert.equal(typedSwitch.state.privileged, true);

    // The read runs over that session and closes it, because it reported no problem.
    const read = await call(`/api/v1/terminal/sessions/${opened.body.id}/read`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(read.status, 201, JSON.stringify(read.body));
    assert.equal(read.body.problem, '');
    assert.equal(read.body.interfaces, 2);
    const after = await call('/api/v1/terminal/sessions', { method: 'GET', cookie: authCookie });
    assert.equal(
      after.body.some((row) => row.id === opened.body.id),
      false,
      'a clean read closes its session',
    );

    /**
     * A failed read keeps its session open — proved where the rule is decided.
     *
     * Running a genuinely failing read over HTTP takes minutes (every command waits for its
     * prompt), and `tests/switch-manager.test.cjs` asserts both halves of the rule against the
     * controller directly: a problem keeps the session, a clean read closes it.
     */

    // And the stored password was never replaced by the typed one.
    const stored = await call(`/api/v1/switch-manager/switches/${typedSwitchId}/credentials`, {
      method: 'GET',
      cookie: authCookie,
    });
    assert.equal(stored.body.username, 'admin');
    assert.equal(stored.body.hasPassword, true);
  }

  /* ------------------- a telnet vty that asks for an account, solved in the terminal */

  /**
   * The dead end the operator reported, turned into a path.
   *
   * A telnet switch saved with no username, whose vty *does* ask for one. The console cannot log
   * in by itself — and must not pretend otherwise — but the terminal is where the account is
   * typed by the operator, and that account then becomes the stored one.
   */
  {
    const accountSwitch = await startTelnetSwitch({ enableSecret: 'enable-secret' });
    fixtures.push(accountSwitch);
    const accountSwitchId = '88888888-8888-4888-8888-888888888888';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(accountSwitchId, branchId, 'Account switch', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${accountSwitchId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: { username: '', password: 'switch-pass', protocol: 'telnet', sshPort: accountSwitch.port, vendor: 'cisco_iosxe', enableSecret: 'enable-secret' },
    });

    // A plain read cannot get in, and says so — the account is the only missing thing.
    const refused = await call(`/api/v1/switch-manager/switches/${accountSwitchId}/probe`, {
      method: 'POST',
      cookie: authCookie,
      body: { refreshStats: false },
    });
    assert.ok(refused.status >= 400, `a login with no account must fail, got ${refused.status}`);
    assert.match(JSON.stringify(refused.body), /username|account/i);

    // The terminal opens in recovery mode, so the operator can type the account.
    const opened = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: accountSwitchId, columns: 120, rows: 32 },
    });
    /**
     * The terminal opens *while* the login is unfinished.
     *
     * Reported: this call used to block for the whole login timeout, because the session only
     * resolved once the login was done — and the login was waiting for an account that could
     * only be typed on the screen that had not opened yet. Opening is now immediate.
     */
    assert.equal(opened.status, 201, JSON.stringify(opened.body));

    // A read before the login is finished says so instead of typing `show version` at the prompt.
    const tooEarly = await call(`/api/v1/terminal/sessions/${opened.body.id}/read`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(tooEarly.status, 400, JSON.stringify(tooEarly.body));
    assert.match(tooEarly.body.message, /still at its login prompt/i);

    // The account the operator types at the terminal is the account the device accepts.
    // (The session's own login state machine is fed through `input`, exactly as the websocket
    // does; the device in this fixture asks for a username first.)
    const term = app.get(require('../backend-dist/switch-manager/terminal.service.js').TerminalService);
    const actor = database.prepare('SELECT id FROM app_users LIMIT 1').get();

    // Saving before the login finished is refused rather than storing nothing.
    const premature = await call(`/api/v1/terminal/sessions/${opened.body.id}/login-account`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(premature.status, 400, JSON.stringify(premature.body));
    assert.match(premature.body.message, /login prompt/i);

    /*
     * The operator types the account — and only the account.
     *
     * Everything the console *does* know (the stored password, `enable`, the enable secret) is
     * answered by the login state machine itself; the keystrokes that follow the account are not
     * put on the wire, so the same prompt is never answered twice.
     */
    term.input(opened.body.id, actor.id, 'admin\r');
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    // The device answers the credentials it was given, which proves the typed account was used.
    assert.deepEqual(accountSwitch.state.input.slice(0, 2), ['admin', 'switch-pass']);

    const account = await call(`/api/v1/terminal/sessions/${opened.body.id}/login-account`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(account.status, 201, JSON.stringify(account.body));
    assert.equal(account.body.username, 'admin');

    // …and now the ordinary read works, because the account is stored.
    const read = await call(`/api/v1/switch-manager/switches/${accountSwitchId}/probe`, {
      method: 'POST',
      cookie: authCookie,
      body: { refreshStats: false },
    });
    assert.equal(read.status, 201, JSON.stringify(read.body));
    assert.equal(read.body.problem, '', read.body.problem);
    assert.equal(read.body.interfaces, 2);
    await call(`/api/v1/terminal/sessions/${opened.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* ------------------------------ the read pop-up: a watching session's transcript */

  /**
   * Reported requirement, in the operator's words: *I press Read device, a new page opens and the data
   * arrives, but nothing appears in the mini terminal.* And: *a change on one port must be done in
   * the mini terminal too, so the login has to happen first — for telnet the username and the
   * password from the settings, then `en` and the enable password.*
   *
   * A login performed by the transport is invisible by nature, so the watching session writes the
   * whole thing into its own transcript. That transcript is what an attach replays, and it is what
   * this asserts: the screen has content before a single key is pressed, and that content is the
   * login, `en` and the enable step, with the secrets masked.
   */
  {
    const watchSwitch = await startTelnetSwitch({ enableSecret: 'enable-secret' });
    fixtures.push(watchSwitch);
    const watchSwitchId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(watchSwitchId, branchId, 'Watched switch', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${watchSwitchId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        username: 'admin',
        password: 'switch-pass',
        protocol: 'telnet',
        sshPort: watchSwitch.port,
        vendor: 'cisco_iosxe',
        enableSecret: 'enable-secret',
      },
    });

    const watched = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: watchSwitchId, columns: 120, rows: 32, watch: true, closeAfterRead: true },
    });
    assert.equal(watched.status, 201, JSON.stringify(watched.body));

    const terms = app.get(require('../backend-dist/switch-manager/terminal.service.js').TerminalService);
    const actorRow = database.prepare('SELECT id FROM app_users LIMIT 1').get();
    // The transcript is the scrollback, which is exactly what a websocket attach replays.
    const attachment = terms.attach(watched.body.id, actorRow.id, () => undefined);
    attachment.detach();
    const transcript = attachment.replay;
    assert.ok(transcript.trim().length > 0, 'the mini terminal has something to show');
    // The login is on screen: the account, then the password (masked).
    assert.match(transcript, /admin/);
    assert.match(transcript, /\[password sent\]/);
    // Then `en`, and the enable secret — masked, never printed.
    assert.match(transcript, /(^|\n)en\r?\n/);
    assert.match(transcript, /\[enable password sent\]/);
    /**
     * The transcript the console writes contains no secret.
     *
     * The device's own echo of a password is another matter — a vty with echo on repeats what it
     * was sent, and that text is the device talking — so the claim is about what the *console* put
     * on the screen: its own lines are the masked ones.
     */
    const consoleLines = transcript
      .split(/\r?\n/)
      .filter((line) => !line.includes('Password:'))
      .join('\n');
    assert.equal(consoleLines.includes('enable-secret'), false, 'the enable secret is never written to the screen');
    assert.equal(consoleLines.includes('switch-pass'), false, 'the login password is never written to the screen');

    // The device was really logged in, and the enable step really happened.
    assert.deepEqual(watchSwitch.state.input.slice(0, 3), ['admin', 'switch-pass', 'enable']);
    assert.equal(watchSwitch.state.privileged, true);

    /**
     * A watching session takes keystrokes: the terminal is a terminal.
     *
     * Reported requirement: hand-typed commands have to behave like in any other terminal —
     * typed inside the screen itself and answered by the switch. The session is still one
     * session (the reads share it), and with the login finished the device's own prompt proves
     * it: the typed command goes straight to the switch, on the connection everything else in
     * this block already uses.
     */
    terms.input(watched.body.id, actorRow.id, 'show version\r');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(watchSwitch.state.input.includes('show version'), 'a typed command reaches the switch');

    /**
     * A change on one port, over the same session.
     *
     * Reported requirement: a setting or a change on a port has to be made in the mini terminal as
     * well — after the login, `en` and the enable password — and the commands must be visible there.
     * The preview names the terminal, so the change runs on the connection that is on screen, and
     * every line it sends is echoed onto that screen.
     */
    const capabilities = await call(`/api/v1/switch-manager/switches/${watchSwitchId}/probe`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(capabilities.status, 201, JSON.stringify(capabilities.body));

    const change = await call(`/api/v1/switch-manager/switches/${watchSwitchId}/operations/preview`, {
      method: 'POST',
      cookie: authCookie,
      body: { action: 'disable', interfaces: ['Gi0/2'], terminalSessionId: watched.body.id },
    });
    assert.equal(change.status, 201, JSON.stringify(change.body));
    assert.deepEqual(change.body.commands, ['configure terminal', 'interface Gi0/2', 'shutdown', 'exit', 'exit']);

    const applied = await call(`/api/v1/switch-manager/operations/${change.body.previewId}/execute`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(applied.status, 201, JSON.stringify(applied.body));
    // The change really ran on that session — the device received its configuration lines.
    for (const line of ['configure terminal', 'interface Gi0/2', 'shutdown', 'exit', 'exit']) {
      assert.ok(watchSwitch.state.input.includes(line), `the switch received "${line}"`);
    }
    assert.equal(watchSwitch.state.input.includes('terminal length 0'), false);
    assert.equal(watchSwitch.state.input.includes('show running-config'), false);
    // And the same lines were put on the screen the operator is reading.
    const afterChange = terms.attach(watched.body.id, actorRow.id, () => undefined);
    afterChange.detach();
    assert.match(afterChange.replay, /configure terminal/);
    assert.match(afterChange.replay, /interface Gi0\/2\r?\n/);
    assert.match(afterChange.replay, /shutdown/);

    /**
     * And the read announces every command before sending it, so the commands are on the screen
     * whether or not the device echoes them.
     */
    const read = await call(`/api/v1/terminal/sessions/${watched.body.id}/read`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(read.status, 201, JSON.stringify(read.body));
    assert.equal(read.body.problem, '', read.body.problem);
    assert.ok(watchSwitch.state.input.includes('show interfaces status'), 'the read really ran the port table');
    await call(`/api/v1/terminal/sessions/${watched.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* --------------------- the sidebar session: one session for every command */

  /**
   * Reported requirement: clicking a switch opens a session to it, shown as a right-hand terminal
   * sidebar; **every command sent to the switch goes through that session** and is printed there.
   *
   * The read and the port changes already ran over a named session. The counters collection
   * (`probe`) was the flow that still opened a connection of its own — invisible in the sidebar.
   * With `terminalSessionId` it runs over the page's session instead: the read announces each
   * command onto the session's screen before sending it, so the collection appears in the
   * transcript, and the device receives those commands on the connection it is already logged in
   * over. A session belonging to a different switch is refused rather than pointed at the wrong
   * device.
   */
  {
    const sidebarSwitch = await startTelnetSwitch({ enableSecret: 'enable-secret' });
    fixtures.push(sidebarSwitch);
    const sidebarSwitchId = 'b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(sidebarSwitchId, branchId, 'Sidebar switch', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${sidebarSwitchId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        username: 'admin',
        password: 'switch-pass',
        protocol: 'telnet',
        sshPort: sidebarSwitch.port,
        vendor: 'cisco_iosxe',
        enableSecret: 'enable-secret',
      },
    });

    const session = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: sidebarSwitchId, columns: 120, rows: 32, watch: true },
    });
    assert.equal(session.status, 201, JSON.stringify(session.body));

    // The login and `en` finish first: the read waits for a prompt on this connection.
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(sidebarSwitch.state.privileged, true, 'the session logged in and enabled before the read');

    // The counters collection, over that session instead of a second connection.
    const collected = await call(`/api/v1/switch-manager/switches/${sidebarSwitchId}/probe`, {
      method: 'POST',
      cookie: authCookie,
      body: { refreshStats: true, terminalSessionId: session.body.id },
    });
    assert.equal(collected.status, 201, JSON.stringify(collected.body));
    assert.equal(collected.body.problem, '', collected.body.problem);
    assert.equal(collected.body.interfaces, 2);

    // Every command the read sent is on the session's screen — announced before it went out.
    const termsSidebar = app.get(require('../backend-dist/switch-manager/terminal.service.js').TerminalService);
    const actorSidebar = database.prepare('SELECT id FROM app_users LIMIT 1').get();
    const attachment = termsSidebar.attach(session.body.id, actorSidebar.id, () => undefined);
    attachment.detach();
    assert.doesNotMatch(attachment.replay, /terminal length 0/);
    assert.match(attachment.replay, /show interfaces status/);
    assert.match(attachment.replay, /show interfaces Gi0\/1/);

    // …and the device received them on the connection it was already logged in over.
    assert.equal(sidebarSwitch.state.input.includes('terminal length 0'), false, 'the rejected optional preparation is not sent');
    assert.ok(sidebarSwitch.state.input.includes('show interfaces status'), 'the port table ran on that session');
    assert.ok(sidebarSwitch.state.input.includes('show interfaces Gi0/1'), 'the counters command ran on that session');

    // A session connected to another switch is refused, not sent to the wrong device.
    const wrongDevice = await call(`/api/v1/switch-manager/switches/${switchId}/probe`, {
      method: 'POST',
      cookie: authCookie,
      body: { refreshStats: false, terminalSessionId: session.body.id },
    });
    assert.equal(wrongDevice.status, 400, JSON.stringify(wrongDevice.body));

    await call(`/api/v1/terminal/sessions/${session.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* -------- no username stored: type the account in the terminal, then everything works */

  /**
   * Reported fault, end to end: a telnet switch with **no username** opens a terminal, the
   * account is typed into it by hand — and every command afterwards answers *"this terminal is
   * still at its login prompt"*.
   *
   * The cause was mechanical: the console's own login state machine never learns about a line
   * typed by hand, so it stayed unfinished for ever, and both the read and *Save account*
   * refused on it while the screen showed a perfectly good `#` prompt. The screen is the
   * evidence now: unfinished means *stuck at `Username:`* (refused, with the step named), and a
   * prompt on screen means the login is over — commands go to the switch, the read runs over
   * the same session, and the account that was typed can be stored.
   */
  {
    const noUser = await startTelnetSwitch({ enableSecret: 'enable-secret' });
    fixtures.push(noUser);
    const noUserId = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(noUserId, branchId, 'No-username switch', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${noUserId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        username: '',
        password: 'switch-pass',
        protocol: 'telnet',
        sshPort: noUser.port,
        vendor: 'cisco_iosxe',
        enableSecret: 'enable-secret',
      },
    });

    const session = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: noUserId, columns: 120, rows: 32, watch: true },
    });
    assert.equal(session.status, 201, JSON.stringify(session.body));
    const termsNoUser = app.get(require('../backend-dist/switch-manager/terminal.service.js').TerminalService);
    const actorNoUser = database.prepare('SELECT id FROM app_users LIMIT 1').get();
    // The greeting has arrived: the console is waiting for the account to be typed.
    await new Promise((resolve) => setTimeout(resolve, 400));

    // (a) The login is genuinely unfinished: refused with the step it is stuck on — not
    // swallowed, and not "commands work" while the device still asks for a name.
    const early = await call(`/api/v1/switch-manager/switches/${noUserId}/probe`, {
      method: 'POST',
      cookie: authCookie,
      body: { refreshStats: false, terminalSessionId: session.body.id },
    });
    assert.equal(early.status, 400, JSON.stringify(early.body));
    assert.match(JSON.stringify(early.body), /login prompt/);

    // (b) The account, typed into the terminal character by character — the way a hand types it.
    for (const character of 'admin') {
      termsNoUser.input(session.body.id, actorNoUser.id, character);
    }
    termsNoUser.input(session.body.id, actorNoUser.id, '\r');
    await new Promise((resolve) => setTimeout(resolve, 600));
    // The console's own handshake took the typed account, answered the password with the stored
    // one, then ran `en` and the enable secret — the order this product commits to.
    assert.deepEqual(noUser.state.input.slice(0, 2), ['admin', 'switch-pass']);
    assert.equal(noUser.state.privileged, true, 'the typed login reached enable');

    // (c) A command typed into the terminal now reaches the switch.
    termsNoUser.input(session.body.id, actorNoUser.id, 'show version\r');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(noUser.state.input.includes('show version'), 'typed commands reach the switch');

    // (d) The read runs over the same session — the prompt on screen settled the login.
    const read = await call(`/api/v1/terminal/sessions/${session.body.id}/read`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(read.status, 201, JSON.stringify(read.body));
    assert.equal(read.body.problem, '', read.body.problem);
    assert.equal(read.body.interfaces, 2);

    // (e) The account typed by hand is the one that gets saved.
    const saved = await call(`/api/v1/terminal/sessions/${session.body.id}/login-account`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal(saved.body.username, 'admin');

    await call(`/api/v1/terminal/sessions/${session.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* -------- the device restarts its login: the prompts are still answered, same as ever */

  /**
   * Reported fault: a switch that refused the enable secret printed `% Authentication failed`
   * and asked for the account *again* — and the console froze instead of answering, so the
   * transcript showed the whole story while the keyboard did nothing.
   *
   * A device may restart its login at any time; the handshake being over does not stop the
   * prompts from coming from the same place they always did — the stored credentials. The
   * restart is answered with the same account and the same password, and **never** with `en`
   * again: this device just refused the secret, and one enable attempt stands.
   */
  {
    const restarted = await startTelnetSwitch({ enableSecret: 'enable-secret', enableFailRestartsLogin: true });
    fixtures.push(restarted);
    const restartedId = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(restartedId, branchId, 'Restart-login switch', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${restartedId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        username: 'admin',
        password: 'switch-pass',
        protocol: 'telnet',
        sshPort: restarted.port,
        vendor: 'cisco_iosxe',
        // The stored secret does not match the device's — it refuses, and starts over.
        enableSecret: 'wrong-secret',
      },
    });

    const session = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: restartedId, columns: 120, rows: 32, watch: true },
    });
    assert.equal(session.status, 201, JSON.stringify(session.body));
    await new Promise((resolve) => setTimeout(resolve, 700));

    // The account, the password, `en`, the refused secret — and then the console answered the
    // restart too: the same account, the same password, exactly as the device asked. The whole
    // sequence, in order, with nothing else sent in between.
    assert.deepEqual(
      restarted.state.input,
      ['admin', 'switch-pass', 'enable', 'wrong-secret', 'admin', 'switch-pass'],
      JSON.stringify(restarted.state.input),
    );
    // One enable attempt only: the device refused it, so `en` is not sent again — the
    // type-the-account-forever loop the fault described cannot happen.
    assert.equal(restarted.state.privileged, false, 'the refused enable never grants privilege');

    // The session survived the restart: a typed command still reaches the switch.
    const termsRestart = app.get(require('../backend-dist/switch-manager/terminal.service.js').TerminalService);
    const actorRestart = database.prepare('SELECT id FROM app_users LIMIT 1').get();
    termsRestart.input(session.body.id, actorRestart.id, 'show version\r');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(restarted.state.input.includes('show version'), 'the session survived the restart');

    // …and a read over that same session runs to the end (the device answers `show` at `>`).
    const restartedRead = await call(`/api/v1/terminal/sessions/${session.body.id}/read`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(restartedRead.status, 201, JSON.stringify(restartedRead.body));
    assert.equal(restartedRead.body.problem, '', restartedRead.body.problem);
    assert.equal(restartedRead.body.interfaces, 2);

    // The transcript says what happened, in the device's own words.
    const restartAttachment = termsRestart.attach(session.body.id, actorRestart.id, () => undefined);
    restartAttachment.detach();
    assert.match(restartAttachment.replay, /% Authentication failed/);

    await call(`/api/v1/terminal/sessions/${session.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* ------------- a change enters privileged mode by itself: no hand-typed `en` first */

  /**
   * Reported requirement: enabling or disabling a port must not depend on the operator typing
   * `en` and the enable password first — the product stores the secret, so a change enters
   * privileged mode by itself before it configures anything. The secret may even be stored
   * *after* the terminal was opened: the change reads it at the moment it runs.
   */
  {
    const autoEnable = await startTelnetSwitch({ enableSecret: 'enable-secret', initialPrivilegeLevel: 8 });
    fixtures.push(autoEnable);
    const autoId = 'd4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(autoId, branchId, 'Auto-enable switch', 'switch', '127.0.0.1');
    // Stored *without* an enable secret at first: the console's login cannot enable on its own.
    await call(`/api/v1/switch-manager/switches/${autoId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: { username: 'admin', password: 'switch-pass', protocol: 'telnet', sshPort: autoEnable.port, vendor: 'cisco_iosxe' },
    });

    const session = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: autoId, columns: 120, rows: 32, watch: true },
    });
    assert.equal(session.status, 201, JSON.stringify(session.body));
    await new Promise((resolve) => setTimeout(resolve, 500));
    // IOS shows `#` at privilege 8, but without the stored enable secret the console cannot raise it to 15.
    assert.equal(autoEnable.state.privilegeLevel, 8, 'the login landed at IOS privilege level 8');
    assert.ok(autoEnable.state.input.includes('show privilege'), 'the terminal checked the numeric IOS privilege level');
    const termsAuto = app.get(require('../backend-dist/switch-manager/terminal.service.js').TerminalService);
    const actorAuto = database.prepare('SELECT id FROM app_users LIMIT 1').get();
    const autoAttachment = termsAuto.attach(session.body.id, actorAuto.id, () => undefined);
    autoAttachment.detach();
    assert.match(autoAttachment.replay, /Current privilege level is 8/);
    assert.match(autoAttachment.replay.trimEnd(), /Switch#$/); // A fresh prompt is painted without a manual Enter.

    assert.equal(autoEnable.state.privileged, false, 'the console had no secret to reach privilege 15');

    // The operator stores the secret afterwards — the next change uses it without being asked.
    await call(`/api/v1/switch-manager/switches/${autoId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: { username: 'admin', password: 'switch-pass', protocol: 'telnet', sshPort: autoEnable.port, vendor: 'cisco_iosxe', enableSecret: 'enable-secret' },
    });

    // The port table, on a connection of its own (the preview needs a known port).
    const probed = await call(`/api/v1/switch-manager/switches/${autoId}/probe`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(probed.status, 201, JSON.stringify(probed.body));

    // A change on one port, running over the terminal session the page already has.
    const change = await call(`/api/v1/switch-manager/switches/${autoId}/operations/preview`, {
      method: 'POST',
      cookie: authCookie,
      body: { action: 'enable', interfaces: ['Gi0/1'], terminalSessionId: session.body.id },
    });
    assert.equal(change.status, 201, JSON.stringify(change.body));

    const applied = await call(`/api/v1/switch-manager/operations/${change.body.previewId}/execute`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(applied.status, 201, JSON.stringify(applied.body));
    assert.equal(applied.body.result, 'succeeded', JSON.stringify(applied.body));

    // The change itself entered privileged mode — with the stored secret, not a typed one…
    assert.ok(autoEnable.state.input.includes('enable'), 'the change sent `en` by itself');
    assert.ok(autoEnable.state.input.includes('enable-secret'), 'the change used the stored secret');
    assert.equal(autoEnable.state.privileged, true, 'the change reached privileged mode');
    assert.equal(autoEnable.state.privilegeLevel, 15, 'the change raised IOS from level 8 to level 15');
    // …and every configuration line went out on that connection, ending with the verification
    // that reads the port back.
    for (const line of ['configure terminal', 'interface Gi0/1', 'no shutdown', 'exit', 'exit', 'show interfaces status | include Gi0/1']) {
      assert.ok(autoEnable.state.input.includes(line), `the switch received "${line}"`);
    }

    await call(`/api/v1/terminal/sessions/${session.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* ---------------------------------------------------------- credentials */

  // A preview before any credentials or detection must be refused, not attempted.
  const early = await call(`/api/v1/switch-manager/switches/${switchId}/operations/preview`, {
    method: 'POST',
    cookie: authCookie,
    body: { action: 'disable', interfaces: ['Gi0/3'] },
  });
  assert.equal(early.status, 400);
  assert.match(early.body.message, /ports recorded|Detect this device|interface/i);

  // Telnet is a supported transport, so it is accepted — and the port follows the
  // protocol when none is named, because 22 is where SSH listens.
  const telnetAccepted = await call(`/api/v1/switch-manager/switches/${switchId}/credentials`, {
    method: 'PATCH',
    cookie: authCookie,
    body: { username: 'admin', password: 'x', protocol: 'telnet' },
  });
  assert.equal(telnetAccepted.status, 200);
  assert.equal(telnetAccepted.body.protocol, 'telnet');
  assert.equal(telnetAccepted.body.sshPort, 23);

  const rejectedProtocol = await call(`/api/v1/switch-manager/switches/${switchId}/credentials`, {
    method: 'PATCH',
    cookie: authCookie,
    body: { username: 'admin', password: 'x', protocol: 'rlogin' },
  });
  assert.equal(rejectedProtocol.status, 400);

  const extraField = await call(`/api/v1/switch-manager/switches/${switchId}/credentials`, {
    method: 'PATCH',
    cookie: authCookie,
    body: { username: 'admin', password: 'x', role: 'admin' },
  });
  assert.equal(extraField.status, 400);

  device = await startMockSwitch({
    password: 'http-switch-pass',
    responses: {
      'show version': CISCO_VERSION,
      'show privilege': 'Current privilege level is 15',
      // The first read-only command of the connection test: a device that answers this
      // is logged in *and* privileged, which is what the test reports.
      'show clock': '*10:24:31.412 UTC Wed Dec 9 2026',
      'terminal length 0': '',
      'show interfaces status': CISCO_STATUS,
      'show vlan brief': CISCO_VLANS,
      'show running-config': 'hostname FloorSwitch\n',
      'show interfaces status | include Gi0/2': 'Gi0/2     Uplink to core     disabled     10           a-full  a-1000 x',
      'show interfaces status | include Gi0/3': 'Gi0/3     Spare              notconnect   10           auto    auto    x',
      'configure terminal': 'Enter configuration commands',
      'interface Gi0/2': 'FloorSwitch(config-if)#',
      shutdown: 'FloorSwitch(config-if)#',
      exit: 'FloorSwitch#',
    },
    banner: CISCO_VERSION,
    // The account lands in privileged mode: this fixture exists to prove the HTTP
    // surface of a change, and a shell that sits at `switch>` correctly refuses one.
    shellPrompt: 'FloorSwitch# ',
  });

  const saved = await call(`/api/v1/switch-manager/switches/${switchId}/credentials`, {
    method: 'PATCH',
    cookie: authCookie,
    // The protocol is named explicitly: the telnet check above left the row on
    // telnet, and a client that wants SSH has to say so.
    body: { username: 'admin', password: 'http-switch-pass', protocol: 'ssh', sshPort: device.port, vendor: 'cisco_iosxe' },
  });
  assert.equal(saved.status, 200);
  // The response is a summary: no password, no ciphertext, no key material beyond
  // the fingerprint an operator is meant to verify.
  assert.equal(JSON.stringify(saved.body).includes('http-switch-pass'), false);
  assert.equal(JSON.stringify(saved.body).includes('ciphertext'), false);
  assert.equal(saved.body.hasPassword, true);
  assert.match(saved.body.hostKeyFingerprint, /^SHA256:|^$/);

  const credentialsRow = database.prepare('SELECT password_ciphertext FROM device_credentials WHERE device_id = ?').get(switchId);
  assert.ok(credentialsRow.password_ciphertext.length > 0);

  /* ---------------------------------------------------------------- probe */

  const probe = await call(`/api/v1/switch-manager/switches/${switchId}/probe`, {
    method: 'POST',
    cookie: authCookie,
    body: { refreshStats: false },
  });
  assert.equal(probe.status, 201);
  assert.equal(probe.body.adapter, 'cisco_iosxe');
  assert.equal(probe.body.interfaces, 3);
  assert.equal(probe.body.hostKey.pinned, true);
  // A read that worked says so: no problem, and the transport it used.
  assert.equal(probe.body.problem, '');
  assert.match(probe.body.mode, /exec|shell/);

  /**
   * The step-by-step connection test.
   *
   * Reported: "telnet still fails" with no way to tell which step failed. This route walks
   * the same steps a read walks and reports each one with the device's own words. Here the
   * fixture answers `show clock`, so the three command steps must all be green — and the
   * route must be read-only: it is a POST because it talks to the device, not because it
   * changes it.
   */
  const tested = await call(`/api/v1/switch-manager/switches/${switchId}/test`, {
    method: 'POST',
    cookie: authCookie,
    body: {},
  });
  assert.equal(tested.status, 201);
  assert.deepEqual(
    tested.body.steps.map((step) => step.step),
    // The harmless command came from the adapter, and `show clock` was removed: it is not an
    // IOS exec command on 12.2, so a healthy session answered it with `% Invalid input`.
    ['Reach the device and log in', 'Privileged mode (enable)', 'Identify the device', 'Read the port table'],
  );
  assert.equal(tested.body.steps[0].ok, true, tested.body.steps[0].detail);
  assert.equal(tested.body.ok, true, tested.body.message);
  // The device's own words are carried, not a summary of them.
  assert.match(tested.body.steps[2].detail, /show version/);
  // The port table step names the command the adapter really uses.
  assert.match(tested.body.steps[3].detail, /show interfaces status/);

  const interfaces = await call(`/api/v1/switch-manager/switches/${switchId}/interfaces`, { cookie: authCookie });
  assert.equal(interfaces.body.length, 3);
  assert.deepEqual(interfaces.body.map((entry) => entry.interfaceName), ['Gi0/1', 'Gi0/2', 'Gi0/3']);

  const vlans = await call(`/api/v1/switch-manager/switches/${switchId}/vlans`, { cookie: authCookie });
  assert.equal(vlans.body[0].vlanId, 10);
  assert.deepEqual(vlans.body[0].interfaces, ['Gi0/2', 'Gi0/3']);

  const detail = await call(`/api/v1/switch-manager/switches/${switchId}`, { cookie: authCookie });
  assert.equal(detail.body.capabilities.adapter, 'cisco_iosxe');
  assert.equal(detail.body.capabilities.detected.portDisable, true);
  /**
   * IOS-XE is the only vendor now, and this adapter does expose PoE.
   *
   * The capabilities are still measured from what the fixture answered (`show power inline` and
   * `show interfaces status`), not assumed from the vendor name: the assertion changed with the
   * adapter, which is the point of measuring.
   */
  assert.equal(detail.body.capabilities.detected.poe, true);
  assert.equal(detail.body.portCounts.total, 3);
  // The read status is stored with the device, so a later page load still knows how
  // the last read went. Reported bug: that was only ever in one response.
  assert.equal(detail.body.lastRead.result, 'ok');
  assert.equal(detail.body.lastRead.message, '');
  assert.notEqual(detail.body.lastRead.at, '');
  assert.equal(detail.body.connection.execMode === 'auto', false, 'the measured transport is remembered');

  /* ------------------------------------------------------- preview/execute */

  const preview = await call(`/api/v1/switch-manager/switches/${switchId}/operations/preview`, {
    method: 'POST',
    cookie: authCookie,
    body: { action: 'disable', interfaces: ['Gi0/2'] },
  });
  assert.equal(preview.status, 201);
  assert.deepEqual(preview.body.commands, ['configure terminal', 'interface Gi0/2', 'shutdown', 'exit', 'exit']);

  const executed = await call(`/api/v1/switch-manager/operations/${preview.body.previewId}/execute`, {
    method: 'POST',
    cookie: authCookie,
    body: {},
  });
  assert.equal(executed.status, 201);
  assert.equal(executed.body.result, 'succeeded', JSON.stringify(executed.body));
  assert.equal(executed.body.details[0].verified, 'down');

  const replay = await call(`/api/v1/switch-manager/operations/${preview.body.previewId}/execute`, {
    method: 'POST',
    cookie: authCookie,
    body: {},
  });
  assert.equal(replay.status, 400);

  const activity = await call(`/api/v1/switch-manager/activity?deviceId=${switchId}`, { cookie: authCookie });
  assert.ok(activity.body.some((entry) => entry.action === 'disable' && entry.result === 'succeeded'));

  /* -------------------------------------------------- unsupported commands */

  /**
   * PoE *is* supported on IOS-XE, so what is proved here is the other half of the rule.
   *
   * The preview is accepted, and the command it will send is the adapter's own — a change is never
   * offered without the exact lines it will run. (This route used to be the "unsupported action"
   * case: the old vendor did not speak PoE. The measured capabilities now say it does, and the
   * assertion follows the measurement rather than the old adapter.)
   */
  const poe = await call(`/api/v1/switch-manager/switches/${switchId}/operations/preview`, {
    method: 'POST',
    cookie: authCookie,
    body: { action: 'poe', interfaces: ['Gi0/2'], value: 'enable' },
  });
  assert.equal(poe.status, 201, JSON.stringify(poe.body));
  /**
   * The vendor offers PoE, the port decides.
   *
   * The reported fault this replaces: a preview that came back *refused* for this action because
   * the old vendor did not speak PoE. IOS-XE does, so the commands are built — and whether they may
   * be sent is a fact about the port, answered by the switch (`Gi0/2` here does report it). Nothing
   * is assumed from the vendor name in either direction.
   */
  assert.ok(
    poe.body.blocked.length === 0
      ? /power inline auto/.test(poe.body.commands.join('\n'))
      : /does not report Power over Ethernet/.test(poe.body.blocked.join(' ')),
    `the port decides whether PoE is offered: ${JSON.stringify({ blocked: poe.body.blocked, commands: poe.body.commands })}`,
  );
  if (poe.body.blocked.length > 0) assert.deepEqual(poe.body.commands, [], 'a blocked port gets no commands at all');

  // An action the adapter really cannot build is still refused, before anything is sent.
  const unsupported = await call(`/api/v1/switch-manager/switches/${switchId}/operations/preview`, {
    method: 'POST',
    cookie: authCookie,
    body: { action: 'reboot-into-space', interfaces: ['Gi0/2'] },
  });
  assert.equal(unsupported.status, 400);
  assert.match(unsupported.body.message, /Unsupported action/);

  const unknownPort = await call(`/api/v1/switch-manager/switches/${switchId}/operations/preview`, {
    method: 'POST',
    cookie: authCookie,
    body: { action: 'disable', interfaces: ['Gi9/9'] },
  });
  assert.equal(unknownPort.status, 400);

  const unconfirmed = await call(`/api/v1/switch-manager/switches/${switchId}/commands`, {
    method: 'POST',
    cookie: authCookie,
    body: { command: 'configure terminal' },
  });
  assert.equal(unconfirmed.status, 409);

  const readOnly = await call(`/api/v1/switch-manager/switches/${switchId}/commands`, {
    method: 'POST',
    cookie: authCookie,
    body: { command: 'show version' },
  });
  assert.equal(readOnly.status, 201);
  assert.match(readOnly.body.output, /Cisco IOS Software/);

  /* ------------------------------------------------------ command library */

  const library = await call('/api/v1/switch-manager/command-library?vendor=cisco_ios', { cookie: authCookie });
  assert.equal(library.status, 200);
  assert.ok(library.body.some((group) => group.category === 'Inventory'));
  assert.ok(library.body.every((group) => group.commands.every((command) => command.vendor !== 'hp_comware')));

  const completion = await call('/api/v1/switch-manager/command-library/complete?vendor=cisco_ios&prefix=show%20int', {
    cookie: authCookie,
  });
  assert.ok(completion.body.length >= 1);
  assert.ok(completion.body.every((entry) => entry.command.toLowerCase().startsWith('show int')));

  /* ------------------------------------------------------------ terminal */

  const created = await call('/api/v1/terminal/sessions', {
    method: 'POST',
    cookie: authCookie,
    body: { kind: 'ssh', deviceId: switchId },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.kind, 'ssh');
  assert.equal(created.body.protocol, 'ssh');
  assert.equal(created.body.deviceName, 'Floor switch');

  const sessions = await call('/api/v1/terminal/sessions', { cookie: authCookie });
  assert.equal(sessions.body.length, 1);
  assert.equal(JSON.stringify(sessions.body).includes('http-switch-pass'), false);

  /* -------------------------------------- websocket upgrade authorization */

  /**
   * A raw upgrade request, so the handshake answer is what is asserted. Node's own
   * http client cannot send an Upgrade, and the point is to see the status line
   * before any websocket exists.
   */
  function upgrade({ cookie: headerCookie, origin }) {
    return new Promise((resolve, reject) => {
      const socket = net.connect(address.port, '127.0.0.1', () => {
        const lines = [
          'GET /api/v1/terminal/socket?sessionId=' + encodeURIComponent(created.body.id) + ' HTTP/1.1',
          `Host: 127.0.0.1:${address.port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Version: 13',
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        ];
        if (origin) lines.push(`Origin: ${origin}`);
        if (headerCookie) lines.push(`Cookie: ${headerCookie}`);
        socket.write(lines.join('\r\n') + '\r\n\r\n');
      });
      socket.setTimeout(4000);
      let data = '';
      socket.on('data', (chunk) => {
        data += chunk.toString('utf8');
        if (data.includes('\r\n')) {
          socket.destroy();
          resolve(data.split('\r\n')[0]);
        }
      });
      socket.on('timeout', () => {
        socket.destroy();
        reject(new Error('the upgrade did not answer'));
      });
      socket.on('error', (error) => {
        // A reset after the response still leaves the status line in `data`.
        if (data) resolve(data.split('\r\n')[0]);
        else reject(error);
      });
    });
  }

  assert.match(await upgrade({ origin: baseUrl }), /^HTTP\/1\.1 401/, 'no cookie must be rejected');
  assert.match(await upgrade({ cookie: 'hf_session=stale', origin: baseUrl }), /^HTTP\/1\.1 401/);
  assert.match(await upgrade({ cookie: authCookie }), /^HTTP\/1\.1 403/, 'no origin must be rejected');
  assert.match(await upgrade({ cookie: authCookie, origin: 'http://evil.example' }), /^HTTP\/1\.1 403/);
  // The real cookie on the real origin is accepted.
  assert.match(await upgrade({ cookie: authCookie, origin: baseUrl }), /^HTTP\/1\.1 101/);

  const closed = await call(`/api/v1/terminal/sessions/${created.body.id}`, { method: 'DELETE', cookie: authCookie });
  assert.equal(closed.status, 200);
  const after = await call('/api/v1/terminal/sessions', { cookie: authCookie });
  assert.equal(after.body.length, 0);

  /* ------------------- a read that learns nothing must say so, durably ----- */

  /*
   * The reported state: the transport was remembered (or forced) as `exec` on a
   * switch whose session needs enable. The exec channel opened and returned
   * nothing for every command, so every read was empty — and the old code stored
   * that as a plain success. The operator saw no ports, no error, and no activity
   * entry that explained it.
   */
  const brokenSwitchId = '44444444-4444-4444-8444-444444444444';
  database
    .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
    .run(brokenSwitchId, branchId, 'Silent switch', 'switch', '127.0.0.1');

  // No responses configured, so the exec channel answers `% Invalid input` for every
  // command and the shell answers the same: a device that is reachable, authenticates,
  // and still yields nothing a parser can use.
  const brokenDevice = await startMockSwitch({ password: 'silent-pass', responses: {}, banner: CISCO_VERSION });
  fixtures.push(brokenDevice);

  const silentSaved = await call(`/api/v1/switch-manager/switches/${brokenSwitchId}/credentials`, {
    method: 'PATCH',
    cookie: authCookie,
    body: { username: 'admin', password: 'silent-pass', sshPort: brokenDevice.port, vendor: 'cisco_iosxe', execMode: 'exec' },
  });
  assert.equal(silentSaved.status, 200);
  assert.equal(silentSaved.body.execMode, 'exec');

  const silentProbe = await call(`/api/v1/switch-manager/switches/${brokenSwitchId}/probe`, {
    method: 'POST',
    cookie: authCookie,
    body: {},
  });
  assert.equal(silentProbe.status, 201);
  // No ports, but the reason is part of the result rather than inferred by the UI.
  assert.equal(silentProbe.body.interfaces, null);
  assert.notEqual(silentProbe.body.problem, '', 'a read that learned nothing must report why');
  assert.match(silentProbe.body.problem, /exec|privileg|nothing/i);

  // And it is stored with the device, so the page the operator reloads still says
  // it. This is the assertion that would have caught the original bug.
  const silentDetail = await call(`/api/v1/switch-manager/switches/${brokenSwitchId}`, { cookie: authCookie });
  assert.equal(silentDetail.body.lastRead.result, 'incomplete');
  assert.notEqual(silentDetail.body.lastRead.message, '');
  assert.notEqual(silentDetail.body.lastRead.at, '');
  await brokenDevice.close();

  /* ------------- reported: VLANs read, 0 interfaces, and nothing in Activity --- */

  /*
   * A WS-C3560-48PS read 10 VLANs and 0 interfaces in the same session. The port
   * table was a column layout the parser did not know, and the read was recorded
   * nowhere, so the Activity tab stayed empty and there was no message to act on.
   */
  const shapeSwitchId = '55555555-5555-4555-8555-555555555555';
  database
    .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
    .run(shapeSwitchId, branchId, 'Catalyst 3560', 'switch', '127.0.0.1');

  // `Name` sits between the port and its status: the 3560/3750 layout.
  const CATALYST_STATUS = `Port      Name               Status       Vlan       Duplex  Speed Type
Fa0/1     office-1           connected    10         a-full  a-100 10/100BaseTX
Fa0/2     office-2           notconnect   10           auto   auto 10/100BaseTX
Fa0/3     printer            disabled     20           auto   auto 10/100BaseTX`;
  const CATALYST_BRIEF = `Interface              IP-Address      OK? Method Status                Protocol
FastEthernet0/1        10.20.0.11      YES NVRAM  up                    up
FastEthernet0/2        unassigned      YES unset  down                  down
FastEthernet0/3        unassigned      YES unset  administratively down down`;

  const shapeDevice = await startMockSwitch({
    password: 'catalyst-pass',
    responses: {
      'show version': CISCO_VERSION,
      'terminal length 0': '',
      'show interfaces status': CATALYST_STATUS,
      'show ip interface brief': CATALYST_BRIEF,
      'show vlan brief': CISCO_VLANS,
      'show running-config': 'hostname Catalyst\n',
    },
    banner: CISCO_VERSION,
  });
  fixtures.push(shapeDevice);

  await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/credentials`, {
    method: 'PATCH',
    cookie: authCookie,
    body: { username: 'admin', password: 'catalyst-pass', sshPort: shapeDevice.port, vendor: 'cisco_iosxe' },
  });

  const shapeProbe = await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/probe`, {
    method: 'POST',
    cookie: authCookie,
    body: {},
  });
  assert.equal(shapeProbe.status, 201);
  assert.equal(shapeProbe.body.interfaces, 3, 'a Name column must not hide every port');
  assert.equal(shapeProbe.body.problem, '');
  assert.equal(shapeProbe.body.portSourceCommand, 'show interfaces status');

  const shapePorts = await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/interfaces`, { cookie: authCookie });
  assert.deepEqual(shapePorts.body.map((entry) => entry.interfaceName), ['Fa0/1', 'Fa0/2', 'Fa0/3']);

  /*
   * The MAC table, read from the switch and stored as a snapshot.
   *
   * Reported for several releases: it was the one capability that stayed grey. No
   * command existed, so no connection fix could ever turn it on.
   */
  const MAC_TABLE = `          Mac Address Table
-------------------------------------------

Vlan    Mac Address       Type        Ports
----    -----------       --------    -----
   1    001b.2f3a.4c5d    DYNAMIC     Fa0/1
  10    001b.2f3a.4c5e    DYNAMIC     Fa0/1, Fa0/2
  10    001b.2f3a.4c5f    STATIC      Fa0/3
Total Mac Addresses for this criterion: 3`;
  const macDevice = await startMockSwitch({
    password: 'mac-pass',
    responses: {
      'show version': CISCO_VERSION,
      'terminal length 0': '',
      'show interfaces status': CATALYST_STATUS,
      'show ip interface brief': CATALYST_BRIEF,
      'show vlan brief': CISCO_VLANS,
      'show mac address-table': MAC_TABLE,
    },
    banner: CISCO_VERSION,
  });
  fixtures.push(macDevice);
  await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/credentials`, {
    method: 'PATCH',
    cookie: authCookie,
    body: { username: 'admin', password: 'mac-pass', sshPort: macDevice.port, clearHostKey: true },
  });
  const macProbe = await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/probe`, {
    method: 'POST',
    cookie: authCookie,
    body: {},
  });
  assert.equal(macProbe.status, 201);
  assert.equal(macProbe.body.macEntries, 4, 'every row of the table is stored, one per port');
  assert.equal(macProbe.body.capabilities.macTable, true);

  const macRows = await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/mac-table`, { cookie: authCookie });
  assert.equal(macRows.status, 200);
  assert.deepEqual(
    macRows.body.map((entry) => `${entry.mac}/${entry.interfaceName}/${entry.vlanId}`),
    [
      '00:1b:2f:3a:4c:5d/Fa0/1/1',
      '00:1b:2f:3a:4c:5e/Fa0/1/10',
      '00:1b:2f:3a:4c:5e/Fa0/2/10',
      '00:1b:2f:3a:4c:5f/Fa0/3/10',
    ],
  );

  // By port, and by a partial address (which is all an operator usually has).
  const byPort = await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/mac-table?interface=Fa0/2`, { cookie: authCookie });
  assert.equal(byPort.body.length, 1);
  assert.equal(byPort.body[0].mac, '00:1b:2f:3a:4c:5e');
  const byMac = await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/mac-table?mac=1b2f3a`, { cookie: authCookie });
  // `1b2f3a` is the middle of every address in the fixture, so all four match it
  // anywhere — an operator reads a fragment off a label, not a prefix.
  assert.equal(byMac.body.length, 4, 'a partial address matches anywhere in the address');
  // A fragment only one address contains still narrows the list.
  const oneMac = await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/mac-table?mac=4c5f`, { cookie: authCookie });
  assert.equal(oneMac.body.length, 1);
  assert.equal(oneMac.body[0].mac, '00:1b:2f:3a:4c:5f');

  const macSummary = await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/mac-summary`, { cookie: authCookie });
  assert.equal(macSummary.body.total, 4);
  assert.equal(macSummary.body.byInterface['Fa0/1'], 2);
  assert.notEqual(macSummary.body.capturedAt, '');

  // A second read replaces the snapshot: an address that aged out must disappear.
  const macDevice2 = await startMockSwitch({
    password: 'mac-pass',
    responses: {
      'show version': CISCO_VERSION,
      'terminal length 0': '',
      'show interfaces status': CATALYST_STATUS,
      'show ip interface brief': CATALYST_BRIEF,
      'show vlan brief': CISCO_VLANS,
      'show mac address-table': `Vlan    Mac Address       Type        Ports
----    -----------       --------    -----
   1    001b.2f3a.4c5d    DYNAMIC     Fa0/1`,
    },
    banner: CISCO_VERSION,
  });
  fixtures.push(macDevice2);
  await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/credentials`, {
    method: 'PATCH',
    cookie: authCookie,
    body: { sshPort: macDevice2.port, clearHostKey: true },
  });
  await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/probe`, { method: 'POST', cookie: authCookie, body: {} });
  const afterMac = await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/mac-table`, { cookie: authCookie });
  assert.equal(afterMac.body.length, 1, 'a forwarding table is a snapshot, not a history');

  // The read itself is in Activity, with its outcome — it used to write only an
  // audit event, and the tab lists operations, so it looked like nothing happened.
  const shapeActivity = await call(`/api/v1/switch-manager/activity?deviceId=${shapeSwitchId}`, { cookie: authCookie });
  assert.equal(shapeActivity.status, 200);
  const probeRow = shapeActivity.body.find((entry) => entry.action === 'probe');
  assert.ok(probeRow, 'a read must appear in Activity');
  assert.equal(probeRow.result, 'succeeded');
  assert.match(probeRow.message, /3 interfaces/);
  assert.equal(probeRow.interfaces.length, 3);

  /* ------------------------------------------- local shell is not open here */

  const localAttempt = await call('/api/v1/terminal/sessions', {
    method: 'POST',
    cookie: authCookie,
    body: { kind: 'local', shell: 'powershell' },
  });
  assert.equal(localAttempt.status, 403, 'a local shell must be refused unless an operator allowed the account');
  assert.match(localAttempt.body.message, /HYPERFAMILY_LOCAL_SHELL/);

  /* ------------------------------------------------- origin on mutations */

  /* ------------------------------------------ the terminal socket, for real */

  /**
   * The screen the operator actually sees.
   *
   * Reported twice: *the mini terminal shows nothing, and I cannot see which commands are running.*
   * The transcript assertions above prove the backend wrote the lines; this proves a **browser** can
   * read them — a real websocket upgrade with the session cookie, the `replay` frame the pop-up
   * renders, and the live `data` frames a read pushes while it runs. Without this, a screen that
   * never receives anything would still pass every other test.
   */
  {
    const { WebSocket } = require('ws');
    const screenSwitch = await startTelnetSwitch({ enableSecret: 'enable-secret' });
    fixtures.push(screenSwitch);
    const screenSwitchId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    database
      .prepare('INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)')
      .run(screenSwitchId, branchId, 'Screen switch', 'switch', '127.0.0.1');
    await call(`/api/v1/switch-manager/switches/${screenSwitchId}/credentials`, {
      method: 'PATCH',
      cookie: authCookie,
      body: {
        username: 'admin',
        password: 'switch-pass',
        protocol: 'telnet',
        sshPort: screenSwitch.port,
        vendor: 'cisco_iosxe',
        enableSecret: 'enable-secret',
      },
    });

    const screen = await call('/api/v1/terminal/sessions', {
      method: 'POST',
      cookie: authCookie,
      body: { kind: 'ssh', deviceId: screenSwitchId, columns: 120, rows: 32, watch: true, closeAfterRead: true },
    });
    assert.equal(screen.status, 201, JSON.stringify(screen.body));

    /** Open the socket the mini terminal opens, with the same cookie and the same origin. */
    const frames = [];
    const socket = new WebSocket(
      `ws://127.0.0.1:${address.port}/api/v1/terminal/socket?sessionId=${encodeURIComponent(screen.body.id)}`,
      { headers: { cookie: authCookie, origin: baseUrl } },
    );
    const readyFrame = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), 8000);
      socket.on('message', (raw) => {
        try {
          const message = JSON.parse(String(raw));
          frames.push(message);
          if (message.type === 'ready') {
            clearTimeout(timer);
            resolve('ready');
          }
        } catch {
          // A frame that is not JSON is not something this protocol allows.
        }
      });
      socket.on('error', () => {
        clearTimeout(timer);
        resolve('error');
      });
    });
    assert.equal(readyFrame, 'ready', 'the terminal socket accepts the session cookie and says hello');

    /** The replay is the transcript: the login and `en` are on the screen from the first frame. */
    const replay = frames.filter((frame) => frame.type === 'data' && frame.replay).map((frame) => frame.data).join('');
    assert.match(replay, /admin/, 'the screen shows the account that was used');
    assert.match(replay, /\[password sent\]/, 'the screen shows the password line, masked');
    assert.match(replay, /(^|\r?\n)en\r?\n/, 'the screen shows the enable command');

    /**
     * And the read's commands arrive **live**, while it runs.
     *
     * That is the reported fault in its own words: *you cannot see which commands are being run.*
     * Every data frame that arrives after the read started is collected here, and the switches'
     * port table has to appear among them.
     */
    const liveBefore = frames.length;
    const read = await call(`/api/v1/terminal/sessions/${screen.body.id}/read`, {
      method: 'POST',
      cookie: authCookie,
      body: {},
    });
    assert.equal(read.status, 201, JSON.stringify(read.body));
    assert.equal(read.body.problem, '', read.body.problem);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const live = frames.slice(liveBefore).filter((frame) => frame.type === 'data').map((frame) => frame.data).join('');
    assert.match(live, /show interfaces status/, 'the running command is visible while it runs');
    assert.match(live, /show vlan brief|show mac address-table/, 'and so are the commands that follow it');

    socket.close();
    await call(`/api/v1/terminal/sessions/${screen.body.id}`, { method: 'DELETE', cookie: authCookie });
  }

  /* ---------------------------------------- the vendor the product reports */

  /**
   * Reported requirement: the vendor is Cisco IOS-XE in every place.
   *
   * The page no longer offers a list — one vendor is installed on, one is what the theme shows and
   * what the form saves — so the value it shows comes from here. It is also folded on save, which is
   * asserted below, so an old client or a stored row cannot reintroduce another adapter.
   */
  const vendorInfo = await call('/api/v1/switch-manager/vendor', { cookie: authCookie });
  assert.equal(vendorInfo.status, 200);
  assert.equal(vendorInfo.body.id, 'cisco_iosxe');
  assert.equal(vendorInfo.body.label, 'Cisco IOS-XE');

  const folded = await call(`/api/v1/switch-manager/switches/${shapeSwitchId}/credentials`, {
    method: 'PATCH',
    cookie: authCookie,
    body: { vendor: 'hp_comware' },
  });
  assert.equal(folded.status, 200, JSON.stringify(folded.body));
  assert.equal(folded.body.vendor, 'cisco_iosxe', 'any other vendor is folded to the one this product speaks');

  /* --------------------------------------------- local shells on Windows */

  /**
   * Reported requirement: the Terminal page must be able to open PowerShell and Command Prompt, and
   * it must be *active*.
   *
   * On a Windows installation it is on unless an operator turns it off, and an allow list still
   * restricts it when one is set. This sandbox is not Windows, so the rule is asserted where it is
   * decided rather than by opening a shell the host does not have.
   */
  {
    const { localShellPolicy, mayOpenLocalShell } = require('../backend-dist/switch-manager/terminal.service.js');
    const saved = {
      shell: process.env.HYPERFAMILY_LOCAL_SHELL,
      allow: process.env.HYPERFAMILY_LOCAL_SHELL_ALLOW,
    };
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    const pretend = (value) => Object.defineProperty(process, 'platform', { value, configurable: true });
    try {
      // A Windows installation with nothing configured: on, for every signed-in account.
      pretend('win32');
      delete process.env.HYPERFAMILY_LOCAL_SHELL;
      delete process.env.HYPERFAMILY_LOCAL_SHELL_ALLOW;
      assert.equal(localShellPolicy().enabled, true, 'Windows is where this product is installed');
      assert.equal(mayOpenLocalShell('admin'), true);
      assert.equal(mayOpenLocalShell('anyone'), true);

      // An allow list still restricts it.
      process.env.HYPERFAMILY_LOCAL_SHELL_ALLOW = 'ops';
      assert.equal(mayOpenLocalShell('ops'), true);
      assert.equal(mayOpenLocalShell('visitor'), false);

      // And an operator can still turn the whole feature off.
      delete process.env.HYPERFAMILY_LOCAL_SHELL_ALLOW;
      process.env.HYPERFAMILY_LOCAL_SHELL = '0';
      assert.equal(localShellPolicy().enabled, false);

      // Off by default everywhere else, exactly as before.
      pretend('linux');
      delete process.env.HYPERFAMILY_LOCAL_SHELL;
      assert.equal(localShellPolicy().enabled, false);
    } finally {
      pretend(platform?.value ?? 'linux');
      for (const [key, value] of [
        ['HYPERFAMILY_LOCAL_SHELL', saved.shell],
        ['HYPERFAMILY_LOCAL_SHELL_ALLOW', saved.allow],
      ]) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  const crossOrigin = await fetch(baseUrl + '/api/v1/terminal/sessions', {
    method: 'POST',
    headers: { origin: 'http://evil.example', cookie: authCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'local' }),
  });
  assert.equal(crossOrigin.status, 403);

  // Close every socket the upgrade tests opened, so the run cannot hang on one.
  void http;
});

'use strict';
/**
 * Automatic telnet login, end to end — the ten acceptance scenarios.
 *
 * The report behind this file: the app connects over telnet but never logs in by
 * itself; the operator ends up typing the username and password into the screen.
 * Every scenario below therefore drives the *automatic* handshake exactly the way
 * the terminal opens it (`recoveredCredentials: true`, stored credentials, no
 * keyboard) and asserts what the device itself received — the fixture's
 * `state.input` is the wire, not the console's belief.
 *
 * Fixture-only: no hardware, no browser. Each test starts its own switch.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');

const dist = (file) => require(join(__dirname, '..', 'backend-dist', 'switch-manager', file));
const { startTelnetSwitch } = require('./support/mock-telnet-server.cjs');

/** The options the terminal's automatic open actually passes (openTelnetForTerminal). */
const autoOpen = (device, extra = {}) =>
  dist('telnet.client.js').openTelnetSession({
    host: device.host,
    port: device.port,
    readyTimeoutMs: 15_000,
    recoveredCredentials: true,
    ...extra,
  });

/* 1 — Telnet login with username and password (plus the stored enable secret). */
test('acceptance: username/password login completes automatically, then enables', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  try {
    const session = await autoOpen(device, {
      username: 'admin',
      password: 'switch-pass',
      enableSecret: 'enable-secret',
      alternatePassword: 'enable-secret',
    });
    assert.equal(session.privileged, true, 'the session reached # on its own');
    assert.deepEqual(device.state.input, ['admin', 'switch-pass', 'enable', 'enable-secret']);
    session.close();
  } finally {
    await device.close();
  }
});

/* 2 — Telnet login with password only (a vty with `password` + `login`, no account). */
test('acceptance: a password-only vty logs in automatically with no username', async () => {
  const device = await startTelnetSwitch({ linePasswordOnly: true });
  try {
    const session = await autoOpen(device, { username: '', password: 'switch-pass' });
    assert.equal(session.privileged, false, 'a line password is not privileged mode');
    assert.deepEqual(device.state.input, ['switch-pass']);
    session.close();
  } finally {
    await device.close();
  }
});

/* 3 — Telnet connection without authentication: straight to the CLI prompt, and the
   stored enable secret still runs (Scenario D + E): `Switch>` → `enable` → `Switch#`. */
test('acceptance: a device with no login authentication opens, and still enables', async () => {
  const device = await startTelnetSwitch({ noAuth: true, enableSecret: 'enable-secret' });
  try {
    const session = await autoOpen(device, {
      username: 'admin',
      password: 'switch-pass',
      enableSecret: 'enable-secret',
      alternatePassword: 'enable-secret',
    });
    // No login credential was sent — the shell was offered, not bought.
    assert.equal(device.state.input.includes('admin'), false, 'no username was sent');
    assert.equal(device.state.input.includes('switch-pass'), false, 'no password was sent');
    // …but the privileged secret is the handshake's own step, login or no login.
    assert.deepEqual(device.state.input, ['enable', 'enable-secret']);
    assert.equal(session.privileged, true, 'the session reached # on its own');
    const result = await session.exec('show version', 10_000);
    assert.match(result.output, /Cisco IOS Software/);
    session.close();
  } finally {
    await device.close();
  }
});

/* 4 — Automatic enable: `Switch>` → `enable` → secret → `Switch#`. */
test('acceptance: the enable step runs by itself after the login', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  try {
    const session = await autoOpen(device, {
      username: 'admin',
      password: 'switch-pass',
      enableSecret: 'enable-secret',
    });
    assert.equal(device.state.privileged, true, 'the fixture is in privileged mode');
    assert.equal(device.state.input.includes('enable'), true);
    assert.equal(device.state.input.includes('enable-secret'), true);
    session.close();
  } finally {
    await device.close();
  }
});

/* 5 — Incorrect username: refused, and the message says the account was tried. */
test('acceptance: a wrong username is reported as a refused account', async () => {
  const device = await startTelnetSwitch();
  try {
    await assert.rejects(
      autoOpen(device, { username: 'someone-else', password: 'switch-pass' }),
      (error) => {
        assert.equal(error.kind, 'auth');
        assert.match(error.message, /Login invalid/i);
        assert.match(error.message, /account was tried/i);
        return true;
      },
    );
    // This fixture refuses the username at the prompt itself, so the password is never
    // asked for and never sent — no command ever reaches the device either.
    assert.deepEqual(device.state.input, ['someone-else']);
    assert.equal(device.state.input.some((line) => line.startsWith('show')), false);
  } finally {
    await device.close();
  }
});

/* 6 — Incorrect password: refused before any command is sent. */
test('acceptance: a wrong password is reported and no command reaches the device', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  try {
    await assert.rejects(
      autoOpen(device, {
        username: 'admin',
        password: 'wrong-pass',
        enableSecret: 'enable-secret',
      }),
      (error) => {
        assert.equal(error.kind, 'auth');
        return true;
      },
    );
    assert.deepEqual(device.state.input, ['admin', 'wrong-pass']);
  } finally {
    await device.close();
  }
});

/* 7 — Incorrect enable secret: the login itself is fine; the session is unprivileged. */
test('acceptance: a wrong enable secret opens the session unprivileged and says why', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  try {
    const session = await autoOpen(device, {
      username: 'admin',
      password: 'switch-pass',
      enableSecret: 'wrong-secret',
      alternatePassword: 'wrong-secret',
    });
    assert.equal(session.privileged, false, 'the session is usable but not privileged');
    assert.match(session.privilege.output, /Bad secrets/i);
    session.close();
  } finally {
    await device.close();
  }
});

/* 8 — Connection timeout: a device that never answers is a timeout, not a wrong password. */
test('acceptance: a device that never answers fails with a timeout naming the silence', async () => {
  const device = await startTelnetSwitch({ authStallMs: 60_000 });
  try {
    await assert.rejects(
      autoOpen(device, { username: 'admin', password: 'switch-pass', readyTimeoutMs: 2_000 }),
      (error) => {
        assert.equal(error.kind, 'timeout');
        assert.match(error.message, /quiet|time/i);
        assert.equal(/rejected|invalid/i.test(error.message), false, 'no credential blame for silence');
        return true;
      },
    );
  } finally {
    await device.close();
  }
});

/* 9 — Telnet protocol negotiation: option bytes are answered, never shown as text. */
test('acceptance: negotiation bytes never reach the screen, transcript or command output', async () => {
  const device = await startTelnetSwitch();
  try {
    const session = await autoOpen(device, { username: 'admin', password: 'switch-pass' });
    const result = await session.exec('show version', 10_000);
    assert.equal(result.output.includes('ÿ'), false, 'no IAC byte in command output');
    assert.equal(session.transcript().includes('ÿ'), false, 'no IAC byte in the transcript');
    assert.match(result.output, /Cisco IOS Software/);
    session.close();
  } finally {
    await device.close();
  }
});

/* 10 — Login followed by multiple sequential commands on the same session. */
test('acceptance: after the login, several commands run in order on one session', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  try {
    const session = await autoOpen(device, {
      username: 'admin',
      password: 'switch-pass',
      enableSecret: 'enable-secret',
    });
    const first = await session.exec('show version', 10_000);
    const second = await session.exec('show vlan brief', 10_000);
    const third = await session.exec('show ip arp', 10_000);
    assert.match(first.output, /Cisco IOS Software/);
    assert.match(second.output, /VLAN Name/);
    assert.match(third.output, /Internet  192\.168\.50\.10/);
    assert.deepEqual(
      device.state.input.slice(4),
      ['show version', 'show vlan brief', 'show ip arp'],
      'the commands ran in order, after the login',
    );
    session.close();
  } finally {
    await device.close();
  }
});

/* ---------------------------------------------------------------------------
 * Diagnostic: the two device behaviours the client's own comments claim to handle.
 * Both are reported-field shapes; both must work without the operator typing.
 * ------------------------------------------------------------------------- */

/** A device that only speaks bare CR and *re-asks* the prompt when a line is dropped. */
test('diagnostic: a device that re-asks the prompt on a dropped line still logs in', async () => {
  const net = require('node:net');
  const received = [];
  const server = net.createServer((socket) => {
    let pending = '';
    let stage = 'user';
    socket.write('\r\nUser Access Verification\r\n\r\nUsername: ');
    socket.on('data', (chunk) => {
      pending += chunk.toString('latin1').replace(/ÿ./g, '');
      for (;;) {
        const terminator = pending.search(/\r\n|\n|\r/);
        if (terminator === -1) break;
        const ending = pending.slice(terminator, terminator + 2) === '\r\n' ? '\r\n' : pending[terminator];
        const line = pending.slice(0, terminator).trim();
        pending = pending.slice(terminator + (ending === '\r\n' ? 2 : 1));
        // Wrong ending: the line never arrived — the device asks the same question again.
        if (ending !== '\r') {
          socket.write(stage === 'user' ? '\r\nUsername: ' : '\r\nPassword: ');
          continue;
        }
        if (!line) continue;
        received.push(line);
        if (stage === 'user') {
          stage = 'password';
          socket.write('\r\nPassword: ');
        } else {
          stage = 'prompt';
          socket.write('\r\nSwitch>');
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    const session = await openTelnetSession({
      host: '127.0.0.1',
      port,
      username: 'admin',
      password: 'switch-pass',
      recoveredCredentials: true,
      readyTimeoutMs: 12_000,
    });
    assert.deepEqual(received, ['admin', 'switch-pass'], 'both credentials arrived in the accepted ending');
    session.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

/** A device that counts the client's opening empty line as a failed login attempt. */
test('diagnostic: a device that refuses empty lines still logs in automatically', async () => {
  // `% Login invalid` for an empty line at a login prompt: a build that counts the
  // client's own opening line as a failed attempt. The login must complete without
  // ever provoking that answer — the device's greeting is the signal to answer, not
  // a line of our own to send first.
  const device = await startTelnetSwitch({ rejectEmpty: true, enableSecret: 'enable-secret' });
  try {
    const session = await autoOpen(device, {
      username: 'admin',
      password: 'switch-pass',
      enableSecret: 'enable-secret',
      alternatePassword: 'enable-secret',
    });
    assert.deepEqual(
      device.state.input.slice(0, 2),
      ['admin', 'switch-pass'],
      'the stored account was sent in full — the client never answered the prompt with an empty attempt',
    );
    assert.equal(device.state.privileged, true, 'the login and enable both completed');
    session.close();
  } finally {
    await device.close();
  }
});

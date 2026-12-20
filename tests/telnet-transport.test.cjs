'use strict';
/**
 * The telnet transport, against a real telnet server.
 *
 * What is covered:
 *   - login (`Username:` / `Password:`) is driven by the client, not by a stub
 *   - `IAC` negotiation is answered and never reaches the caller as text
 *   - a command's output is collected up to the device's own prompt
 *   - `enterEnableMode` turns `Switch>` into `Switch#` with the stored secret too,
 *     because telnet goes through the same runner as SSH
 *   - a wrong secret is reported, not swallowed
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');

const dist = (file) => require(join(__dirname, '..', 'backend-dist', 'switch-manager', file));
const { startTelnetSwitch } = require('./support/mock-telnet-server.cjs');

test('telnet: negotiates, logs in and runs a command', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    const session = openTelnetSession({
      host: device.host,
      port: device.port,
      username: 'admin',
      password: 'switch-pass',
      readyTimeoutMs: 15000,
    });
    const opened = await session;
    const result = await opened.exec('show version', 20000);
    assert.match(result.output, /Cisco IOS Software/);
    assert.equal(result.failed, undefined);
    // The negotiation bytes never reach the caller.
    assert.ok(!result.output.includes('\u00ff'));
    // The login lines are part of what the device received; the command follows them.
    assert.deepEqual(device.state.input.slice(2), ['show version']);
    opened.close();
  } finally {
    await device.close();
  }
});

test('telnet: a wrong password is refused before any command is sent', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    await assert.rejects(
      openTelnetSession({
        host: device.host,
        port: device.port,
        username: 'admin',
        password: 'wrong',
        readyTimeoutMs: 15000,
      }),
      (error) => {
        assert.equal(error.kind, 'auth');
        return true;
      },
    );
    // Only the login attempt was sent: no command ever reached the device.
    assert.deepEqual(device.state.input, ['admin', 'wrong']);
  } finally {
    await device.close();
  }
});

test('telnet: the runner enters privileged mode with the enable secret', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  const { openTransport } = dist('transport.js');
  const { openDeviceRunner } = dist('device-session.js');
  try {
    const { session, protocol } = await openTransport({
      host: device.host,
      port: device.port,
      protocol: 'telnet',
      username: 'admin',
      password: 'switch-pass',
      hostKey: null,
      // The secret is handed to the login handshake: on telnet that handshake is the
      // only reader of the stream, so `enable` happens there and the prompt it lands
      // on is the device's own answer rather than a race.
      enableSecret: 'enable-secret',
    });
    assert.equal(protocol, 'telnet');
    const runner = await openDeviceRunner(session, 'shell', undefined, {
      enableSecret: 'enable-secret',
      prepareCommands: ['terminal length 0'],
    });
    assert.equal(runner.privileged, true);
    // After the login, `enable` came first with the stored secret, then the
    // preparation command — and only then the work.
    const afterLogin = device.state.input.slice(2);
    assert.deepEqual(
      afterLogin.slice(0, 3),
      ['enable', 'enable-secret', 'terminal length 0'],
      `the enable step ran in the wrong order; device saw ${JSON.stringify(afterLogin)}`,
    );
    const result = await runner.exec('show vlan brief', 20000);
    assert.match(result.output, /Floor one/);
    runner.close();
  } finally {
    await device.close();
  }
});

test('telnet: a wrong enable secret leaves the session unprivileged', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  const { openTransport } = dist('transport.js');
  const { openDeviceRunner } = dist('device-session.js');
  try {
    const { session } = await openTransport({
      host: device.host,
      port: device.port,
      protocol: 'telnet',
      username: 'admin',
      password: 'switch-pass',
      hostKey: null,
      enableSecret: 'wrong-secret',
    });
    const runner = await openDeviceRunner(session, 'shell', undefined, { enableSecret: 'wrong-secret' });
    assert.equal(runner.privileged, false);
    assert.match(runner.enableOutput, /Bad secrets/i);
    runner.close();
  } finally {
    await device.close();
  }
});

test('telnet: works against a device that does not echo', async () => {
  // A server with the echo option off never repeats the command, so the client's
  // echo-based framing has to fall back instead of waiting for something that will
  // never arrive.
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret', echo: false });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    const opened = await openTelnetSession({
      host: device.host,
      port: device.port,
      username: 'admin',
      password: 'switch-pass',
      readyTimeoutMs: 15000,
    });
    const result = await opened.exec('show version', 20000);
    assert.match(result.output, /Cisco IOS Software/);
    assert.equal(result.failed, undefined);
    opened.close();
  } finally {
    await device.close();
  }
});

test('telnet: logs in when the device asks "User Name:" and rejects only the username', async () => {
  // Reported from the field: the device prints `User Name:`, then `% Login invalid`
  // because only the *username* was wrong, then asks for it again. The handshake used
  // to read the error from the previous step and report "the stored username or
  // password was rejected" even after the credentials were accepted.
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret', userPrompt: 'User Name:' });
  const { openTransport } = dist('transport.js');
  try {
    const { session } = await openTransport({
      host: device.host,
      port: device.port,
      protocol: 'telnet',
      username: 'admin',
      password: 'switch-pass',
      hostKey: null,
      enableSecret: 'enable-secret',
    });
    const result = await session.exec('show version', 20000);
    assert.match(result.output, /Cisco IOS Software/);
    assert.equal(session.privilege.connected, true);
  } finally {
    await device.close();
  }
});

test('telnet: a password rejected after the username is reported as an auth error', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    await assert.rejects(
      openTelnetSession({
        host: device.host,
        port: device.port,
        username: 'admin',
        password: 'not-the-password',
        readyTimeoutMs: 15000,
      }),
      (error) => {
        assert.equal(error.kind, 'auth');
        // This device did ask for a username, so the message must not claim otherwise.
        assert.match(error.message, /asked for a username/i);
        // The two things an operator can act on: prove the password with a plaintext
        // secret, or let the vty check the local account (`login local`).
        assert.match(error.message, /secret 0/i);
        assert.match(error.message, /login local/i);
        return true;
      },
    );
  } finally {
    await device.close();
  }
});

/**
 * Reported: telnet still says the username and password are wrong. One cause is a
 * device that only accepts a bare CR: it drops every line sent with CR LF and asks
 * again, and the repeated prompt used to be read as a rejection of the credential.
 */
test('telnet: a device that only accepts a bare CR still logs in, once', async () => {
  /**
   * A device that silently drops every line sent with CR LF.
   *
   * This is the mechanical cause behind "the credentials are correct and telnet still
   * refuses them": the line never arrives, the device says nothing at all, and a client
   * that only sends CR LF waits for ever. The fixture is written here rather than added
   * to the shared mock because it is deliberately *silent* — that silence is the case
   * being tested.
   */
  const net = require('node:net');
  const received = [];
  const server = net.createServer((socket) => {
    let pending = '';
    let stage = 'user';
    socket.write('\r\nUser Access Verification\r\n\r\nUsername: ');
    socket.on('data', (chunk) => {
      pending += chunk.toString('latin1').replace(/\u00ff./g, '');
      for (;;) {
        const terminator = pending.search(/\r\n|\n|\r/);
        if (terminator === -1) break;
        const ending = pending.slice(terminator, terminator + 2) === '\r\n' ? '\r\n' : pending[terminator];
        const line = pending.slice(0, terminator).trim();
        pending = pending.slice(terminator + (ending === '\r\n' ? 2 : 1));
        // The device only speaks bare CR; everything else is dropped without a word.
        if (ending !== '\r' || !line) continue;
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
      readyTimeoutMs: 8000,
    });
    // The credentials did arrive, in the ending the device accepts.
    assert.deepEqual(received, ['admin', 'switch-pass']);
    session.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('telnet: the account is still reported as rejected when it really is wrong', async () => {
  const device = await startTelnetSwitch({ username: 'admin', password: 'switch-pass' });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    await assert.rejects(
      openTelnetSession({
        host: device.host,
        port: device.port,
        username: 'someone-else',
        password: 'switch-pass',
        readyTimeoutMs: 8000,
      }),
      (error) => {
        assert.equal(error.kind, 'auth');
        // The device's own words are part of the message; that is what an operator
        // compares against the switch configuration.
        assert.match(error.message, /Login invalid/i);
        return true;
      },
    );
  } finally {
    await device.close();
  }
});

/**
 * Reported three times: "telnet still says the credentials are wrong".
 *
 * The device answers — it received the password — and refuses it. The product stores
 * two secrets (the connection password and the enable secret); they are easy to swap,
 * and a password changed on the switch is easy to type into the wrong field. One retry
 * with the other secret turns a dead end into a working session.
 */
test('telnet: a refused password is retried once with the enable secret', async () => {
  const device = await startTelnetSwitch({ password: 'the-real-pass', enableSecret: 'enable-secret' });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    const session = await openTelnetSession({
      host: device.host,
      port: device.port,
      username: 'admin',
      // The two secrets were swapped when they were saved. With no enable secret there
      // is no `enable` step, so the command lands in a stable privileged prompt.
      password: 'enable-secret',
      alternatePassword: 'the-real-pass',
      readyTimeoutMs: 9000,
    });
    const result = await session.exec('show version', 9000);
    assert.match(result.output, /Cisco IOS Software/);
    session.close();
  } finally {
    await device.close();
  }
});

test('telnet: both secrets refused reports both, not one', async () => {
  const device = await startTelnetSwitch({ password: 'the-real-pass' });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    await assert.rejects(
      openTelnetSession({
        host: device.host,
        port: device.port,
        username: 'admin',
        password: 'wrong',
        alternatePassword: 'also-wrong',
        readyTimeoutMs: 9000,
      }),
      (error) => {
        assert.equal(error.kind, 'auth');
        // The message names what was tried and what the vty needs, instead of saying
        // "two passwords" without saying which.
        assert.match(error.message, /enable secret was then tried as the password/i);
        assert.match(error.message, /transport input telnet/i);
        // The device asked for a username here, so the message says so instead of
        // blaming the login style.
        assert.match(error.message, /asked for a username/i);
        // The two things an operator can act on: prove the password with a plaintext
        // secret, or let the vty check the local account (`login local`).
        assert.match(error.message, /secret 0/i);
        assert.match(error.message, /login local/i);
        return true;
      },
    );
  } finally {
    await device.close();
  }
});

/**
 * A vty that asks for a **line password** and nothing else.
 *
 * This is the shape `line vty 0 4` + `password …` + `login` produces on IOS, and it is
 * one of the most common ways a correct password is refused by a client: the device
 * never prints `Username:`, so a client that always sends the username first sends it as
 * the password. `% Authentication failed` is then a *client* bug wearing the device's
 * words, which is exactly what was reported.
 */
test('telnet: a vty that asks only for the line password logs in with that password', async () => {
  const device = await startTelnetSwitch({ linePasswordOnly: true, password: 'line-pass' });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    const opened = await openTelnetSession({
      host: device.host,
      port: device.port,
      username: 'lahijali',
      password: 'line-pass',
      readyTimeoutMs: 15000,
    });
    const result = await opened.exec('show version', 20000);
    assert.match(result.output, /Cisco IOS Software/);
    // The username was never sent as a password: the device only ever received the
    // password, then the command.
    assert.deepEqual(device.state.input, ['line-pass', 'show version']);
    opened.close();
  } finally {
    await device.close();
  }
});

test('telnet: a wrong line password is reported as an auth error, not as a timeout', async () => {
  const device = await startTelnetSwitch({ linePasswordOnly: true, password: 'line-pass' });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    await assert.rejects(
      openTelnetSession({
        host: device.host,
        port: device.port,
        username: 'lahijali',
        password: 'wrong',
        readyTimeoutMs: 15000,
      }),
      (error) => {
        assert.equal(error.kind, 'auth');
        return true;
      },
    );
  } finally {
    await device.close();
  }
});

/**
 * The forwarding table on a release that does not have `show mac address-table`.
 *
 * Reported with a real `show running-config`: a Catalyst on **12.2**, where the table is
 * `show mac-address-table`. The read sent the modern name, the device answered
 * `% Invalid input`, and the result was stored as "no MAC entries" — so no port ever got an
 * address and nothing said why. The adapter now offers both names and the accepted one is
 * recorded.
 */
test('telnet: the forwarding table is read under the name the release knows', async () => {
  const device = await startTelnetSwitch({ legacyMacTable: true, enableSecret: 'enable-secret' });
  const { openTelnetSession } = dist('telnet.client.js');
  const { ciscoIos, runFirstAccepted } = require(join(__dirname, '..', 'backend-dist', 'switch-manager', 'adapters.js'));
  try {
    const opened = await openTelnetSession({
      host: device.host,
      port: device.port,
      username: 'admin',
      password: 'switch-pass',
      enableSecret: 'enable-secret',
      readyTimeoutMs: 15000,
    });
    const accepted = await runFirstAccepted(
      opened,
      [ciscoIos.commands.macTable, ...(ciscoIos.commands.macTableAlternatives ?? [])],
      ciscoIos,
      15000,
    );
    assert.ok(accepted, 'one of the names was accepted');
    assert.equal(accepted.command, 'show mac-address-table', 'the 12.2 name is the one that worked');
    assert.match(accepted.output, /001b\.2f3a\.4c5d/);
    // And the accepted command really produced parseable rows.
    const rows = ciscoIos.parseMacTable(accepted.output);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].interfaceName, 'Fa0/1');
    opened.close();
  } finally {
    await device.close();
  }
});

/**
 * A telnet session is driven over its shell, whatever the stored transport says.
 *
 * Reported: with a telnet connection, the settings offered "SSH exec channel" as the command
 * transport, and a stored `exec` from an earlier SSH setup could then make a telnet session try
 * to open an exec channel that telnet does not have — an 8-second stall before anything was
 * asked, or a read with no output. Telnet is a single stream; the runner must know that from the
 * session itself, not from the preference.
 */
test('telnet: a stored "exec" transport is not used on telnet', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  const { openTelnetSession } = dist('telnet.client.js');
  const { openDeviceRunner } = dist('device-session.js');
  try {
    const session = await openTelnetSession({
      host: device.host,
      port: device.port,
      username: 'admin',
      password: 'switch-pass',
      enableSecret: 'enable-secret',
      readyTimeoutMs: 15000,
    });
    // The session says what it is.
    assert.equal(session.transport, 'telnet');

    const started = Date.now();
    const runner = await openDeviceRunner(session, 'exec', undefined, { enableSecret: 'enable-secret' });
    // No exec probe was paid for: the shell was used straight away.
    assert.equal(runner.mode, 'shell');
    assert.equal(runner.verification, 'prompt');
    assert.ok(Date.now() - started < 5000, 'no exec probe delay on telnet');

    const result = await runner.exec('show version', 20000);
    assert.match(result.output, /Cisco IOS Software/);
    runner.close();
  } finally {
    await device.close();
  }
});

/**
 * A login that waits for an authentication server before it falls back.
 *
 * Reported from the real switch: `aaa authentication login telnet group tacacs+ local`, a
 * TACACS+ host that cannot be reached, and a telnet login that went quiet. The device is not
 * refusing the account — it is waiting — so a client that gives up in a few seconds calls a
 * working configuration broken. The client has to be patient, and when it does run out of
 * patience it must say it was *waiting*, not that the password was wrong.
 */
test('telnet: a login that waits for an auth server still succeeds when given time', async () => {
  // The prompts arrive after ~4 s, as they do when the device waits for TACACS+ first.
  const device = await startTelnetSwitch({ enableSecret: '', authStallMs: 4000 });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    const session = await openTelnetSession({
      host: device.host,
      port: device.port,
      username: 'admin',
      password: 'switch-pass',
      // What the connection test now allows.
      readyTimeoutMs: 45000,
    });
    const result = await session.exec('show version', 20000);
    assert.match(result.output, /Cisco IOS Software/);
    session.close();
  } finally {
    await device.close();
  }
});

test('telnet: running out of patience is reported as waiting, not as a wrong password', async () => {
  // The device never greets at all: the server it is waiting for is unreachable.
  const device = await startTelnetSwitch({ authStallMs: 60000 });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    await assert.rejects(
      openTelnetSession({
        host: device.host,
        port: device.port,
        username: 'admin',
        password: 'switch-pass',
        readyTimeoutMs: 3000,
      }),
      (error) => {
        assert.equal(error.kind, 'timeout');
        assert.match(error.message, /went quiet|did not answer/i);
        // The hint names the method list, because that is the fault to take to the network team.
        assert.match(error.message, /tacacs|radius/i);
        // It must never read as a credential error.
        assert.equal(/rejected the stored username or password/i.test(error.message), false);
        return true;
      },
    );
  } finally {
    await device.close();
  }
});

/**
 * Telnet with no username stored.
 *
 * Reported: the form asked for a username and a password even when telnet was the chosen
 * connection type. A vty with `password …` / `login` — and many console servers — have no
 * account at all: the line password is the credential. So an empty username is a valid telnet
 * login, and nothing may be typed at the username prompt. A device that *does* ask for a
 * username must then be reported as needing one, not as a wrong password.
 */
test('telnet: a vty that asks only for a password logs in with no username stored', async () => {
  const device = await startTelnetSwitch({ linePasswordOnly: true });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    const session = await openTelnetSession({
      host: device.host,
      port: device.port,
      // No account: this is the whole credential.
      username: '',
      password: 'switch-pass',
      readyTimeoutMs: 15000,
    });
    const result = await session.exec('show version', 20000);
    assert.match(result.output, /Cisco IOS Software/);
    // Nothing was sent at a username prompt, because there was none to answer with an account.
    assert.equal(device.state.input.includes(''), false);
    session.close();
  } finally {
    await device.close();
  }
});

test('telnet: a device that needs a username says so when none is stored', async () => {
  // This device asks `Username:` first, so a password-only credential cannot work.
  const device = await startTelnetSwitch({ password: 'switch-pass' });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    await assert.rejects(
      openTelnetSession({
        host: device.host,
        port: device.port,
        username: '',
        password: 'switch-pass',
        readyTimeoutMs: 15000,
      }),
      (error) => {
        assert.equal(error.kind, 'auth');
        // The fault is named as a missing account, not as a wrong password.
        assert.match(error.message, /needs an account/i);
        return true;
      },
    );
  } finally {
    await device.close();
  }
});

/**
 * The recovery login: an account the console does not have, typed at the terminal.
 *
 * Reported: "The device asked for a username, but none is stored for this switch: this vty
 * needs an account." — and the terminal, which is the one screen where that account can be
 * typed, could not be opened at all: the session promise only resolved once the login was
 * done, and the login was waiting for a keystroke on the screen that had not opened yet. In
 * recovery mode the session is handed over *at* the username prompt, the account comes from
 * the keyboard, and everything the console does know (the stored password) still answers the
 * prompt that follows.
 */
test('telnet: a recovery login opens at the username prompt and finishes from the keyboard', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    const session = await openTelnetSession({
      host: device.host,
      port: device.port,
      // Nothing stored, and that is exactly why this login is held open.
      username: '',
      password: 'switch-pass',
      readyTimeoutMs: 15000,
      recoveredCredentials: true,
    });
    // Handed over *before* the login is finished — otherwise nobody could ever type the account.
    assert.equal(session.loginSettled(), false);
    assert.equal(session.waitingForAccount(), true);
    const channel = await session.shell(120, 32);

    // The operator types the account, and the stored password answers the prompt after it.
    channel.write('admin\r\n');
    session.noteTypedAccount('admin');
    const deadline = Date.now() + 10_000;
    while (!session.loginSettled() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(session.loginSettled(), true, 'the login must finish once the account is typed');
    // The account the device accepted is reported back, so the terminal can offer to save it.
    assert.equal(session.loginUsername, 'admin');
    assert.deepEqual(device.state.input.slice(0, 2), ['admin', 'switch-pass']);
    session.close();
  } finally {
    await device.close();
  }
});

test('telnet: a recovery login whose stored password is refused says why, and stays usable', async () => {
  const device = await startTelnetSwitch();
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    const session = await openTelnetSession({
      host: device.host,
      port: device.port,
      username: '',
      password: 'not-the-password',
      readyTimeoutMs: 9000,
      recoveredCredentials: true,
    });
    const channel = await session.shell(120, 32);
    channel.write('admin\r\n');
    session.noteTypedAccount('admin');
    const deadline = Date.now() + 10_000;
    while (!session.loginFailure() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // The session was already handed over, so the reason is reported rather than thrown: the
    // terminal says what the device said instead of staying silent.
    assert.equal(session.loginSettled(), false);
    assert.match(session.loginFailure(), /refused|rejected/i);
    // The stream is still there for the operator to finish the login by hand.
    assert.match(session.transcript(), /Username/i);
    session.close();
  } finally {
    await device.close();
  }
});

/**
 * A session the console does not log in to at all.
 *
 * Reported requirement: open the switch, type the username, the password and `enable`, then
 * collect everything from that session. The stored credential is not used and no prompt is
 * answered by the client — what the device sees is exactly what the operator typed, and the
 * session exists before the device's first prompt arrives.
 */
test('telnet: a manual session opens before the login and leaves every prompt to the operator', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    const started = Date.now();
    const session = await openTelnetSession({
      host: device.host,
      port: device.port,
      // Nothing stored, and nothing is sent from here either.
      username: '',
      password: '',
      readyTimeoutMs: 15000,
      manualLogin: true,
    });
    assert.equal(session.manual, true);
    // Open immediately: nothing waits for a login this client is not performing.
    assert.ok(Date.now() - started < 2_000, 'a manual session must not wait for a login');
    const channel = await session.shell(120, 32);
    for (const line of ['admin\r\n', 'switch-pass\r\n', 'enable\r\n', 'enable-secret\r\n']) {
      channel.write(line);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    // The device received the operator's four lines, in order, and nothing else from the client.
    assert.deepEqual(device.state.input, ['admin', 'switch-pass', 'enable', 'enable-secret']);
    assert.equal(device.state.privileged, true);
    session.close();
  } finally {
    await device.close();
  }
});

test('telnet: a manual session over a device that refuses the login stays a plain telnet client', async () => {
  const device = await startTelnetSwitch();
  const { openTelnetSession } = dist('telnet.client.js');
  try {
    const session = await openTelnetSession({
      host: device.host,
      port: device.port,
      username: '',
      password: '',
      readyTimeoutMs: 9000,
      manualLogin: true,
    });
    const channel = await session.shell(120, 32);
    channel.write('admin\r\n');
    await new Promise((resolve) => setTimeout(resolve, 200));
    channel.write('wrong-password\r\n');
    await new Promise((resolve) => setTimeout(resolve, 400));
    // The device said so, and the screen still shows it: nothing was closed by the client and
    // nothing was answered for the operator, which is what makes a retry possible.
    assert.match(session.transcript(), /Login invalid|Authentication failed/i);
    assert.equal(session.loginFailure(), '');
    session.close();
  } finally {
    await device.close();
  }
});


test('telnet: concurrent exec calls are serialized on the single command stream', async () => {
  const device = await startTelnetSwitch({ enableSecret: 'enable-secret' });
  const { openTelnetSession } = dist('telnet.client.js');
  let session;
  try {
    session = await openTelnetSession({
      host: device.host,
      port: device.port,
      username: 'admin',
      password: 'switch-pass',
      readyTimeoutMs: 15000,
    });

    const [version, interfaces] = await Promise.all([
      session.exec('show version', 10000),
      session.exec('show interfaces status', 10000),
    ]);

    assert.match(version.output, /Cisco IOS Software/);
    assert.doesNotMatch(version.output, /Port\s+Name\s+Status/);
    assert.match(interfaces.output, /Port\s+Name\s+Status/);
    assert.doesNotMatch(interfaces.output, /Cisco IOS Software/);
    assert.deepEqual(device.state.input.slice(2), [
      'show version',
      'show interfaces status',
    ]);
  } finally {
    session?.close();
    await device.close();
  }
});

test('telnet: a command timeout closes the unframed stream and blocks queued commands', async () => {
  const device = await startTelnetSwitch({
    delayCommand: 'show version',
    commandDelayMs: 350,
  });
  const { openTelnetSession } = dist('telnet.client.js');
  let session;
  try {
    session = await openTelnetSession({
      host: device.host,
      port: device.port,
      username: 'admin',
      password: 'switch-pass',
      readyTimeoutMs: 15000,
    });

    const first = session.exec('show version', 100);
    const second = session.exec('show interfaces status', 1000);
    const [timedOut, blocked] = await Promise.all([first, second]);

    assert.equal(timedOut.failed, 'timeout');
    assert.equal(blocked.failed, 'timeout');
    // Let the mock's delayed handler run even though the client has already retired the socket.
    await new Promise((resolve) => setTimeout(resolve, 400));
    // The second command must never be written into the response window of the first.
    assert.deepEqual(device.state.input.slice(2), ['show version']);
  } finally {
    session?.close();
    await device.close();
  }
});
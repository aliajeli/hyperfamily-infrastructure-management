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
        return true;
      },
    );
  } finally {
    await device.close();
  }
});

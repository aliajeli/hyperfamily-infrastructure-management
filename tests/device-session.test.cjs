'use strict';
/**
 * Running a command on a switch that has no SSH exec channel.
 *
 * Reported symptom: the terminal connected and worked, but every read returned
 * nothing and the device fell back to the read-only `generic` adapter. Both came
 * from the same cause — the probe asked for the exec channel, and the device only
 * speaks an interactive shell. The terminal never noticed because a shell is what
 * it uses.
 *
 * The device below is exactly that: a real ssh2 server that rejects `exec` and
 * answers on a shell. It is the fixture this behaviour needs, because a device
 * with a working exec channel cannot show whether the fallback works.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { startMockSwitch } = require('./support/mock-ssh-server.cjs');
const { openSshSession } = require('../backend-dist/switch-manager/ssh.client.js');
const { openDeviceRunner, stripCommandEcho } = require('../backend-dist/switch-manager/device-session.js');

const RESPONSES = {
  'show version': 'Cisco IOS Software, C2960S Software (C2960S-UNIVERSALK9-M), Version 15.0(2)SE11',
  'show interfaces status':
    'Port      Name               Status       Vlan\nGi1/0/1   uplink             connected    10\nGi1/0/2                      notconnect   10',
};

const start = (options = {}) => startMockSwitch({ password: 'switch-pass', responses: RESPONSES, ...options });

/**
 * Connect and guarantee the session is closed.
 *
 * An SSH client that is left open holds the event loop, so the file would pass
 * every assertion and still never exit — which a test runner reports as a timeout
 * with no failing test, the least useful possible failure.
 */
const sessions = [];
const connect = async (port) => {
  const session = await openSshSession({
    host: '127.0.0.1',
    port,
    username: 'admin',
    password: 'switch-pass',
    hostKey: null,
    allowFirstUse: true,
    readyTimeoutMs: 10_000,
  });
  sessions.push(session);
  return session;
};

test.after(() => {
  for (const session of sessions) session.close();
});

test.it('falls back to an interactive shell when the device rejects exec', async () => {
  const mock = await start({ execUnsupported: true });
  try {
    const session = await connect(mock.port);
    const runner = await openDeviceRunner(session, 'auto');
    assert.equal(runner.mode, 'shell', 'the runner must report which transport it ended up using');
    const result = await runner.exec('show version', 10_000);
    assert.match(result.output, /Cisco IOS Software/);
    // The echo of the command itself must not be part of the answer, or every
    // parser downstream would see the command as its own first line of output.
    assert.doesNotMatch(result.output.split('\n')[0], /^show version\s*$/);
    runner.close();
    session.close();
  } finally {
    mock.close();
  }
});

test.it('uses the exec channel when the device has one', async () => {
  const mock = await start();
  try {
    const session = await connect(mock.port);
    const runner = await openDeviceRunner(session, 'auto');
    assert.equal(runner.mode, 'exec');
    const result = await runner.exec('show interfaces status', 10_000);
    assert.match(result.output, /Gi1\/0\/1/);
    runner.close();
    session.close();
  } finally {
    mock.close();
  }
});

test.it('honours a stored mode instead of probing again', async () => {
  const mock = await start();
  try {
    const session = await connect(mock.port);
    // A device remembered as exec is used as exec without a probe round trip.
    const runner = await openDeviceRunner(session, 'exec');
    assert.equal(runner.mode, 'exec');
    assert.match((await runner.exec('show version', 10_000)).output, /Cisco IOS/);
    runner.close();
    session.close();
  } finally {
    mock.close();
  }
});

test.it('reports the device as exec when the channel works, not before', async () => {
  const mock = await start({ execUnsupported: true });
  try {
    // Asking for exec explicitly on a device without it must fail rather than
    // silently pretend: the stored mode is a claim the operator can correct.
    const session = await connect(mock.port);
    await assert.rejects(openDeviceRunner(session, 'exec').then((runner) => runner.exec('show version', 3_000)));
    session.close();
  } finally {
    mock.close();
  }
});

test.it('strips the command echo but keeps the output that follows it', () => {
  const output = 'switch> show version\r\nCisco IOS Software, C2960S\r\nswitch> ';
  assert.match(stripCommandEcho(output, 'show version'), /Cisco IOS Software/);
  // Output with no echo at all is returned untouched.
  assert.equal(stripCommandEcho('plain output', 'show version'), 'plain output');
  assert.equal(stripCommandEcho('anything', ''), 'anything');
});

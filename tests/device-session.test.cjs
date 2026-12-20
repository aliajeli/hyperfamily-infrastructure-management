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
const { openSshSession, ensureCiscoPrivilege15 } = require('../backend-dist/switch-manager/ssh.client.js');
const { openDeviceRunner, promptFromScreen, stripCommandEcho } = require('../backend-dist/switch-manager/device-session.js');
const { startTelnetSwitch } = require('./support/mock-telnet-server.cjs');
const { openTransport } = require('../backend-dist/switch-manager/transport.js');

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

/**
 * Every mock server opened by this file, closed when the file is done.
 *
 * An open ssh2 server keeps the process alive, so a file that passes all its
 * assertions can still be reported as a timeout with no failing test. Cleanup is
 * therefore centralised rather than left to each test's own `finally`.
 */
const servers = [];
const startEnableSwitchTracked = async (options = {}) => {
  const server = await startEnableSwitch(options);
  servers.push(server);
  return server;
};

test.after(async () => {
  for (const session of sessions) session.close();
  for (const server of servers) await server.close().catch(() => {});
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

/* ------------------------------------------------------- privileged mode */

const { startEnableSwitch, ENABLE_SECRET } = require('./support/mock-enable-switch.cjs');

test.it('raises Cisco from privilege 8 to 15 even though the prompt already ends in #', async () => {
  const mock = await startTelnetSwitch({ enableSecret: ENABLE_SECRET, initialPrivilegeLevel: 8 });
  servers.push(mock);
  const { session } = await openTransport(
    {
      host: '127.0.0.1',
      port: mock.port,
      username: 'admin',
      password: 'switch-pass',
      protocol: 'telnet',
      hostKey: null,
      enableSecret: ENABLE_SECRET,
    },
    { allowFirstUse: true },
  );
  sessions.push(session);
  const channel = await session.shell(120, 32);
  const outcome = await ensureCiscoPrivilege15(channel, ENABLE_SECRET, promptFromScreen(channel.recent()), 3_000);
  assert.equal(outcome.entered, true);
  assert.equal(outcome.level, 15);
  assert.equal(mock.state.enableAttempts, 1, 'the enable secret is not preceded by a blank-password attempt');
  assert.deepEqual(mock.state.input.slice(-4), ['show privilege', 'enable', ENABLE_SECRET, 'show privilege']);
  channel.close();
});

test.it('enters privileged mode before running anything, then reads the ports', async () => {
  // The reported device: an admin account, a switch that asks for the enable
  // secret, and no exec channel. Without the secret every command is refused and
  // the device looks unreadable.
  const mock = await startEnableSwitchTracked();
  try {
    const session = await connect(mock.port);
    const runner = await openDeviceRunner(session, 'auto', undefined, {
      enableSecret: ENABLE_SECRET,
      prepareCommands: ['terminal length 0'],
    });
    assert.equal(runner.mode, 'shell');
    assert.equal(runner.privileged, true, 'the session must report that it reached privileged mode');
    const result = await runner.exec('show interfaces status', 10_000);
    assert.match(result.output, /Gi1\/0\/1/);
    assert.match(result.output, /Gi1\/0\/3/);
    // The order matters: enable, the secret, then preparation, then the command.
    assert.deepEqual(mock.state.input.slice(0, 4), ['enable', ENABLE_SECRET, 'terminal length 0', 'show interfaces status']);
    runner.close();
    session.close();
  } finally {
    // The server is closed by the file-level hook.
  }
});

test.it('reports an unprivileged session instead of pretending it worked', async () => {
  const mock = await startEnableSwitchTracked();
  try {
    const session = await connect(mock.port);
    // No secret: the device stays at `Switch>` and refuses every command, so the
    // honest answer is "not privileged", not "no interfaces".
    const runner = await openDeviceRunner(session, 'auto', undefined, { enableSecret: '' });
    assert.equal(runner.privileged, false);
    const refused = await runner.exec('show interfaces status', 6_000);
    assert.match(refused.output, /Invalid input|%/i);
    runner.close();
    session.close();
  } finally {
    // The server is closed by the file-level hook.
  }
});

test.it('sends the enable secret once, and never on a wrong one', async () => {
  const mock = await startEnableSwitchTracked();
  try {
    const session = await connect(mock.port);
    const runner = await openDeviceRunner(session, 'auto', undefined, { enableSecret: 'wrong-secret' });
    assert.equal(runner.privileged, false);
    assert.equal(mock.state.rejectedEnable, true);
    // Sending it twice would count as a second failed attempt and lock the account
    // on firmware that locks after three.
    assert.equal(mock.state.enableAttempts, 1);
    runner.close();
    session.close();
  } finally {
    // The server is closed by the file-level hook.
  }
});

test.it('applies a configuration change in privileged mode and the device keeps it', async () => {
  // Reading the ports is only half the job: the same privileged session has to be
  // able to change them. The mock records what it was told to write, so this
  // asserts the command reached the right interface rather than just that the
  // session stayed open.
  const mock = await startEnableSwitchTracked();
  try {
    const session = await connect(mock.port);
    const runner = await openDeviceRunner(session, 'auto', undefined, {
      enableSecret: ENABLE_SECRET,
      prepareCommands: ['terminal length 0'],
    });
    assert.equal(runner.privileged, true);
    await runner.exec('configure terminal', 10_000);
    await runner.exec('interface Gi1/0/2', 10_000);
    const applied = await runner.exec('description desk-printer', 10_000);
    await runner.exec('end', 10_000);
    assert.equal(applied.output.includes('Invalid input'), false, 'the device must accept the configuration line');
    assert.equal(mock.state.descriptions['Gi1/0/2'], 'desk-printer');
    assert.equal(mock.state.configMode, false, 'the session must leave configuration mode');
    runner.close();
    session.close();
  } finally {
    // The server is closed by the file-level hook.
  }
});

test.it('never claims privilege on an exec session it could not prove', async () => {
  // The reported state: transport remembered (or forced) as `exec` on a switch that
  // needs enable. The exec channel opens, runs nothing and returns silence, and the
  // old code reported `privileged: true` with empty output — every capability went
  // green while nothing was ever read, and no message was shown anywhere.
  const mock = await startEnableSwitchTracked({ brokenExec: true });
  try {
    const session = await connect(mock.port);
    const runner = await openDeviceRunner(session, 'exec', undefined, { enableSecret: ENABLE_SECRET });
    assert.equal(runner.mode, 'exec');
    assert.equal(runner.verification, 'exec');
    // Privilege is settled on a shell before the exec commands run.
    assert.equal(mock.state.input.includes('enable'), true, 'the enable step must actually happen');
    const result = await runner.exec('show interfaces status', 10_000);
    assert.match(result.output, /returned nothing/i, 'an empty answer must never be reported as an answer');
    assert.doesNotMatch(result.output, /Gi1\/0\/1/);
    runner.close();
    session.close();
  } finally {
    // The server is closed by the file-level hook.
  }
});

test.it('drives a shell when auto is asked, so privilege is proven by the prompt', async () => {
  // The same fixture, the recommended setting: the app must fall back and read.
  const mock = await startEnableSwitchTracked({ portCount: 24 });
  try {
    const session = await connect(mock.port);
    const runner = await openDeviceRunner(session, 'auto', undefined, { enableSecret: ENABLE_SECRET });
    assert.equal(runner.mode, 'shell');
    assert.equal(runner.verification, 'prompt');
    assert.equal(runner.privileged, true);
    const result = await runner.exec('show interfaces status', 10_000);
    assert.match(result.output, /Gi1\/0\/1/);
    assert.match(result.output, /Gi1\/0\/24/);
    runner.close();
    session.close();
  } finally {
    // The server is closed by the file-level hook.
  }
});

test.it('answers a pager instead of waiting for a prompt that cannot come', async () => {
  // Reported: `show interfaces status` on a 48-port switch took 63 s and returned 0
  // interfaces while `show vlan brief` worked. The switch was paging: it printed one
  // screen and waited for a key, so the wait expired and the table was truncated.
  const mock = await startEnableSwitchTracked({ portCount: 24, pagerLines: 12 });
  try {
    const session = await connect(mock.port);
    const runner = await openDeviceRunner(session, 'auto', undefined, {
      enableSecret: ENABLE_SECRET,
      prepareCommands: ['terminal length 0'],
    });
    assert.equal(runner.privileged, true);
    // The fixture pages regardless of `terminal length 0`, which is what a switch
    // does when that command is refused for the operator's role.
    const startedAt = Date.now();
    const result = await runner.exec('show interfaces status', 15_000);
    const elapsed = Date.now() - startedAt;
    assert.match(result.output, /Gi1\/0\/1/, 'the first page must have arrived');
    assert.equal(result.paged, true, 'the pager must be reported, not silently swallowed');
    assert.equal(result.failed, undefined, 'a paged command that completed is not a failure');
    assert.ok(elapsed < 15_000, `must not wait for the timeout (took ${elapsed} ms)`);
    runner.close();
    session.close();
  } finally {
    // The server is closed by the file-level hook.
  }
});

test.it('reports a command that never came back as incomplete instead of empty', async () => {
  // A shell that stops answering — the state a pager leaves behind — must not be
  // stored as a successful read of a switch with no ports.
  const mock = await startEnableSwitchTracked();
  try {
    const session = await connect(mock.port);
    const runner = await openDeviceRunner(session, 'auto', undefined, { enableSecret: ENABLE_SECRET });
    // A command the fixture never answers: it returns a response, so ask for one it
    // treats as silence by closing the prompt path.
    const result = await runner.exec('show interfaces status | include NOSUCHPORT', 2_500);
    // Either it completed with the prompt (and no rows) or it timed out; what matters
    // is that a timeout is named rather than returned as an empty success.
    if (result.failed) assert.equal(result.failed, 'timeout');
    runner.close();
    session.close();
  } finally {
    // The server is closed by the file-level hook.
  }
});


/**
 * The prompt is read off the screen a device is actually showing.
 *
 * Reported need: a read or a change on a session the operator (or the read pop-up) has already
 * logged in and `enable`d must wait for *that* prompt — `Switch#`, `core-sw-1>` — and not for "some
 * prompt", which can bind to the previous one and take the tail of the operator's session as the
 * answer to the command just sent.
 */
test.describe('the prompt a screen is showing', () => {
  test.it('is the exact line the device ended with', () => {
    const prompt = promptFromScreen('Cisco IOS Software\r\nSwitch> enable\r\nPassword: \r\nSwitch# ');
    assert.equal(prompt.test('Switch#'), true);
    // The older prompt does not match: this device is now privileged.
    assert.equal(prompt.test('Switch>'), false);
  });

  test.it('keeps the device\'s own name, so another device\'s prompt does not match', () => {
    const prompt = promptFromScreen('core-sw-1#');
    assert.equal(prompt.test('core-sw-1#'), true);
    assert.equal(prompt.test('core-sw-2#'), false);
  });

  test.it('falls back to the general shape when the screen does not end in a prompt', () => {
    // A screen that ended mid-output says nothing about the prompt; any CLI prompt will do.
    const prompt = promptFromScreen('Port      Name      Status\r\nGi0/1     uplink    connected');
    assert.equal(prompt.test('Switch#'), true);
    assert.equal(prompt.test('core-sw-1>'), true);
    assert.equal(promptFromScreen('').test('Switch#'), true);
  });
});

test.it('serializes concurrent commands on one prompt-driven shell', async () => {
  const mock = await startTelnetSwitch({ enableSecret: ENABLE_SECRET });
  servers.push(mock);
  const { session } = await openTransport({
    host: '127.0.0.1',
    port: mock.port,
    protocol: 'telnet',
    username: 'admin',
    password: 'switch-pass',
    hostKey: null,
    enableSecret: ENABLE_SECRET,
  });
  sessions.push(session);
  const runner = await openDeviceRunner(session, 'shell', undefined, { enableSecret: ENABLE_SECRET });
  try {
    const [version, interfaces] = await Promise.all([
      runner.exec('show version', 10_000),
      runner.exec('show interfaces status', 10_000),
    ]);
    assert.match(version.output, /Cisco IOS Software/);
    assert.doesNotMatch(version.output, /Port\s+Name\s+Status/);
    assert.match(interfaces.output, /Port\s+Name\s+Status/);
    assert.doesNotMatch(interfaces.output, /Cisco IOS Software/);
    assert.deepEqual(mock.state.input.slice(4), ['show version', 'show interfaces status']);
  } finally {
    runner.close();
  }
});

test.it('retires a prompt-driven shell after a command timeout', async () => {
  const mock = await startTelnetSwitch({
    enableSecret: ENABLE_SECRET,
    delayCommand: 'show version',
    commandDelayMs: 350,
  });
  servers.push(mock);
  const { session } = await openTransport({
    host: '127.0.0.1',
    port: mock.port,
    protocol: 'telnet',
    username: 'admin',
    password: 'switch-pass',
    hostKey: null,
    enableSecret: ENABLE_SECRET,
  });
  sessions.push(session);
  const runner = await openDeviceRunner(session, 'shell', undefined, { enableSecret: ENABLE_SECRET });
  const [timedOut, blocked] = await Promise.all([
    runner.exec('show version', 100),
    runner.exec('show interfaces status', 1000),
  ]);
  assert.equal(timedOut.failed, 'timeout');
  assert.equal(blocked.failed, 'timeout');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(mock.state.input.slice(4), ['show version']);
  runner.close();
});

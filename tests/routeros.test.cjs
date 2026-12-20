'use strict';
/**
 * MikroTik RouterOS API: protocol, client and read-only service behavior.
 *
 * There is no router in this sandbox, so the suite speaks the real binary
 * protocol against a local mock that behaves like RouterOS: plain login,
 * legacy MD5 challenge login, credential rejection, `!re`/`!done` replies and
 * `!trap` for unknown commands. The assertions are on the exact rows the
 * service returns, so a parser regression cannot pass silently.
 *
 * Nothing in the service can write to a router: the suite also proves that the
 * credential store is encrypted, that only router devices can hold credentials
 * and that no configuration command exists on any code path it exercises.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createServer } = require('node:net');
const { mkdtempSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

/* ------------------------------------------------- protocol primitives */

function encodeString(value) {
  const payload = Buffer.from(value, 'utf8');
  const length = payload.length;
  if (length < 0x80) return Buffer.concat([Buffer.from([length]), payload]);
  if (length < 0x4000) {
    const header = Buffer.alloc(2);
    header.writeUInt16BE(length | 0x8000, 0);
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.alloc(3);
  header.writeUIntBE(length | 0xc00000, 0, 3);
  return Buffer.concat([header, payload]);
}

function encodeSentence(strings) {
  return Buffer.concat([...strings.map(encodeString), Buffer.from([0])]);
}

/** Decode one sentence's length-prefixed strings from a buffer. */
function decodeSentence(buffer) {
  const strings = [];
  let offset = 0;
  for (;;) {
    if (offset >= buffer.length) return null;
    const first = buffer[offset];
    let size;
    let length;
    if (first < 0x80) { size = 1; length = first; }
    else if ((first & 0xc0) === 0x80) {
      if (offset + 1 >= buffer.length) return null;
      size = 2; length = ((first & 0x3f) << 8) | buffer[offset + 1];
    } else if ((first & 0xe0) === 0xc0) {
      if (offset + 2 >= buffer.length) return null;
      size = 3; length = ((first & 0x1f) << 16) | (buffer[offset + 1] << 8) | buffer[offset + 2];
    } else throw new Error('unexpected length descriptor ' + first);
    if (offset + size + length > buffer.length) return null;
    const value = buffer.subarray(offset + size, offset + size + length).toString('utf8');
    offset += size + length;
    if (length === 0) return { strings, rest: buffer.subarray(offset) };
    strings.push(value);
  }
}

/* ------------------------------------------------------- mock RouterOS */

function startMockRouter(options = {}) {
  const mode = options.mode ?? 'plain'; // 'plain' | 'challenge'
  const expectedPassword = options.password ?? 'secret123456';
  const challengeRet = '00112233445566778899aabbccddeeff';
  const state = { sessions: 0, commands: [], badLogins: 0, challenges: 0 };
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    let authenticated = false;
    let challengeIssued = false;
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const decoded = decodeSentence(buffer);
        if (!decoded) return;
        buffer = decoded.rest;
        handle(decoded.strings);
      }
    });
    socket.on('error', () => { /* client hangs up */ });

    function reply(lines) {
      socket.write(encodeSentence(lines));
    }

    function handle(strings) {
      const command = strings[0] ?? '';
      state.commands.push(command);
      if (command === '/login') {
        const attributes = Object.fromEntries(
          strings.slice(1).filter((line) => line.startsWith('=')).map((line) => {
            const at = line.indexOf('=', 1);
            return [line.slice(1, at), line.slice(at + 1)];
          }),
        );
        if (mode === 'challenge' && !challengeIssued && !attributes.response) {
          challengeIssued = true;
          state.challenges += 1;
          reply(['!done', '=ret=' + challengeRet]);
          return;
        }
        if (attributes.response) {
          const expected = '00' + createHash('md5')
            .update(Buffer.concat([Buffer.from([0]), Buffer.from(expectedPassword, 'utf8'), Buffer.from(challengeRet, 'hex')]))
            .digest('hex');
          if (attributes.response === expected) {
            authenticated = true;
            state.sessions += 1;
            reply(['!done']);
          } else {
            state.badLogins += 1;
            reply(['!trap', '=message=bad user name or password', '=category=0']);
            reply(['!done']);
          }
          return;
        }
        if (attributes.password === expectedPassword && attributes.name === 'admin') {
          authenticated = true;
          state.sessions += 1;
          reply(['!done']);
        } else {
          state.badLogins += 1;
          reply(['!trap', '=message=bad user name or password', '=category=0']);
          reply(['!done']);
        }
        return;
      }
      if (!authenticated) {
        reply(['!trap', '=message=not logged in', '=category=0']);
        reply(['!done']);
        return;
      }
      if (command === '/system/resource/print') {
        reply(['!re', '=uptime=1w2d3h4m5s', '=version=7.15.3', '=board-name=hEX S',
          '=architecture=arm', '=serial-number=HF123456789', '=cpu-load=7',
          '=free-memory=536870912', '=total-memory=1073741824']);
        reply(['!done']);
        return;
      }
      if (command === '/system/identity/print') {
        reply(['!re', '=name=core-router']);
        reply(['!done']);
        return;
      }
      if (command === '/ip/address/print') {
        reply(['!re', '=address=10.0.0.1/24', '=interface=ether1', '=network=10.0.0.0']);
        reply(['!re', '=address=192.168.88.1/24', '=interface=ether2', '=network=192.168.88.0', '=disabled=yes']);
        reply(['!done']);
        return;
      }
      if (command === '/interface/print') {
        reply(['!re', '=name=ether1', '=type=ether', '=mac-address=4C:5E:0C:11:22:33', '=mtu=1500', '=running=true']);
        reply(['!re', '=name=sfp1', '=type=ether', '=mac-address=4C:5E:0C:44:55:66', '=mtu=1500', '=running=false']);
        reply(['!re', '=name=ether2', '=type=ether', '=mac-address=4C:5E:0C:77:88:99', '=mtu=1500', '=flags=R']);
        reply(['!done']);
        return;
      }
      reply(['!trap', '=message=expected command name (do "help" to see list)', '=category=0']);
      reply(['!done']);
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        state,
        close: () => new Promise((done) => {
          // A failed assertion can leave a client socket open; server.close()
          // would then wait for ever. Destroy them all first.
          for (const socket of sockets) socket.destroy();
          sockets.clear();
          server.close(() => done());
        }),
      });
    });
  });
}

/* ------------------------------------------------------------- fixtures */

function freshDatabase(label) {
  const directory = mkdtempSync(join(tmpdir(), 'hyperfamily-routeros-'));
  const previousPath = process.env.HYPERFAMILY_DATABASE_PATH;
  process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'hyperfamily-web.sqlite');
  process.env.HYPERFAMILY_MIGRATIONS_DIR = join(__dirname, '..', 'backend', 'db', 'migrations');
  const { DatabaseService } = require('../backend-dist/database/database.service');
  const db = new DatabaseService();
  db.onModuleInit();
  const branchId = '11111111-1111-4111-8111-111111111111';
  const routerId = '22222222-2222-4222-8222-222222222222';
  const switchId = '33333333-3333-4333-8333-333333333333';
  const actorId = '44444444-4444-4444-8444-444444444444';
  db.connection.prepare('INSERT INTO branches (id, name) VALUES (?, ?)').run(branchId, 'Central');
  // The audit log references the acting user; every credential write is audited.
  db.connection.prepare('INSERT INTO app_users (id, username, password_hash) VALUES (?, ?, ?)').run(actorId, 'admin', 'hash');
  const insertDevice = db.connection.prepare(
    'INSERT INTO devices (id, branch_id, name, device_type, management_ip, status) VALUES (?, ?, ?, ?, ?, ?)',
  );
  insertDevice.run(routerId, branchId, 'Core router', 'router', '127.0.0.1', 'unknown');
  insertDevice.run(switchId, branchId, 'Edge switch', 'switch', '127.0.0.2', 'unknown');
  return {
    db,
    branchId,
    routerId,
    switchId,
    actorId,
    label,
    cleanup: () => {
      try { db.onModuleDestroy(); } catch { /* already closed */ }
      if (previousPath === undefined) delete process.env.HYPERFAMILY_DATABASE_PATH;
      else process.env.HYPERFAMILY_DATABASE_PATH = previousPath;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try { rmSync(directory, { recursive: true, force: true }); return; } catch { /* retry */ }
      }
    },
  };
}

function serviceOf(db) {
  const { RoutersService } = require('../backend-dist/routers/routers.service');
  return new RoutersService(db);
}

/* --------------------------------------------------------------- tests */

test('sentence encoding matches the RouterOS wire format', () => {
  const { encodeSentence: clientEncode, encodeString: clientEncodeString } = require('../backend-dist/routers/routeros.client');
  // `/login` (6 bytes) then a zero-length terminator.
  assert.deepEqual([...clientEncode(['/login'])], [6, 0x2f, 0x6c, 0x6f, 0x67, 0x69, 0x6e, 0]);
  // Attribute strings carry their length the same way.
  assert.deepEqual([...clientEncodeString('=name=a')], [7, 0x3d, 0x6e, 0x61, 0x6d, 0x65, 0x3d, 0x61]);
  // Lengths at and above 128 take the two-byte descriptor with the top bits set.
  const long = clientEncodeString('x'.repeat(200));
  assert.equal(long.length, 202);
  assert.equal(long.readUInt16BE(0), 200 | 0x8000);
  // The mock's decoder reads back what the client wrote.
  const decoded = decodeSentence(clientEncodeSentenceRoundTrip(['!done', '=ret=abc']));
  assert.deepEqual(decoded.strings, ['!done', '=ret=abc']);
  function clientEncodeSentenceRoundTrip(strings) { return clientEncode(strings); }
});

test('uptime strings RouterOS actually sends are converted to seconds', () => {
  const { parseUptimeSeconds } = require('../backend-dist/routers/routeros.client');
  assert.equal(parseUptimeSeconds('1w2d3h4m5s'), 604800 + 2 * 86400 + 3 * 3600 + 4 * 60 + 5);
  assert.equal(parseUptimeSeconds('45m10s'), 45 * 60 + 10);
  assert.equal(parseUptimeSeconds('3d'), 3 * 86400);
  assert.equal(parseUptimeSeconds(undefined), null);
  assert.equal(parseUptimeSeconds('nonsense'), null);
});

test('client logs in plainly, reads rows and reports traps with the router own message', async () => {
  const mock = await startMockRouter({ mode: 'plain', password: 'secret123456' });
  process.env.HYPERFAMILY_ROUTEROS_PORT = String(mock.port);
  const { RouterOsConnection, RouterOsError } = require('../backend-dist/routers/routeros.client');
  try {
    const connection = await RouterOsConnection.open({ host: '127.0.0.1' });
    await connection.login('admin', 'secret123456');
    const resources = await connection.command('/system/resource/print');
    assert.equal(resources.length, 1);
    assert.equal(resources[0].version, '7.15.3');
    assert.equal(resources[0]['cpu-load'], '7');
    // Unknown command: the router's own message reaches the caller, without
    // any part of the credentials that were sent on this connection.
    await assert.rejects(
      () => connection.command('/system/nonsense'),
      (error) => error instanceof RouterOsError && /expected command name/.test(error.message),
    );
    connection.close();

    // A rejected password surfaces as an auth failure with a friendly sentence.
    const rejected = await RouterOsConnection.open({ host: '127.0.0.1' });
    await assert.rejects(
      () => rejected.login('admin', 'wrong-password'),
      (error) => error instanceof RouterOsError
        && error.kind === 'auth'
        && /rejected the stored username or password/.test(error.message)
        && !/wrong-password/.test(error.message),
    );
    rejected.close();
    assert.equal(mock.state.badLogins, 1);
  } finally {
    delete process.env.HYPERFAMILY_ROUTEROS_PORT;
    await mock.close();
  }
});

test('client answers the legacy MD5 challenge login', async () => {
  const mock = await startMockRouter({ mode: 'challenge', password: 'secret123456' });
  process.env.HYPERFAMILY_ROUTEROS_PORT = String(mock.port);
  const { RouterOsConnection } = require('../backend-dist/routers/routeros.client');
  try {
    const connection = await RouterOsConnection.open({ host: '127.0.0.1' });
    await connection.login('admin', 'secret123456');
    assert.equal(mock.state.challenges, 1);
    const identity = await connection.command('/system/identity/print');
    assert.equal(identity[0].name, 'core-router');
    connection.close();
  } finally {
    delete process.env.HYPERFAMILY_ROUTEROS_PORT;
    await mock.close();
  }
});

test('an unreachable router reports a network failure, not a crash', async () => {
  process.env.HYPERFAMILY_ROUTEROS_PORT = '1'; // nothing listens on port 1
  const { RouterOsConnection, RouterOsError } = require('../backend-dist/routers/routeros.client');
  try {
    await assert.rejects(
      () => RouterOsConnection.open({ host: '127.0.0.1', timeoutMs: 2_000 }),
      (error) => error instanceof RouterOsError && (error.kind === 'network' || error.kind === 'timeout'),
    );
  } finally {
    delete process.env.HYPERFAMILY_ROUTEROS_PORT;
  }
});

test('credentials are stored encrypted and only router devices may hold them', () => {
  const fixture = freshDatabase('credentials');
  try {
    const service = serviceOf(fixture.db);
    const saved = service.saveCredentials(fixture.routerId, 'admin', 'secret123456', fixture.actorId);
    assert.equal(saved.hasCredentials, true);
    const row = fixture.db.connection.prepare('SELECT * FROM router_credentials WHERE device_id = ?').get(fixture.routerId);
    assert.ok(row.password_ciphertext && row.password_ciphertext !== 'secret123456', 'password must not be stored plainly');
    assert.ok(!readFileSync(fixture.db.filePath, 'utf8').includes('secret123456'), 'plaintext must not appear in the database file');
    assert.equal(service.listSources().find((item) => item.deviceId === fixture.routerId).hasCredentials, true);

    // A switch is not a router: the API refuses to attach RouterOS credentials.
    assert.throws(
      () => service.saveCredentials(fixture.switchId, 'admin', 'secret123456', fixture.actorId),
      /Only router devices/,
    );
    // Bad usernames are rejected before anything is written.
    assert.throws(() => service.saveCredentials(fixture.routerId, 'bad user', 'x', fixture.actorId), /Username is not valid/);

    // Saving is audited; the audit row never carries the password.
    const audit = fixture.db.connection.prepare("SELECT details_json FROM audit_events WHERE action = 'router.credentials_saved'").get();
    assert.ok(audit, 'credential save must be audited');
    assert.ok(!audit.details_json.includes('secret123456'));

    service.clearCredentials(fixture.routerId, fixture.actorId);
    assert.equal(service.listSources().find((item) => item.deviceId === fixture.routerId).hasCredentials, false);
  } finally {
    fixture.cleanup();
  }
});

test('service reads identity, resources, addresses and interfaces from the mock router', async () => {
  const fixture = freshDatabase('reads');
  const mock = await startMockRouter({ mode: 'plain', password: 'secret123456' });
  process.env.HYPERFAMILY_ROUTEROS_PORT = String(mock.port);
  try {
    const service = serviceOf(fixture.db);
    service.saveCredentials(fixture.routerId, 'admin', 'secret123456', fixture.actorId, mock.port, false);
    const configured = service.listSources().find((item) => item.deviceId === fixture.routerId);
    assert.equal(configured.port, mock.port, 'the custom port is persisted per router');
    assert.equal(configured.secure, false);

    const info = await service.info(fixture.routerId);
    assert.equal(info.identity, 'core-router');
    assert.equal(info.boardName, 'hEX S');
    assert.equal(info.version, '7.15.3');
    assert.equal(info.uptimeSeconds, 604800 + 2 * 86400 + 3 * 3600 + 4 * 60 + 5);
    assert.equal(info.cpuLoadPercent, 7);
    assert.equal(info.freeMemoryBytes, 536870912);
    assert.equal(info.totalMemoryBytes, 1073741824);
    assert.equal(info.addresses.length, 2);
    assert.equal(info.addresses[0].address, '10.0.0.1/24');
    assert.equal(info.addresses[1].disabled, true);

    const interfaces = await service.interfaces(fixture.routerId);
    assert.equal(interfaces.interfaces.length, 3);
    assert.equal(interfaces.interfaces[0].name, 'ether1');
    assert.equal(interfaces.interfaces[0].status, 'up');
    assert.equal(interfaces.interfaces[1].status, 'down');
    assert.equal(interfaces.interfaces[2].status, 'up', 'legacy RouterOS R flags remain supported');
    assert.equal(interfaces.interfaces[0].macAddress, '4C:5E:0C:11:22:33');

    // Only login and print-class commands were sent on the wire: nothing on
    // any path of this service can change router configuration.
    const issued = mock.state.commands.filter((command) => command !== '/login');
    assert.ok(issued.length >= 3, 'the reads must have reached the router');
    assert.ok(issued.every((command) => command.endsWith('/print')), 'only print commands are allowed: ' + issued.join(', '));
  } finally {
    delete process.env.HYPERFAMILY_ROUTEROS_PORT;
    await mock.close();
    fixture.cleanup();
  }
});

test('a rejected stored password fails the read with an auth error and keeps the status usable', async () => {
  const fixture = freshDatabase('auth');
  const mock = await startMockRouter({ mode: 'plain', password: 'different-secret' });
  process.env.HYPERFAMILY_ROUTEROS_PORT = String(mock.port);
  try {
    const service = serviceOf(fixture.db);
    service.saveCredentials(fixture.routerId, 'admin', 'secret123456', fixture.actorId, mock.port, false);
    const test1 = await service.testCredentials(fixture.routerId);
    assert.equal(test1.ok, false);
    assert.equal(test1.errorKind, 'auth');
    assert.ok(!test1.error.includes('secret123456'), 'the error must not leak the password');

    await assert.rejects(() => service.info(fixture.routerId), /rejected the stored username or password/);

    // The untested-but-correct password passed explicitly still works.
    const test2 = await service.testCredentials(fixture.routerId, 'admin', 'different-secret');
    assert.equal(test2.ok, true);
    assert.equal(test2.version, '7.15.3');
  } finally {
    delete process.env.HYPERFAMILY_ROUTEROS_PORT;
    await mock.close();
    fixture.cleanup();
  }
});

test('a router with no stored credentials fails fast without opening a socket', async () => {
  const fixture = freshDatabase('nocreds');
  try {
    const service = serviceOf(fixture.db);
    await assert.rejects(() => service.info(fixture.routerId), /credentials are not configured/);
    const testResult = await service.testCredentials(fixture.routerId);
    assert.equal(testResult.ok, false);
    assert.equal(testResult.errorKind, 'auth');
    // Sources still list the router so the operator can configure it.
    const source = service.listSources().find((item) => item.deviceId === fixture.routerId);
    assert.equal(source.hasCredentials, false);
    assert.equal(source.host, '127.0.0.1');
  } finally {
    fixture.cleanup();
  }
});

'use strict';
/**
 * Switch ports: the BER codec, the SNMP client's failure classification, and the
 * manual/SNMP coexistence rules.
 *
 * The SNMP tests build and parse real BER packets instead of mocking the codec,
 * because the encoder is the part most likely to be subtly wrong (OID arc
 * packing, integer sign bytes, length forms) and a mock would hide exactly that.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const snmp = require('../backend-dist/snmp/snmp.client');

/* ---------------------------------------------------------------- helpers */

/** A tiny BER encoder used only to synthesise device replies in tests. */
function ber(tag, content) {
  const length = content.length;
  const header = length < 0x80 ? [length] : [0x81, length];
  return Buffer.from([tag, ...header, ...content]);
}
/** BER INTEGER: big-endian magnitude, with a 0x00 pad when the top bit is set. */
function int(value) {
  const bytes = [];
  let remaining = value;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining = Math.floor(remaining / 256);
  }
  if (bytes.length === 0) return ber(0x02, [0]);
  if (bytes[0] & 0x80) bytes.unshift(0);
  return ber(0x02, bytes);
}
const str = (value) => ber(0x04, Buffer.from(value, 'ascii'));
const oid = (dotted) => ber(0x06, oidContent(dotted));
function oidContent(dotted) {
  const arcs = dotted.split('.').map(Number);
  const bytes = [arcs[0] * 40 + arcs[1]];
  for (const arc of arcs.slice(2)) {
    if (arc < 128) bytes.push(arc);
    else bytes.push(0x80 | (arc >> 7), arc & 0x7f);
  }
  return Buffer.from(bytes);
}
/** Build a GET-RESPONSE for [oid, value] pairs. */
function response(requestId, pairs, { errorStatus = 0, errorIndex = 0 } = {}) {
  const varbinds = pairs.map(([dotted, value]) =>
    ber(0x30, Buffer.concat([oid(dotted), typeof value === 'number' ? int(value) : str(value)])),
  );
  const pdu = ber(
    0xa2,
    Buffer.concat([int(requestId), int(errorStatus), int(errorIndex), ber(0x30, Buffer.concat(varbinds))]),
  );
  return ber(0x30, Buffer.concat([int(1), str('public'), pdu]));
}

/* ------------------------------------------------------------------ codec */

test('the OID encoder folds the first two arcs and packs large sub-identifiers', () => {
  // 1.3.6.1.2.1.1.5.0 -> 43 06 01 02 01 01 05 00
  assert.equal(snmp.encodeOid('1.3.6.1.2.1.1.5.0').toString('hex'), '06082b06010201010500');
  // An arc above 127 must use the multi-byte form; a switch's interface table
  // uses these for high interface indices.
  const encoded = snmp.encodeOid('1.3.6.1.2.1.2.2.1.2.300');
  assert.equal(snmp.decodeOid(snmp.encodeOid('1.3.6.1.2.1.2.2.1.2.300').subarray(2)), '1.3.6.1.2.1.2.2.1.2.300');
  assert.ok(encoded.length > 0);
});

test('an OID round-trips exactly', () => {
  for (const dotted of ['1.3.6.1.2.1.1.1.0', '1.3.6.1.4.1.2011.2.23.1.1.1.0', '1.3.6.1.2.1.17.7.1.4.5.1.2.4094']) {
    const content = snmp.encodeOid(dotted).subarray(2);
    assert.equal(snmp.decodeOid(content), dotted);
  }
});

test('a GET-RESPONSE is decoded into typed values', () => {
  const packet = response(77, [
    ['1.3.6.1.2.1.1.5.0', 'core-sw-01'],
    ['1.3.6.1.2.1.2.2.1.8.3', 1],
  ]);
  const values = snmp.parseGetResponse(packet, 77);
  assert.equal(values.length, 2);
  assert.equal(values[0].oid, '1.3.6.1.2.1.1.5.0');
  assert.equal(values[0].value, 'core-sw-01');
  assert.equal(values[0].type, 'string');
  assert.equal(values[1].value, 1);
  assert.equal(values[1].type, 'integer');
});

test('a reply carrying a different request id is refused, not misattributed', () => {
  // One switch's answer must never be recorded against another device.
  const packet = response(1234, [['1.3.6.1.2.1.1.5.0', 'x']]);
  assert.throws(() => snmp.parseGetResponse(packet, 9999), /different request/);
});

test('an authorizationError and a noSuchName are reported as different failures', () => {
  assert.throws(
    () => snmp.parseGetResponse(response(5, [], { errorStatus: 16 }), 5),
    (error) => error instanceof snmp.SnmpError && error.kind === 'authorization',
  );
  assert.throws(
    () => snmp.parseGetResponse(response(5, [], { errorStatus: 2 }), 5),
    (error) => error instanceof snmp.SnmpError && /noSuchName/.test(error.message),
  );
});

test('a truncated or non-SNMP packet is rejected instead of parsed loosely', () => {
  assert.throws(() => snmp.parseGetResponse(Buffer.from([0x30, 0x7f, 0x01]), 1), snmp.SnmpError);
  assert.throws(() => snmp.parseGetResponse(Buffer.from('not snmp at all'), 1), snmp.SnmpError);
});

test('a very long string length uses the multi-byte length form', () => {
  // ifAlias can exceed 127 bytes on a long patch-panel label, which switches the
  // length field to its multi-byte form; a decoder that only reads one byte
  // truncates the value and silently corrupts every port name after it.
  const longName = 'x'.repeat(200);
  const varbind = Buffer.concat([
    ber(0x30, Buffer.concat([oid('1.3.6.1.2.1.31.1.1.1.18.1'), Buffer.concat([
      Buffer.from([0x04, 0x81, 200]), Buffer.from(longName, 'ascii'),
    ])])),
  ]);
  const packet = ber(0x30, Buffer.concat([
    int(1), str('public'),
    ber(0xa2, Buffer.concat([int(9), int(0), int(0), ber(0x30, varbind)])),
  ]));
  const values = snmp.parseGetResponse(packet, 9);
  assert.equal(values[0].value.length, 200);
});

/* ---------------------------------------------------------------- transport */
/* ---------------------------------------------------------------- transport */

test('a socket timeout is classified as a timeout, not a generic error', async () => {
  const transport = () => new Promise((_, reject) => {
    setTimeout(() => reject(new snmp.SnmpError('timeout', 'No SNMP reply within 10 ms.')), 10);
  });
  await assert.rejects(
    snmp.snmpGet(['1.3.6.1.2.1.1.5.0'], { host: '127.0.0.1', community: 'public', transport, timeoutMs: 10 }),
    (error) => error instanceof snmp.SnmpError && error.kind === 'timeout',
  );
});

test('the community string is validated before a packet is built', async () => {
  await assert.rejects(
    snmp.snmpGet(['1.3.6.1.2.1.1.5.0'], { host: '127.0.0.1', community: 'bad community!', timeoutMs: 5 }),
    /community string is not valid/,
  );
});

test('readTable skips a column the device does not expose but keeps the rest', async () => {
  // A noSuchName on one interface must not abandon the whole table: some firmware
  // exposes ifAlias for every port and dot1qPvid for only a few.
  const asked = [];
  const transport = async (request) => {
    const id = readRequestId(request);
    const index = readRequestedIndex(request);
    asked.push(index);
    if (index === 2) return response(id, [], { errorStatus: 2 });
    return response(id, [['1.3.6.1.2.1.2.2.1.8.' + index, 1]]);
  };
  const table = await snmp.readTable('1.3.6.1.2.1.2.2.1.8', [1, 2, 3], {
    host: '127.0.0.1', community: 'public', transport, timeoutMs: 50,
  });
  assert.equal(table.get(1), 1);
  assert.equal(table.has(2), false, 'a noSuchName column is skipped, not fatal');
  assert.equal(table.get(3), 1);
  assert.deepEqual(asked, [1, 2, 3]);
});

test('readTable stops at once when the community string is rejected', async () => {
  let calls = 0;
  const transport = async (request) => {
    calls += 1;
    return response(readRequestId(request), [], { errorStatus: 16 });
  };
  await assert.rejects(
    snmp.readTable('1.3.6.1.2.1.2.2.1.8', [1, 2, 3, 4], {
      host: '127.0.0.1', community: 'wrong', transport, timeoutMs: 50,
    }),
    (error) => error instanceof snmp.SnmpError && error.kind === 'authorization',
  );
  assert.equal(calls, 1, 'a bad community is not retried for every interface');
});

/** Read the trailing OID arc the client asked for, out of its own request. */
function readRequestedIndex(request) {
  // The request ends with: ... index, 05 00 (the NULL value). So the index is
  // the third byte from the end.
  return request[request.length - 3];
}

/** Read the request id back out of the client's own GET request packet. */
function readRequestId(request) {
  // message(30 len) version(02 01 01) community(04 len bytes) pdu(a0 len)
  // then requestId as a BER INTEGER of 1-4 content bytes.
  let offset = 2; // skip the outer 0x30 and its (one-byte) length
  offset += 3; // version: 02 01 01
  const communityLength = request[offset + 1];
  offset += 2 + communityLength; // 04 len <bytes>
  offset += 2; // pdu tag + length
  const idLength = request[offset + 1];
  let value = 0;
  for (let index = 0; index < idLength; index++) value = value * 256 + request[offset + 2 + index];
  return value;
}

/* ------------------------------------------------------- ports integration */

function freshDatabase() {
  const directory = mkdtempSync(join(tmpdir(), 'hyperfamily-ports-'));
  const previous = process.env.HYPERFAMILY_DATABASE_PATH;
  process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'hyperfamily-web.sqlite');
  process.env.HYPERFAMILY_MIGRATIONS_DIR = join(__dirname, '..', 'backend', 'db', 'migrations');
  const { DatabaseService } = require('../backend-dist/database/database.service');
  const db = new DatabaseService();
  db.onModuleInit();
  return {
    db,
    cleanup: () => {
      // Close before deleting: Windows refuses to unlink a file that is still
      // open ('EBUSY: resource busy or locked'), where Linux quietly allows it.
      // This suite passed locally and failed on the Windows runner for that
      // reason alone.
      try { db.onModuleDestroy(); } catch { /* already closed */ }
      if (previous === undefined) delete process.env.HYPERFAMILY_DATABASE_PATH;
      else process.env.HYPERFAMILY_DATABASE_PATH = previous;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          rmSync(directory, { recursive: true, force: true });
          return;
        } catch {
          // SQLite may still be releasing the handle; wait briefly and retry.
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        }
      }
    },
  };
}

const ACTOR = 'user-1';

function seedSwitch(db, { type = 'switch', ip = '10.0.0.9' } = {}) {
  const branchId = 'b1';
  const deviceId = 'd1';
  // audit_events.actor_user_id is a real foreign key: an audit write with an
  // unknown actor would fail the whole operation.
  db.connection.prepare("INSERT OR IGNORE INTO app_users(id,username,password_hash) VALUES(?,?,?)")
    .run(ACTOR, 'tester', 'x');
  db.connection.prepare("INSERT INTO branches(id,name,warehouse_id,manager_name,manager_phone,deputy_name,deputy_phone,link_1,link_2,link_3) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(branchId, 'Branch ' + Math.random().toString(36).slice(2, 8), 'W1', '', '', '', '', '', '', '');
  db.connection.prepare("INSERT INTO devices(id,branch_id,device_type,name,hostname,vendor,model,management_ip,mac_address,management_vlan,location,status,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(deviceId, branchId, type, 'Core switch', '', 'Generic', '', ip, '', null, '', 'unknown', '');
  return deviceId;
}

test('a port can be defined by hand and a duplicate number is refused', () => {
  const { db, cleanup } = freshDatabase();
  try {
    const { SwitchPortsService } = require('../backend-dist/snmp/switch-ports.service');
    const service = new SwitchPortsService(db);
    const deviceId = seedSwitch(db);
    const created = service.create(deviceId, { portNumber: 1, name: 'Uplink to router' }, ACTOR);
    assert.equal(created.port_number, 1);
    assert.equal(created.source, 'manual');
    assert.throws(
      () => service.create(deviceId, { portNumber: 1 }, ACTOR),
      /already exists/,
    );
    const updated = service.update(deviceId, created.id, { name: 'Uplink (fibre)' }, ACTOR);
    assert.equal(updated.name, 'Uplink (fibre)');
    assert.equal(service.list(deviceId).length, 1);
    service.remove(deviceId, created.id, ACTOR);
    assert.equal(service.list(deviceId).length, 0);
  } finally {
    cleanup();
  }
});

test('ports are refused for a device that is not a switch', () => {
  const { db, cleanup } = freshDatabase();
  try {
    const { SwitchPortsService } = require('../backend-dist/snmp/switch-ports.service');
    const service = new SwitchPortsService(db);
    const deviceId = seedSwitch(db, { type: 'router' });
    assert.throws(() => service.list(deviceId), /type Switch/);
    assert.throws(() => service.create(deviceId, { portNumber: 1 }, ACTOR), /type Switch/);
  } finally {
    cleanup();
  }
});

test('manual entries and SNMP entries coexist without either destroying the other', () => {
  const { db, cleanup } = freshDatabase();
  try {
    const { SwitchPortsService } = require('../backend-dist/snmp/switch-ports.service');
    const service = new SwitchPortsService(db);
    const deviceId = seedSwitch(db);
    // Port 1 is a hand-written patch note; port 2 was previously measured.
    service.create(deviceId, { portNumber: 1, name: 'Reception desk', details: 'blue cable' }, ACTOR);
    db.connection.prepare("INSERT INTO device_ports(id,device_id,port_number,name,status,details,source) VALUES('snp','..',2,'eth2','unknown','','snmp')".replace('..', deviceId)).run();

    // The switch now reports ports 1 and 2; port 2 is gone from the SNMP set.
    service.persist(deviceId, [
      { portNumber: 1, name: 'GigabitEthernet0/1', status: 'up', vlanId: 20, details: '1 Gb/s' },
      { portNumber: 3, name: 'GigabitEthernet0/3', status: 'down', vlanId: null, details: '' },
    ]);
    const ports = service.list(deviceId);
    const one = ports.find((port) => port.port_number === 1);
    assert.equal(one.source, 'manual', 'a manual row is never converted');
    assert.equal(one.name, 'Reception desk', 'a manual name is never overwritten');
    assert.equal(one.status, 'up', 'measured facts are refreshed on a manual row');
    assert.equal(one.vlan_id, 20);
    assert.equal(one.details, 'blue cable');
    assert.ok(!ports.some((port) => port.port_number === 2), 'an SNMP row the switch no longer reports is removed');
    assert.equal(ports.find((port) => port.port_number === 3).source, 'snmp');
  } finally {
    cleanup();
  }
});

test('a failed discovery writes nothing at all', async () => {
  const { db, cleanup } = freshDatabase();
  try {
    const { SwitchPortsService } = require('../backend-dist/snmp/switch-ports.service');
    const service = new SwitchPortsService(db);
    const deviceId = seedSwitch(db, { ip: '' });
    service.create(deviceId, { portNumber: 1, name: 'keep me' }, ACTOR);
    await assert.rejects(() => service.discover(deviceId, { community: 'public' }, ACTOR), /no management IP/);
    assert.equal(service.list(deviceId).length, 1);
    assert.equal(service.list(deviceId)[0].name, 'keep me');
  } finally {
    cleanup();
  }
});

test('discovery refuses a switch without an address or without a community', async () => {
  const { db, cleanup } = freshDatabase();
  try {
    const { SwitchPortsService } = require('../backend-dist/snmp/switch-ports.service');
    const service = new SwitchPortsService(db);
    const deviceId = seedSwitch(db);
    await assert.rejects(() => service.discover(deviceId, {}, ACTOR), /community string is required/);
    // A second device in a second branch.
    db.connection.prepare("INSERT INTO branches(id,name) VALUES('b2',?)").run('Branch ' + Math.random().toString(36).slice(2, 8));
    db.connection.prepare("INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES('d2','b2','switch','Second',?)").run('10.0.0.10');
    const badIp = 'd2';
    db.connection.prepare("UPDATE devices SET management_ip='not-an-ip' WHERE id=?").run(badIp);
    await assert.rejects(() => service.discover(badIp, { community: 'public' }, ACTOR), /not an IPv4/);
  } finally {
    cleanup();
  }
});

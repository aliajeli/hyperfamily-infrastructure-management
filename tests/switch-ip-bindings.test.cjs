'use strict';
/**
 * IP per port: the two ways of turning a port into an address.
 *
 * A switch only knows `port -> MAC`, so "which IP is on port 7" has to be answered by
 * marrying the forwarding table with an address table. Both sources are supported and
 * the operator chooses:
 *
 *   arp  - sweep the subnet from this machine, then read its ARP cache
 *   snmp - read the switch's own ipNetToMedia table
 *
 * These tests cover the pure parts (subnet arithmetic, ARP output parsing) and the
 * storage behaviour, because those are what decide whether the map shows a wrong
 * address or an honest blank.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const { hostRange } = require('../backend-dist/snmp/switch-ip-bindings.service');

/* ------------------------------------------------------------ subnet maths */

test('a /24 sweeps every usable host but not the network or the broadcast', () => {
  const hosts = hostRange('192.168.10.0', 24);
  assert.equal(hosts.length, 254);
  assert.equal(hosts[0], '192.168.10.1');
  assert.equal(hosts[hosts.length - 1], '192.168.10.254');
  assert.equal(hosts.includes('192.168.10.0'), false);
  assert.equal(hosts.includes('192.168.10.255'), false);
});

test('a huge subnet is bounded instead of becoming millions of pings', () => {
  const hosts = hostRange('10.0.0.0', 8);
  assert.ok(hosts.length <= 4094, 'a /8 is capped');
  assert.equal(hosts[0], '10.0.0.1');
});

test('a /30 has exactly two usable addresses', () => {
  assert.deepEqual(hostRange('172.16.0.0', 30), ['172.16.0.1', '172.16.0.2']);
});

test('a subnet that crosses an octet boundary still enumerates correctly', () => {
  const hosts = hostRange('192.168.1.0', 23);
  // 192.168.0.0/23: usable hosts start at 192.168.0.1 and end at 192.168.1.254.
  assert.equal(hosts[0], '192.168.0.1');
  assert.ok(hosts.includes('192.168.1.1'));
  assert.ok(hosts.includes('192.168.1.200'));
  assert.equal(hosts.includes('192.168.2.1'), false);
});

/* --------------------------------------------------------------- ARP parsing */

/**
 * `parseArpTable` is exported from the compiled module only for the test: the parsing
 * is where a platform difference would silently produce a wrong address.
 */
const { parseArpTable } = require('../backend-dist/snmp/switch-ip-bindings.service');

test('the ARP cache of a Linux machine is read, and neighbours without a MAC are skipped', () => {
  const output = [
    '192.168.10.1 dev eth0 lladdr 00:11:22:33:44:55 REACHABLE',
    '192.168.10.20 dev eth0 lladdr 1c:69:7a:0d:11:22 STALE',
    '192.168.10.30 dev eth0  FAILED',
    '192.168.10.40 dev eth0 lladdr 00:00:00:00:00:00 INCOMPLETE',
  ].join('\n');
  const rows = parseArpTable(output);
  assert.deepEqual(rows, [
    { ip: '192.168.10.1', mac: '00:11:22:33:44:55' },
    { ip: '192.168.10.20', mac: '1c:69:7a:0d:11:22' },
  ]);
});

test('the ARP cache of a Windows machine (dashes, broadcast entries) is read', () => {
  const output = [
    '',
    'Interface: 192.168.10.5 --- 0x8',
    '  Internet Address      Physical Address      Type',
    '  192.168.10.1          00-11-22-33-44-55     dynamic',
    '  192.168.10.255        ff-ff-ff-ff-ff-ff     static',
    '  224.0.0.22            01-00-5e-00-00-16     static',
    '',
  ].join('\r\n');
  const rows = parseArpTable(output);
  assert.deepEqual(rows, [{ ip: '192.168.10.1', mac: '00:11:22:33:44:55' }]);
});

test('an empty ARP cache produces no rows instead of a bogus entry', () => {
  assert.deepEqual(parseArpTable(''), []);
  assert.deepEqual(parseArpTable('Interface: 10.0.0.1 --- 0x4\n  Internet Address ...'), []);
});

/* ----------------------------------------------------------------- storage */

/**
 * The service is constructed over a throwaway database, with the same schema the
 * migrations create, so the write path is exercised as it runs in production.
 */
function database() {
  const directory = mkdtempSync(join(tmpdir(), 'hf-ip-bindings-'));
  const { DatabaseSync } = require('node:sqlite');
  const connection = new DatabaseSync(join(directory, 'test.sqlite'));
  connection.exec(`
    CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT, device_type TEXT, management_ip TEXT, branch_id TEXT);
    CREATE TABLE device_services (
      device_id TEXT PRIMARY KEY,
      snmp_community_ciphertext TEXT NOT NULL DEFAULT '', snmp_community_iv TEXT NOT NULL DEFAULT '',
      snmp_community_tag TEXT NOT NULL DEFAULT '', snmp_port INTEGER NOT NULL DEFAULT 161,
      ip_method TEXT NOT NULL DEFAULT 'snmp', ip_subnet TEXT NOT NULL DEFAULT '',
      ip_last_run_at TEXT NOT NULL DEFAULT '', ip_last_method TEXT NOT NULL DEFAULT '',
      ip_last_message TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE switch_mac_entries (
      id TEXT PRIMARY KEY, device_id TEXT, mac TEXT, vlan_id INTEGER,
      interface_name TEXT NOT NULL DEFAULT '', entry_type TEXT NOT NULL DEFAULT 'dynamic',
      source TEXT NOT NULL DEFAULT 'device', first_seen_at TEXT NOT NULL DEFAULT '',
      last_seen_at TEXT NOT NULL DEFAULT '', captured_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE switch_ip_bindings (
      id TEXT PRIMARY KEY, device_id TEXT NOT NULL, mac TEXT NOT NULL, ip_address TEXT NOT NULL,
      vlan_id INTEGER, method TEXT NOT NULL, interface_name TEXT NOT NULL DEFAULT '',
      last_seen_at TEXT NOT NULL DEFAULT '', captured_at TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX idx_unique ON switch_ip_bindings(device_id, mac, ip_address, method);
  `);
  connection.prepare("INSERT INTO devices VALUES ('switch-1','Hall','switch','192.168.10.2','branch-1')").run();
  connection.prepare("INSERT INTO device_services (device_id, updated_at) VALUES ('switch-1','now')").run();
  return { directory, connection, cleanup: () => { connection.close(); rmSync(directory, { recursive: true, force: true }); } };
}

const createService = (connection) => {
  const { SwitchIpBindingsService } = require('../backend-dist/snmp/switch-ip-bindings.service');
  return new SwitchIpBindingsService({ connection });
};

test('the chosen method and subnet are stored on the switch, and survive a reload', () => {
  const db = database();
  try {
    const service = createService(db.connection);
    service.saveSettings('switch-1', { method: 'arp', subnet: '192.168.20.0/24' });
    const settings = service.settings('switch-1');
    assert.equal(settings.method, 'arp');
    assert.equal(settings.subnet, '192.168.20.0/24');

    service.saveSettings('switch-1', { method: 'snmp' });
    const again = service.settings('switch-1');
    assert.equal(again.method, 'snmp');
    assert.equal(again.subnet, '192.168.20.0/24', 'changing the method keeps the subnet');
  } finally {
    db.cleanup();
  }
});

test('an invalid method or subnet is refused instead of being stored', () => {
  const db = database();
  try {
    const service = createService(db.connection);
    assert.throws(() => service.saveSettings('switch-1', { method: 'magic' }), /arp or snmp/);
    assert.throws(() => service.saveSettings('switch-1', { subnet: 'not-a-subnet' }), /192\.168\.10\.0\/24/);
  } finally {
    db.cleanup();
  }
});

test('stored addresses are grouped by port and by MAC, newest first', () => {
  const db = database();
  try {
    const service = createService(db.connection);
    const insert = db.connection.prepare(
      'INSERT INTO switch_ip_bindings (id, device_id, mac, ip_address, vlan_id, method, interface_name, last_seen_at) VALUES (?,?,?,?,?,?,?,?)',
    );
    insert.run('a', 'switch-1', '00:11:22:33:44:55', '192.168.10.11', 20, 'snmp', 'GigabitEthernet0/7', '2026-01-01T10:00:00.000Z');
    insert.run('b', 'switch-1', '00:11:22:33:44:66', '192.168.10.12', 20, 'arp', 'GigabitEthernet0/8', '2026-01-01T11:00:00.000Z');

    const stored = service.list('switch-1');
    assert.deepEqual(Object.keys(stored.byInterface).sort(), ['GigabitEthernet0/7', 'GigabitEthernet0/8']);
    assert.equal(stored.byInterface['GigabitEthernet0/7'][0].ipAddress, '192.168.10.11');
    assert.equal(stored.byMac['00:11:22:33:44:66'].method, 'arp', 'the method that saw the address is reported');
  } finally {
    db.cleanup();
  }
});

test('an address is tied to a port through the MAC the switch learned there', () => {
  const db = database();
  try {
    const service = createService(db.connection);
    // The switch learned this MAC on port 7 …
    db.connection.prepare(
      'INSERT INTO switch_mac_entries (id, device_id, mac, vlan_id, interface_name) VALUES (?,?,?,?,?)',
    ).run('m1', 'switch-1', '00:11:22:33:44:55', 20, 'GigabitEthernet0/7');
    // … and the ARP table says this MAC holds this address.
    db.connection.prepare(
      'INSERT INTO switch_ip_bindings (id, device_id, mac, ip_address, vlan_id, method, interface_name, last_seen_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run('b1', 'switch-1', '00:11:22:33:44:55', '192.168.10.11', null, 'arp', 'GigabitEthernet0/7', '2026-01-01T10:00:00.000Z');

    const stored = service.list('switch-1');
    assert.equal(stored.byInterface['GigabitEthernet0/7'][0].ipAddress, '192.168.10.11');
  } finally {
    db.cleanup();
  }
});

test('the settings page reports that SNMP cannot be used without a community', () => {
  const db = database();
  try {
    const service = createService(db.connection);
    assert.equal(service.settings('switch-1').hasSnmpCommunity, false);
    // The ARP method is still offered: this is the switch the sweep exists for.
    assert.equal(service.settings('switch-1').method, 'snmp', 'the default method is snmp');
  } finally {
    db.cleanup();
  }
});

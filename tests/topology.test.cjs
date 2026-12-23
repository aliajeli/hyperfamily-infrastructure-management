'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-topology-'));
process.env.HYPERFAMILY_DATABASE_PATH = path.join(directory, 'topology.sqlite');
process.env.HYPERFAMILY_MIGRATIONS_DIR = path.join(__dirname, '..', 'backend', 'db', 'migrations');

const { DatabaseService } = require('../backend-dist/database/database.service.js');
const { TopologyService } = require('../backend-dist/topology/topology.service.js');

let db;
let service;
let actorId;
let branchId;
let routerId;
let switchId;
let nvrId;

test.before(() => {
  db = new DatabaseService();
  db.onModuleInit();
  service = new TopologyService(db);
  actorId = randomUUID();
  branchId = randomUUID();
  routerId = randomUUID();
  switchId = randomUUID();
  nvrId = randomUUID();

  db.connection.prepare('INSERT INTO app_users (id, username, password_hash) VALUES (?, ?, ?)')
    .run(actorId, 'topology-admin', 'test-hash');
  db.connection.prepare('INSERT INTO branches (id, name, warehouse_id) VALUES (?, ?, ?)')
    .run(branchId, 'Topology Branch', 'WH-TOPO');
  const insertDevice = db.connection.prepare(
    'INSERT INTO devices (id, branch_id, device_type, name, management_ip, mac_address, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  insertDevice.run(routerId, branchId, 'router', 'Branch Router', '172.18.168.1', '00:11:22:33:44:01', 'online');
  insertDevice.run(switchId, branchId, 'switch', 'Core Switch', '172.18.168.10', '00:11:22:33:44:10', 'online');
  insertDevice.run(nvrId, branchId, 'nvr', 'Branch NVR', '172.18.168.20', '00:11:22:33:44:20', 'warning');
});

test.after(() => {
  db?.onModuleDestroy();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('topology read model groups persisted inventory, CDP/LLDP, VLAN, address and camera observations', () => {
  db.connection.prepare(`
    INSERT INTO switch_interfaces
      (id, device_id, interface_name, port_index, oper_status, vlan_id,
       neighbor_name, neighbor_port, neighbor_address, neighbor_protocol, observation_source, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), switchId, 'Gi1/0/48', 48, 'up', 7, 'Branch Router',
    'ether2', '172.18.168.1', 'CDP + LLDP', 'cli', '2026-12-23T12:00:00.000Z');

  db.connection.prepare(`
    INSERT INTO switch_ip_bindings
      (id, device_id, mac, ip_address, vlan_id, method, interface_name, last_seen_at, captured_at, source, label)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), switchId, '00:11:22:33:44:20', '172.18.168.20', 30, 'snmp',
    'Gi1/0/12', '2026-12-23T12:01:00.000Z', '2026-12-23T12:01:00.000Z', 'snmp', 'Branch NVR');

  db.connection.prepare(`
    INSERT INTO switch_mac_entries
      (id, device_id, mac, vlan_id, interface_name, entry_type, source, first_seen_at, last_seen_at, captured_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), switchId, '00:11:22:33:44:20', 30, 'Gi1/0/12', 'dynamic', 'device',
    '2026-12-23T11:00:00.000Z', '2026-12-23T12:01:00.000Z', '2026-12-23T12:01:00.000Z');

  db.connection.prepare(`
    INSERT INTO switch_vlans (id, device_id, vlan_id, name, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), switchId, 30, 'CCTV', 'active', '2026-12-23T12:01:00.000Z');

  db.connection.prepare(`
    INSERT INTO cameras (id, device_id, channel_id, name, ip, state, first_seen_at, last_checked_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), nvrId, '1', 'Entrance Camera', '172.18.168.61', 'online',
    '2026-12-23T10:00:00.000Z', '2026-12-23T12:00:00.000Z');

  db.connection.prepare(`
    INSERT INTO monitoring_checks (device_id, result, latency_ms, checked_at, detail)
    VALUES (?, 'reachable', 2, ?, 'ICMP echo reply received.')
  `).run(routerId, '2026-12-23T12:02:00.000Z');

  const result = service.getTopology();
  assert.equal(result.branches.length, 1);
  const branch = result.branches[0];
  assert.equal(branch.id, branchId);
  assert.equal(branch.devices.length, 3);
  assert.equal(branch.interfaces[0].neighborName, 'Branch Router');
  assert.equal(branch.interfaces[0].neighborProtocol, 'CDP + LLDP');
  assert.equal(branch.addresses[0].label, 'Branch NVR');
  assert.equal(branch.macEntries[0].interfaceName, 'Gi1/0/12');
  assert.equal(branch.vlans[0].name, 'CCTV');
  assert.equal(branch.cameras[0].name, 'Entrance Camera');
  assert.equal(branch.devices.find((item) => item.id === routerId).latencyMs, 2);
});

test('manual links are saved with source/target ports and audited', () => {
  const link = service.createLink({
    sourceDeviceId: routerId,
    targetDeviceId: switchId,
    sourceInterface: 'ether2',
    targetInterface: 'Gi1/0/48',
    linkKind: 'physical',
    medium: 'fiber',
    notes: 'Branch uplink confirmed by operator.',
  }, actorId);

  assert.equal(link.sourceDeviceId, routerId);
  assert.equal(link.targetDeviceId, switchId);
  assert.equal(link.sourceInterface, 'ether2');
  assert.equal(link.targetInterface, 'Gi1/0/48');
  assert.equal(link.medium, 'fiber');

  const stored = service.getTopology().branches[0].manualLinks;
  assert.ok(stored.some((item) => item.id === link.id));
  const audit = db.connection.prepare(
    'SELECT action, entity_type FROM audit_events WHERE entity_id = ?',
  ).get(link.id);
  assert.deepEqual(audit, { action: 'topology.link_created', entity_type: 'topology_link' });
});

test('manual links reject self-links, cross-branch links and duplicates', () => {
  assert.throws(() => service.createLink({
    sourceDeviceId: routerId, targetDeviceId: routerId,
  }, actorId), /cannot be connected to itself/i);

  const otherBranchId = randomUUID();
  const otherDeviceId = randomUUID();
  db.connection.prepare('INSERT INTO branches (id, name) VALUES (?, ?)').run(otherBranchId, 'Other Branch');
  db.connection.prepare('INSERT INTO devices (id, branch_id, device_type, name) VALUES (?, ?, ?, ?)')
    .run(otherDeviceId, otherBranchId, 'switch', 'Other Switch');

  assert.throws(() => service.createLink({
    sourceDeviceId: routerId, targetDeviceId: otherDeviceId,
  }, actorId), /same branch/i);

  const input = { sourceDeviceId: routerId, targetDeviceId: switchId, sourceInterface: '', targetInterface: '' };
  service.createLink(input, actorId);
  assert.throws(() => service.createLink({
    ...input, sourceDeviceId: switchId, targetDeviceId: routerId,
  }, actorId), /already recorded/i);
});

test('logical links require logical medium and deleting a link is audited', () => {
  assert.throws(() => service.createLink({
    sourceDeviceId: nvrId, targetDeviceId: switchId, linkKind: 'logical', medium: 'ethernet',
  }, actorId), /logical links must use the logical medium/i);

  const link = service.createLink({
    sourceDeviceId: nvrId, targetDeviceId: switchId, linkKind: 'logical', medium: 'logical',
  }, actorId);
  assert.deepEqual(service.deleteLink(link.id, actorId), { success: true });
  assert.equal(service.getTopology().branches[0].manualLinks.some((item) => item.id === link.id), false);
  assert.equal(
    db.connection.prepare('SELECT COUNT(*) AS count FROM audit_events WHERE entity_id = ? AND action = ?')
      .get(link.id, 'topology.link_deleted').count,
    1,
  );
});

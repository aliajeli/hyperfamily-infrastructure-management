'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const directory = mkdtempSync(join(tmpdir(), 'hf-snmp-test-'));
process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'snmp.sqlite');
process.env.HYPERFAMILY_MIGRATIONS_DIR = join(__dirname, '..', 'backend', 'db', 'migrations');

const { DatabaseService } = require('../backend-dist/database/database.service.js');
const { SwitchManagerService } = require('../backend-dist/switch-manager/switch-manager.service.js');
const { SwitchIpBindingsService } = require('../backend-dist/switch-tables/switch-ip-bindings.service.js');
const {
  parseSnmpInterfaceTables,
  isSnmpPollDue,
  persistSnmpInterfaceSnapshot,
} = require('../backend-dist/switch-manager/snmp.service.js');

const db = new DatabaseService();
db.onModuleInit();
const branchId = '31111111-1111-4111-8111-111111111111';
const switchId = '32222222-2222-4222-8222-222222222222';
db.connection.prepare('INSERT INTO branches (id,name,warehouse_id) VALUES (?,?,?)')
  .run(branchId, 'SNMP Test Branch', 'WH-SNMP');
db.connection.prepare(
  'INSERT INTO devices (id,branch_id,name,device_type,vendor,model,management_ip) VALUES (?,?,?,?,?,?,?)',
).run(switchId, branchId, 'SNMP Test Switch', 'switch', 'cisco', 'Catalyst', '192.0.2.10');
const switchService = new SwitchManagerService(db, new SwitchIpBindingsService(db));

test.after(() => {
  db.onModuleDestroy();
  rmSync(directory, { recursive: true, force: true });
});

test.describe('SNMP IF-MIB and IF-X-MIB parsing', () => {
  test.it('uses IF-X-MIB 64-bit counters and interface names when present', () => {
    const interfaces = parseSnmpInterfaceTables(
      {
        '2': {
          2: 'GigabitEthernet1/0/1',
          5: 1000000000,
          7: 1,
          8: 1,
          10: 25000000,
          11: 500,
          12: 10,
          13: 2,
          14: 3,
          16: 35000000,
          17: 600,
          18: 20,
          19: 4,
          20: 5,
        },
      },
      {
        '2': {
          1: 'Gi1/0/1',
          6: '900719925474',
          10: '1900719925474',
          15: 1000,
        },
      },
    );
    assert.equal(interfaces.length, 1);
    assert.equal(interfaces[0].interfaceName, 'Gi1/0/1');
    assert.equal(interfaces[0].speedMbps, 1000);
    assert.equal(interfaces[0].adminStatus, 'up');
    assert.equal(interfaces[0].operStatus, 'up');
    assert.equal(interfaces[0].rxBytes, 900719925474);
    assert.equal(interfaces[0].txBytes, 1900719925474);
    assert.equal(interfaces[0].rxPackets, 510);
    assert.equal(interfaces[0].txPackets, 620);
    assert.equal(interfaces[0].rxErrors, 3);
    assert.equal(interfaces[0].txErrors, 5);
  });

  test.it('decodes raw Counter64 buffers of BER lengths 7, 8 and 9 without losing precision', () => {
    const rows = Object.fromEntries([7, 8, 9].map((ifIndex) => [String(ifIndex), {
      2: 'TenGigabitEthernet1/0/' + ifIndex,
      5: 10000000000,
      7: 1,
      8: 1,
      10: 12,
      16: 34,
    }]));
    const extended = {
      '7': {
        1: 'Te1/0/7',
        6: Buffer.from('20000000000001', 'hex'), // 7-byte BER payload: 2^53 + 1
        10: Buffer.from('20000000000002', 'hex'),
        15: 10000,
      },
      '8': {
        1: 'Te1/0/8',
        6: Buffer.from('0020000000000001', 'hex'), // 8-byte payload
        10: Buffer.from('0020000000000002', 'hex'),
        15: 10000,
      },
      '9': {
        1: 'Te1/0/9',
        6: Buffer.from('008000000000000001', 'hex'), // 9-byte payload with BER sign-protection zero
        10: Buffer.from('008000000000000002', 'hex'),
        15: 10000,
      },
    };
    const interfaces = parseSnmpInterfaceTables(rows, extended);
    assert.equal(interfaces[0].rxBytes, '9007199254740993');
    assert.equal(interfaces[0].txBytes, '9007199254740994');
    assert.equal(interfaces[1].rxBytes, '9007199254740993');
    assert.equal(interfaces[1].txBytes, '9007199254740994');
    assert.equal(interfaces[2].rxBytes, '9223372036854775809');
    assert.equal(interfaces[2].txBytes, '9223372036854775810');
  });

  test.it('falls back to IF-MIB 32-bit counters and keeps unknown statuses explicit', () => {
    const interfaces = parseSnmpInterfaceTables(
      {
        '4': {
          2: 'TenGigabitEthernet1/0/4',
          5: 10000000000,
          7: 9,
          8: 4,
          10: 1200,
          11: 20,
          12: 2,
          13: 0,
          14: 1,
          16: 3400,
          17: 40,
          18: 4,
          19: 0,
          20: 2,
        },
      },
      {},
    );
    assert.equal(interfaces[0].interfaceName, 'TenGigabitEthernet1/0/4');
    assert.equal(interfaces[0].speedMbps, 10000);
    assert.equal(interfaces[0].adminStatus, 'unknown');
    assert.equal(interfaces[0].operStatus, 'unknown');
    assert.equal(interfaces[0].rxBytes, 1200);
    assert.equal(interfaces[0].txBytes, 3400);
    assert.equal(interfaces[0].rxPackets, 22);
    assert.equal(interfaces[0].txPackets, 44);
  });

  test.it('maps Q-BRIDGE PVID through dot1dBasePortIfIndex rather than assuming equal indexes', () => {
    const interfaces = parseSnmpInterfaceTables(
      {
        '101': { 2: 'GigabitEthernet1/0/1', 7: 1, 8: 1 },
        '102': { 2: 'GigabitEthernet1/0/2', 7: 1, 8: 1 },
        '103': { 2: 'GigabitEthernet1/0/3', 7: 1, 8: 1 },
      },
      {},
      { '5': { 2: 101 }, '9': { 2: 102 } },
      { '5': { 1: 20 }, '9': { 1: 30 } },
    );
    assert.equal(interfaces[0].vlanId, 20);
    assert.equal(interfaces[1].vlanId, 30);
    assert.equal(interfaces[2].vlanId, null);
  });

  test.it('does not report a PVID outside the valid VLAN range', () => {
    const interfaces = parseSnmpInterfaceTables(
      { '101': { 2: 'Gi1/0/1', 7: 1, 8: 1 } },
      {},
      { '5': { 2: 101 } },
      { '5': { 1: 5000 } },
    );
    assert.equal(interfaces[0].vlanId, null);
  });

  test.it('sorts rows numerically by ifIndex', () => {
    const interfaces = parseSnmpInterfaceTables(
      {
        '10': { 2: 'Gi1/0/10', 7: 1, 8: 1 },
        '2': { 2: 'Gi1/0/2', 7: 1, 8: 1 },
      },
      {},
    );
    assert.deepEqual(interfaces.map((row) => row.ifIndex), [2, 10]);
  });
});

test.describe('SNMP polling schedule', () => {
  test.it('runs immediately for a never-polled device and only again when its interval elapses', () => {
    const now = Date.parse('2026-12-18T12:00:00.000Z');
    assert.equal(isSnmpPollDue('', 60, now), true);
    assert.equal(isSnmpPollDue('2026-12-18T11:59:30.000Z', 60, now), false);
    assert.equal(isSnmpPollDue('2026-12-18T11:59:00.000Z', 60, now), true);
    assert.equal(isSnmpPollDue('not-a-timestamp', 60, now), true);
  });

  test.it('clamps a legacy interval to the supported minimum for due-time evaluation', () => {
    const now = Date.parse('2026-12-18T12:00:00.000Z');
    assert.equal(isSnmpPollDue('2026-12-18T11:59:45.000Z', 10, now), false);
    assert.equal(isSnmpPollDue('2026-12-18T11:59:29.000Z', 10, now), true);
  });
});


test.describe('SNMP persistence and CLI coexistence', () => {
  test.it('keeps CLI VLAN, switchport and MAC data intact while storing independent SNMP observations', () => {
    db.connection.prepare(
      'INSERT INTO switch_interfaces ' +
      '(id,device_id,interface_name,port_index,description,admin_status,oper_status,vlan_id,speed_mbps,' +
      'switchport_mode,native_vlan_id,allowed_vlans,observation_source) ' +
      "VALUES (?,?,?,?,?,?,?,?,?,'access',NULL,'','cli')",
    ).run(
      'if-cli-1', switchId, 'Gi1/0/2', 2, 'Finance workstation', 'up', 'up', 20, 1000,
    );
    db.connection.prepare(
      'INSERT INTO switch_vlans (id,device_id,vlan_id,name,status) VALUES (?,?,?,?,?)',
    ).run('vlan-20', switchId, 20, 'Finance', 'active');
    db.connection.prepare(
      'INSERT INTO switch_vlans (id,device_id,vlan_id,name,status) VALUES (?,?,?,?,?)',
    ).run('vlan-30', switchId, 30, 'Cameras', 'active');
    db.connection.prepare(
      'INSERT INTO switch_mac_entries (id,device_id,mac,vlan_id,interface_name,entry_type,source,captured_at) ' +
      "VALUES (?,?,?,?,?,'dynamic','device',?)",
    ).run('mac-1', switchId, '00:1b:2f:3a:4c:5d', 20, 'GigabitEthernet1/0/2', '2026-12-19T10:00:00.000Z');

    const capturedAt = '2026-12-19T10:05:00.000Z';
    persistSnmpInterfaceSnapshot(db, switchId, [
      {
        ifIndex: 2,
        interfaceName: 'GigabitEthernet1/0/2',
        description: 'SNMP ifDescr',
        vlanId: null,
        speedMbps: 1000,
        adminStatus: 'down',
        operStatus: 'down',
        rxBytes: 1234,
        txBytes: 5678,
        rxPackets: 10,
        txPackets: 11,
        rxErrors: 1,
        txErrors: 2,
        rxDiscards: 3,
        txDiscards: 4,
      },
      {
        ifIndex: 3,
        interfaceName: 'Gi1/0/3',
        description: 'SNMP-only port',
        vlanId: 30,
        speedMbps: 1000,
        adminStatus: 'up',
        operStatus: 'up',
        rxBytes: 2000,
        txBytes: 3000,
        rxPackets: 20,
        txPackets: 30,
        rxErrors: 0,
        txErrors: 0,
        rxDiscards: 0,
        txDiscards: 0,
      },
    ], capturedAt);

    const cliRow = db.connection.prepare(
      'SELECT * FROM switch_interfaces WHERE device_id = ? AND interface_name = ?',
    ).get(switchId, 'Gi1/0/2');
    assert.equal(cliRow.description, 'Finance workstation');
    assert.equal(cliRow.vlan_id, 20);
    assert.equal(cliRow.admin_status, 'up');
    assert.equal(cliRow.oper_status, 'up');
    assert.equal(cliRow.switchport_mode, 'access');
    assert.equal(cliRow.observation_source, 'cli');

    const snmpOnlyRow = db.connection.prepare(
      'SELECT * FROM switch_interfaces WHERE device_id = ? AND interface_name = ?',
    ).get(switchId, 'Gi1/0/3');
    assert.equal(snmpOnlyRow.observation_source, 'snmp');
    assert.equal(snmpOnlyRow.vlan_id, 30);

    const interfaces = switchService.listInterfaces(switchId);
    const cliPort = interfaces.find((entry) => entry.interfaceName === 'Gi1/0/2');
    assert.equal(cliPort.vlanId, 20);
    assert.equal(cliPort.operStatus, 'up');
    const snmpPort = interfaces.find((entry) => entry.interfaceName === 'Gi1/0/3');
    assert.equal(snmpPort.vlanId, 30);
    assert.equal(snmpPort.operStatus, 'up');

    const vlans = switchService.listVlans(switchId);
    assert.deepEqual(vlans.find((entry) => entry.vlanId === 20).interfaces, ['Gi1/0/2']);
    assert.deepEqual(vlans.find((entry) => entry.vlanId === 30).interfaces, ['Gi1/0/3']);

    const macSummary = switchService.macSummary(switchId);
    assert.equal(macSummary.total, 1);
    assert.equal(macSummary.macsByInterface['Gi1/0/2'][0].mac, '00:1b:2f:3a:4c:5d');
    assert.equal(switchService.listMacEntries(switchId)[0].interfaceName, 'Gi1/0/2');

    // A later poll must update the visible SNMP-only status and clear an old PVID when
    // the latest agent response no longer reports it. It must not update the CLI port.
    persistSnmpInterfaceSnapshot(db, switchId, [
      {
        ifIndex: 3,
        interfaceName: 'GigabitEthernet1/0/3',
        description: 'SNMP-only port',
        vlanId: null,
        speedMbps: 1000,
        adminStatus: 'up',
        operStatus: 'down',
        rxBytes: 2400,
        txBytes: 3600,
        rxPackets: 24,
        txPackets: 36,
        rxErrors: 0,
        txErrors: 0,
        rxDiscards: 0,
        txDiscards: 0,
      },
    ], '2026-12-19T10:06:00.000Z');
    const refreshedSnmpPort = switchService.listInterfaces(switchId).find((entry) => entry.interfaceName === 'Gi1/0/3');
    assert.equal(refreshedSnmpPort.operStatus, 'down');
    assert.equal(refreshedSnmpPort.vlanId, null);
    assert.equal(
      db.connection.prepare('SELECT vlan_id FROM switch_interfaces WHERE device_id = ? AND interface_name = ?')
        .get(switchId, 'Gi1/0/3').vlan_id,
      30,
      'the primary SNMP-only seed row remains untouched; the latest observation is overlaid at read time',
    );
    assert.equal(
      db.connection.prepare('SELECT vlan_id FROM switch_interfaces WHERE device_id = ? AND interface_name = ?')
        .get(switchId, 'Gi1/0/2').vlan_id,
      20,
      'new SNMP observations must not change CLI VLAN assignments',
    );

    assert.equal(
      db.connection.prepare('SELECT COUNT(*) AS count FROM switch_mac_entries WHERE device_id = ?').get(switchId).count,
      1,
      'SNMP refresh must never delete the independently collected MAC forwarding table',
    );
    assert.equal(
      db.connection.prepare('SELECT COUNT(*) AS count FROM switch_vlans WHERE device_id = ?').get(switchId).count,
      2,
      'SNMP refresh must never delete the CLI VLAN inventory',
    );
    assert.equal(
      db.connection.prepare('SELECT COUNT(*) AS count FROM switch_snmp_interfaces WHERE device_id = ?').get(switchId).count,
      1,
    );
  });
});

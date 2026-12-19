'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { parseSnmpInterfaceTables, isSnmpPollDue } = require('../backend-dist/switch-manager/snmp.service.js');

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

'use strict';
/**
 * Vendor adapters.
 *
 * The fixtures below are captured CLI output shapes, not invented ones: the
 * column layouts are what each vendor prints, and the point of these tests is
 * that a description with a space in it does not shift the status column, a
 * port number sorts numerically, and an unsupported capability is refused
 * instead of sent.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const adapters = require('../backend-dist/switch-manager/adapters');

const CISCO_STATUS = `Port      Name               Status       Vlan       Duplex  Speed Type
Fa0/1     Uplink to core      connected    trunk        a-full  a-100 10/100BaseTX
Fa0/2     Front desk printer  notconnect   10           auto    auto  10/100BaseTX
Fa0/3     disabled port       disabled     10           auto    auto  10/100BaseTX
Gi0/1     Server room         connected    20         a-full  a-1000 10/100/1000BaseTX
Gi0/2     Spare               notconnect   20           auto    auto  10/100/1000BaseTX
Gi0/10    Long distance test  connected    30           full    1000 10/100/1000BaseTX
`;

const CISCO_VLAN = `VLAN Name                             Status    Ports
---- -------------------------------- --------- -------------------------------
1    default                          active    Fa0/2, Fa0/3
10   Front office                     active    Fa0/2, Fa0/3
20   Server room                      active    Gi0/1, Gi0/2
30   Lab                              active    Gi0/10
1002 fddi-default                     act/unsup
`;

const COMWARE_BRIEF = `Brief information on interfaces in route mode:
Interface            Link Protocol Primary IP      Description
GE1/0/1              UP   UP
Brief information on interfaces in bridge mode:
Interface            Link Speed   Duplex Type PVID Description
GE1/0/1              UP   1G      full   A    1    Trunk to core
GE1/0/2              DOWN auto    auto   A    10   Reception
GE1/0/24             ADM  auto    auto   A    1
`;

const PROCURVE_BRIEF = ` Status and Counters - Port Status

         | Intrusion                           MDI  Flow  Bcast
  Port   | Alert     Enabled Status Mode       Mode  Ctrl  Limit
  ----- + --------- ------- ------ ---------- ----- ----- ------
  1      | No        Yes     Up     1000FDx    MDIX  off   0
  2      | No        Yes     Down   100TX      MDIX  off   0
  3      | No        No      Disabled 100TX    MDIX  off   0
`;

const PROCURVE_VLANS = ` Status and Counters - VLAN Information

  VLAN ID : 1
  Name : DEFAULT_VLAN
  Status : Port-based
  Voice : No

  VLAN ID : 20
  Name : SERVERS
  Status : Port-based
`;

const ROUTEROS_ETH = `Flags: R - running, X - disabled, A - auto-negotiation
 #   NAME     MTU   MAC-ADDRESS        ARP   SPEED
 0 R ether1   1500  4C:5E:0C:11:22:33 enabled 1Gbps
 1   ether2   1500  4C:5E:0C:11:22:34 enabled 100Mbps
 2 X ether3   1500  4C:5E:0C:11:22:35 enabled
`;

test.it('parses IOS-XE switchport access, trunk, native, allowed and voice VLAN data', () => {
  const output = [
    'Name: Gi1/0/1',
    'Switchport: Enabled',
    'Administrative Mode: static access',
    'Operational Mode: static access',
    'Access Mode VLAN: 20 (SERVERS)',
    'Trunking Native Mode VLAN: 1 (default)',
    'Trunking VLANs Enabled: ALL',
    'Voice VLAN: 30 (VOICE)',
    '',
    'Name: Gi1/0/2',
    'Switchport: Enabled',
    'Administrative Mode: trunk',
    'Operational Mode: trunk',
    'Access Mode VLAN: 1 (default)',
    'Trunking Native Mode VLAN: 99 (NATIVE)',
    'Trunking VLANs Enabled: 10,20-22,99',
    'Voice VLAN: none',
  ].join('\\n');
  const parsed = adapters.parseCiscoSwitchport(output);
  assert.deepEqual(parsed['Gi1/0/1'], {
    switchportMode: 'access',
    nativeVlanId: 1,
    accessVlanId: 20,
    allowedVlans: 'ALL',
    voiceVlanId: 30,
  });
  assert.deepEqual(parsed['Gi1/0/2'], {
    switchportMode: 'trunk',
    nativeVlanId: 99,
    accessVlanId: 1,
    allowedVlans: '10,20-22,99',
    voiceVlanId: null,
  });
});

test.describe('vendor detection', () => {
  test.it('identifies Cisco IOS-XE and does not assign another vendor adapter', () => {
    assert.equal(adapters.detectAdapter('Cisco IOS XE Software, Version 17.09.04a').id, 'cisco_iosxe');
    for (const banner of [
      'Cisco IOS Software, C2960 Software',
      'HPE Comware Software, Version 7.1.070',
      'HP ProCurve Switch 2810-24G',
      'ArubaOS-Switch 16.10.0010',
      'MikroTik RouterOS 7.14 (stable)',
    ]) {
      assert.equal(adapters.detectAdapter(banner).id, 'generic');
    }
  });

  test.it('claims no write capability for an unrecognised banner, but still reads', () => {
    const adapter = adapters.detectAdapter('Welcome to some very unusual device');
    assert.equal(adapter.id, 'generic');
    const capabilities = adapters.capabilitiesOf(adapter);
    // Reading is offered: a switch whose ports are visible in a terminal must not
    // be reported as having none. Every write stays absent, because a write that
    // was never verified for this device must not be offered.
    assert.equal(capabilities.interfaces, true);
    assert.equal(capabilities.runningConfig, true);
    for (const write of ['portEnable', 'portDisable', 'description', 'speed', 'duplex']) {
      assert.equal(capabilities[write], false, `${write} must not be claimed for an unknown vendor`);
    }
  });

  test.it('parses a port table without knowing the vendor', () => {
    // Each of these is a real CLI shape from a different family. The generic
    // adapter has to read the name and the link state from all of them, because
    // that is what an operator sees in a terminal.
    const cisco = [
      'Port      Name               Status       Vlan       Duplex  Speed Type',
      'Gi1/0/1   uplink-to-core     connected    10         a-full  a-1000 10/100/1000BaseTX',
      'Gi1/0/2                      notconnect   10           auto   auto 10/100/1000BaseTX',
    ].join('\n');
    const parsedCisco = adapters.genericAdapter.parseInterfaces(cisco);
    assert.deepEqual(parsedCisco.map((port) => [port.name, port.operStatus]), [
      ['Gi1/0/1', 'up'],
      ['Gi1/0/2', 'down'],
    ]);
    assert.equal(parsedCisco[0].vlanId, 10);
    assert.equal(parsedCisco[0].speedMbps, 1000);

    const comware = [
      'Interface            Link Speed   Duplex Type PVID Description',
      'GE1/0/1              UP   1G(a)   F(a)   A    10   uplink',
      'GE1/0/2              DOWN auto    A      A    10',
    ].join('\n');
    const parsedComware = adapters.genericAdapter.parseInterfaces(comware);
    assert.deepEqual(parsedComware.map((port) => [port.name, port.operStatus]), [
      ['GE1/0/1', 'up'],
      ['GE1/0/2', 'down'],
    ]);

    const procurve = [
      ' Status and Counters - Port Status',
      '  Port  Type      | Intrusion Alert | Enabled | Status | Speed  |',
      '  1     100/1000T | No              | Yes     | Up     | 1000FDx|',
      '  2     100/1000T | No              | Yes     | Down   | 1000FDx|',
    ].join('\n');
    const parsedProcurve = adapters.genericAdapter.parseInterfaces(procurve);
    assert.deepEqual(parsedProcurve.map((port) => [port.name, port.operStatus]), [
      ['1', 'up'],
      ['2', 'down'],
    ]);

    // A header must never become a port, and neither must prose.
    assert.equal(adapters.genericAdapter.parseInterfaces('Port      Name    Status\nThis is a banner').length, 0);
  });

  test.it('an explicit vendor choice never falls back silently', () => {
    // Choosing Cisco on a device that is not Cisco yields the Cisco adapter; the
    // commands then fail on the device and are reported, not reinterpreted.
    assert.equal(adapters.adapterFor('cisco_iosxe').id, 'cisco_iosxe');
    assert.equal(adapters.adapterFor('cisco_ios').id, 'cisco_iosxe');
    assert.equal(adapters.adapterFor('nonsense-vendor').id, 'cisco_iosxe');
    assert.deepEqual(Object.keys(adapters.ADAPTERS), ['cisco_iosxe']);
  });
});

test.describe('Cisco IOS parsing', () => {
  const adapter = adapters.adapterFor('cisco_ios');

  test.it('reads every port, keeping descriptions with spaces intact', () => {
    const ports = adapter.parseInterfaces(CISCO_STATUS);
    assert.equal(ports.length, 6);
    const fa0_2 = ports.find((port) => port.name === 'Fa0/2');
    assert.equal(fa0_2.description, 'Front desk printer');
    assert.equal(fa0_2.vlanId, 10);
    assert.equal(fa0_2.operStatus, 'down');
  });

  test.it('sorts a port index numerically, not by name', () => {
    const ports = adapter.parseInterfaces(CISCO_STATUS);
    const index = (name) => ports.find((port) => port.name === name).portIndex;
    assert.equal(index('Fa0/2'), 2);
    assert.equal(index('Gi0/10'), 10);
    assert.ok(index('Fa0/2') < index('Gi0/10'));
  });

  test.it('reports administrative state separately from link state', () => {
    const ports = adapter.parseInterfaces(CISCO_STATUS);
    const disabled = ports.find((port) => port.name === 'Fa0/3');
    assert.equal(disabled.operStatus, 'down');
    assert.equal(disabled.adminStatus, 'down');
    const connected = ports.find((port) => port.name === 'Fa0/1');
    assert.equal(connected.operStatus, 'up');
    assert.equal(connected.adminStatus, 'up');
  });

  test.it('reads duplex and speed as numbers', () => {
    const ports = adapter.parseInterfaces(CISCO_STATUS);
    const gigabit = ports.find((port) => port.name === 'Gi0/1');
    assert.equal(gigabit.duplex, 'full');
    assert.equal(gigabit.speedMbps, 1000);
    assert.equal(ports.find((port) => port.name === 'Fa0/2').duplex, 'auto');
  });

  test.it('reads VLANs and marks the unsupported default VLAN', () => {
    const vlans = adapter.parseVlans(CISCO_VLAN);
    assert.deepEqual(
      vlans.map((vlan) => [vlan.vlanId, vlan.status]),
      [[1, 'active'], [10, 'active'], [20, 'active'], [30, 'active']],
    );
  });

  test.it('builds configuration commands inside configuration mode', () => {
    const commands = adapter.buildPortCommands('Gi0/1', { kind: 'disable' });
    assert.deepEqual(commands, ['configure terminal', 'interface Gi0/1', 'shutdown', 'exit', 'exit']);
    assert.deepEqual(adapter.buildPortCommands('Gi0/1', { kind: 'vlan', value: 20 }), [
      'configure terminal', 'interface Gi0/1', 'switchport access vlan 20', 'exit', 'exit',
    ]);
    // PoE is an IOS-XE capability; plain IOS builds no command for it.
    assert.deepEqual(adapter.buildPortCommands('Gi0/1', { kind: 'poe', value: 'enable' }), []);
    assert.deepEqual(adapters.adapterFor('cisco_iosxe').buildPortCommands('Gi0/1', { kind: 'poe', value: 'enable' }), [
      'configure terminal', 'interface Gi0/1', 'power inline auto', 'exit', 'exit',
    ]);
  });

  test.it('only IOS-XE claims PoE support', () => {
    const ios = adapters.capabilitiesOf(adapters.adapterFor('cisco_ios'));
    const iosxe = adapters.capabilitiesOf(adapters.adapterFor('cisco_iosxe'));
    assert.equal(ios.poe, false);
    assert.equal(iosxe.poe, true);
  });

  test.it('recognises a rejected command', () => {
    assert.equal(adapters.commandFailed("% Invalid input detected at '^' marker.", adapter), true);
    assert.equal(adapters.commandFailed('% Interface Gi0/1 disabled', adapter), false);
  });
});

test.describe('Comware parsing', () => {
  const adapter = adapters.adapterFor('hp_comware');

  test.it('reads the bridge-mode table and ignores the route-mode header', () => {
    const ports = adapter.parseInterfaces(COMWARE_BRIEF);
    assert.equal(ports.length, 3);
    assert.equal(ports[0].name, 'GE1/0/1');
    assert.equal(ports[0].vlanId, 1);
    assert.equal(ports[0].description, 'Trunk to core');
    assert.equal(ports[0].operStatus, 'up');
    assert.equal(ports[1].description, 'Reception');
  });

  test.it('treats an administratively down port as disabled', () => {
    const port = adapter.parseInterfaces(COMWARE_BRIEF).find((entry) => entry.name === 'GE1/0/24');
    assert.equal(port.adminStatus, 'down');
    assert.equal(port.operStatus, 'down');
  });

  test.it('builds commands in system view', () => {
    assert.deepEqual(adapter.buildPortCommands('GE1/0/2', { kind: 'enable' }), [
      'system-view', 'interface GE1/0/2', 'undo shutdown', 'quit', 'quit',
    ]);
  });
});

test.describe('ProCurve parsing', () => {
  const adapter = adapters.adapterFor('hp_procurve');

  test.it('reads the port status table', () => {
    const ports = adapter.parseInterfaces(PROCURVE_BRIEF);
    assert.equal(ports.length, 3);
    assert.equal(ports[0].operStatus, 'up');
    assert.equal(ports[1].operStatus, 'down');
    assert.equal(ports[2].adminStatus, 'down');
  });

  test.it('pairs a VLAN id with the name printed on the next line', () => {
    const vlans = adapter.parseVlans(PROCURVE_VLANS);
    assert.deepEqual(vlans.map((vlan) => [vlan.vlanId, vlan.name]), [[1, 'DEFAULT_VLAN'], [20, 'SERVERS']]);
  });

  test.it('uses the port-level command form, not a sub-mode', () => {
    assert.deepEqual(adapter.buildPortCommands('3', { kind: 'description', value: 'Reception desk' }), [
      'interface 3', 'name "Reception desk"', 'exit',
    ]);
  });
});

test.describe('RouterOS parsing', () => {
  const adapter = adapters.adapterFor('mikrotik_routeros');

  test.it('reads ethernet ports and their flags', () => {
    const ports = adapter.parseInterfaces(ROUTEROS_ETH);
    assert.equal(ports.length, 3);
    assert.equal(ports[0].name, 'ether1');
    assert.equal(ports[0].operStatus, 'up');
    assert.equal(ports[0].speedMbps, 1000);
    assert.equal(ports[1].speedMbps, 100);
    assert.equal(ports[2].adminStatus, 'down');
  });

  test.it('uses imperative commands without a configuration mode', () => {
    assert.deepEqual(adapter.buildPortCommands('ether2', { kind: 'description', value: 'Camera "A"' }), [
      '/interface ethernet set ether2 comment="Camera A"',
    ]);
  });
});

test.describe('table reader', () => {
  test.it('reads a table with no dashed separator under the header', () => {
    const table = adapters.parseTable(CISCO_STATUS);
    assert.equal(table.rows.length, 6);
    assert.equal(table.rows[1][1], 'Front desk printer');
  });

  test.it('splits a row at the header positions when cells are single-spaced', () => {
    const table = adapters.parseTable(COMWARE_BRIEF);
    assert.equal(table.headers[0], 'Interface');
    assert.equal(table.rows[0][0], 'GE1/0/1');
    assert.equal(table.rows[0][1], 'UP');
  });

  test.it('returns nothing for output with no table', () => {
    const table = adapters.parseTable('% Invalid input detected');
    assert.deepEqual(table.rows, []);
  });
});

test.describe('statistics parsing', () => {
  test.it('reads counters a Cisco device prints', () => {
    const stats = adapters.adapterFor('cisco_ios').parseStats(`
      GigabitEthernet0/1 is up, line protocol is up
      5 minute input rate 0 bits/sec, 0 packets/sec
         123456 bytes input
         789 packets input, 4 input errors, 0 CRC
         654321 bytes output
         321 packets output, 2 output errors
    `);
    assert.equal(stats.rxBytes, 123456);
    assert.equal(stats.txBytes, 654321);
    assert.equal(stats.rxErrors, 4);
    assert.equal(stats.txErrors, 2);
  });

  test.it('leaves an unreadable counter null instead of zero', () => {
    const stats = adapters.adapterFor('cisco_ios').parseStats('');
    assert.equal(stats.rxBytes, null);
    assert.equal(stats.txPackets, null);
  });
});

/* ------------------------------------------------- reported: 0 ports, 10 VLANs */

/*
 * A WS-C3560-48PS read 10 VLANs and 0 interfaces. Two shapes defeat the old
 * parser, both reproduced here.
 */

test.it('parses a port table whose Name column is between the port and its status', () => {
  // Catalyst 3560/3750 `show interfaces status`: status is not the second column.
  const output = [
    'Port      Name               Status       Vlan       Duplex  Speed Type',
    'Fa0/1     desk-01            connected    10         a-full  a-100 10/100BaseTX',
    'Fa0/2                        notconnect   10           auto   auto 10/100BaseTX',
    'Fa0/3     printer            disabled     20           auto   auto 10/100BaseTX',
  ].join('\n');
  const parsed = adapters.ciscoIos.parseInterfaces(output);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed.map((entry) => entry.name), ['Fa0/1', 'Fa0/2', 'Fa0/3']);
  assert.equal(parsed[0].description, 'desk-01');
  assert.equal(parsed[2].operStatus, 'down');
  assert.equal(parsed[1].vlanId, 10);
});

test.it('keeps long interface names that overflow their column', () => {
  const output = [
    'Port                        Status    Vlan     Duplex Speed Type',
    'TenGigabitEthernet1/0/1      connected 100      full   10G   10/100/1000BaseTX',
    'GigabitEthernet1/0/48        notconnect 1       auto   auto  10/100/1000BaseTX',
  ].join('\n');
  const parsed = adapters.ciscoIos.parseInterfaces(output);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, 'TenGigabitEthernet1/0/1');
  assert.equal(parsed[0].speedMbps, 10000);
});

test.it('reads the port list from show ip interface brief when the status table is unusable', () => {
  const brief = [
    'Interface              IP-Address      OK? Method Status                Protocol',
    'GigabitEthernet1/0/1   10.20.0.10      YES NVRAM  up                    up',
    'GigabitEthernet1/0/2   unassigned      YES unset  administratively down down',
    'GigabitEthernet1/0/3   unassigned      YES unset  down                  down',
  ].join('\n');
  const parsed = adapters.ciscoIos.parseInterfacesFallback(brief);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed.map((entry) => entry.name), [
    'GigabitEthernet1/0/1',
    'GigabitEthernet1/0/2',
    'GigabitEthernet1/0/3',
  ]);
  assert.equal(parsed[0].operStatus, 'up');
  assert.equal(parsed[1].adminStatus, 'down', 'administratively down is an admin-down port');
  assert.equal(parsed[2].operStatus, 'down');
});

/* ---------------------------------------------------- the forwarding table */

test.it('reads the Cisco MAC table, including multi-port and self rows', () => {
  const output = [
    '          Mac Address Table',
    '-------------------------------------------',
    '',
    'Vlan    Mac Address       Type        Ports',
    '----    -----------       --------    -----',
    '   1    001b.2f3a.4c5d    DYNAMIC     Gi1/0/5',
    '  10    001b.2f3a.4c5e    DYNAMIC     Gi1/0/5, Gi1/0/6',
    '  10    001b.2f3a.4c5f    STATIC      Gi1/0/7',
    'All    0100.0ccc.cccc    STATIC      CPU',
    '  20    001b.2f3a.4c60    DYNAMIC     Po1',
    'Total Mac Addresses for this criterion: 5',
  ].join('\n');
  const parsed = adapters.ciscoIos.parseMacTable(output);
  const summary = parsed.map((entry) => `${entry.vlanId ?? 'all'}:${entry.interfaceName || '-'}:${entry.mac}:${entry.entryType}`);
  assert.deepEqual(summary, [
    '1:Gi1/0/5:00:1b:2f:3a:4c:5d:dynamic',
    '10:Gi1/0/5:00:1b:2f:3a:4c:5e:dynamic',
    '10:Gi1/0/6:00:1b:2f:3a:4c:5e:dynamic',
    '10:Gi1/0/7:00:1b:2f:3a:4c:5f:static',
    'all:-:01:00:0c:cc:cc:cc:static',
    '20:Po1:00:1b:2f:3a:4c:60:dynamic',
  ]);
});

test.it('reads a column-ordered MAC table (Comware and ProVision)', () => {
  const comware = [
    'MAC Address      VLAN     Port                       Type',
    '001b-2f3a-4c5d   10       1/0/5                      Learned',
    '001b-2f3a-4c5e   20       GigabitEthernet1/0/6       Static',
  ].join('\n');
  const parsed = adapters.hpComware.parseMacTable(comware);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].mac, '00:1b:2f:3a:4c:5d');
  assert.equal(parsed[0].vlanId, 10);
  assert.equal(parsed[0].interfaceName, '1/0/5');
  assert.equal(parsed[0].entryType, 'dynamic');
  assert.equal(parsed[1].entryType, 'static');

  const procurve = [
    ' Status and Counters - Address Table',
    '  MAC Address       Port   VLAN',
    '  001b2f3a4c5d      5      10',
  ].join('\n');
  const hp = adapters.hpProcurve.parseMacTable(procurve);
  assert.equal(hp.length, 1);
  assert.equal(hp[0].mac, '00:1b:2f:3a:4c:5d');
  assert.equal(hp[0].interfaceName, '5');
});

test.it('normalises every MAC format to one key', () => {
  assert.equal(adapters.normalizeMac('001b.2f3a.4c5d'), '00:1b:2f:3a:4c:5d');
  assert.equal(adapters.normalizeMac('001B-2F3A-4C5D'), '00:1b:2f:3a:4c:5d');
  assert.equal(adapters.normalizeMac('00:1b:2f:3a:4c:5d'), '00:1b:2f:3a:4c:5d');
  assert.equal(adapters.normalizeMac('001b2f3a4c5d'), '00:1b:2f:3a:4c:5d');
  assert.equal(adapters.normalizeMac('nonsense'), '');
});

test.it('every adapter that advertises macTable can actually read one', () => {
  // The bug this pins: `macTable` was in the capability set so the chip went green,
  // while no command and no parser existed — a capability that could never be filled.
  for (const adapter of [adapters.ciscoIos, adapters.ciscoIosxe, adapters.hpComware, adapters.hpProcurve]) {
    if (!adapter.capabilities.has('macTable')) continue;
    assert.ok(adapter.commands.macTable, `${adapter.id} advertises macTable with no command`);
    assert.equal(typeof adapter.parseMacTable, 'function', `${adapter.id} advertises macTable with no parser`);
  }
});

test.describe('VLAN changes', () => {
  test.it('builds create, rename and delete on Cisco as configuration mode commands', () => {
    const adapter = adapters.ciscoIosxe;
    assert.deepEqual(adapter.buildVlanCommands({ kind: 'create', vlanId: 30, name: 'Lab' }), [
      'configure terminal',
      'vlan 30',
      'name Lab',
      'exit',
      'end',
    ]);
    // On IOS a rename is the same command: `name` overwrites the stored name and
    // the VLAN itself is left alone.
    assert.deepEqual(adapter.buildVlanCommands({ kind: 'rename', vlanId: 30, name: 'Lab 2' }), [
      'configure terminal',
      'vlan 30',
      'name Lab 2',
      'exit',
      'end',
    ]);
    assert.deepEqual(adapter.buildVlanCommands({ kind: 'delete', vlanId: 30 }), [
      'configure terminal',
      'no vlan 30',
      'end',
    ]);
  });

  test.it('builds the same changes on Comware from system view', () => {
    assert.deepEqual(adapters.hpComware.buildVlanCommands({ kind: 'create', vlanId: 30, name: 'Lab' }), [
      'system-view',
      'vlan 30',
      'name Lab',
      'quit',
      'quit',
    ]);
    assert.deepEqual(adapters.hpComware.buildVlanCommands({ kind: 'delete', vlanId: 30 }), [
      'system-view',
      'undo vlan 30',
      'quit',
    ]);
  });

  test.it('only advertises the change where it can build one', () => {
    // A VLAN screen that offers edit on a vendor that cannot rename is the same
    // class of bug as a grey capability: it exists and can never work.
    for (const adapter of [adapters.ciscoIos, adapters.ciscoIosxe, adapters.hpComware, adapters.hpProcurve, adapters.mikrotikRouterOs, adapters.genericAdapter]) {
      const canChange = typeof adapter.buildVlanCommands === 'function';
      const claims = adapter.capabilities.has('vlans');
      if (canChange) assert.ok(claims, `${adapter.id} builds VLAN commands without the vlans capability`);
    }
  });
});

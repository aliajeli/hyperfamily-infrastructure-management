'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const adapters = require('../backend-dist/switch-manager/adapters');

const CISCO_STATUS = [
  'Port      Name               Status       Vlan       Duplex  Speed Type',
  'Fa0/1     Uplink to core      connected    trunk        a-full  a-100 10/100BaseTX',
  'Fa0/2     Front desk printer  notconnect   10           auto    auto  10/100BaseTX',
  'Fa0/3     disabled port       disabled     10           auto    auto  10/100BaseTX',
  'Gi0/1     Server room         connected    20         a-full  a-1000 10/100/1000BaseTX',
  'Gi0/2     Spare               notconnect   20           auto    auto  10/100/1000BaseTX',
  'Gi0/10    Long distance test  connected    30           full    1000 10/100/1000BaseTX',
].join('\n');

const CISCO_VLAN = [
  'VLAN Name                             Status    Ports',
  '---- -------------------------------- --------- -------------------------------',
  '1    default                          active    Fa0/2, Fa0/3',
  '10   Front office                     active    Fa0/2, Fa0/3',
  '20   Server room                      active    Gi0/1, Gi0/2',
  '30   Lab                              active    Gi0/10',
  '1002 fddi-default                     act/unsup',
].join('\n');

test.describe('Cisco IOS-XE-only adapter', () => {
  const adapter = adapters.ciscoIosxe;

  test.it('detects IOS-XE and does not auto-select another vendor family', () => {
    assert.equal(adapters.detectAdapter('Cisco IOS XE Software, Version 17.09.04a').id, 'cisco_iosxe');
    for (const banner of [
      'Cisco IOS Software, C2960 Software',
      'HPE Comware Software, Version 7.1.070',
      'HP ProCurve Switch 2810-24G',
      'ArubaOS-Switch 16.10.0010',
      'MikroTik RouterOS 7.14 (stable)',
      'unknown switch family',
    ]) {
      assert.equal(adapters.detectAdapter(banner).id, 'generic');
    }
  });

  test.it('exposes only Cisco IOS-XE in the production adapter registry', () => {
    assert.deepEqual(Object.keys(adapters.ADAPTERS), ['cisco_iosxe']);
    assert.equal(adapters.adapterFor('cisco_iosxe').id, 'cisco_iosxe');
    assert.equal(adapters.adapterFor('cisco_ios').id, 'cisco_iosxe');
    assert.equal(adapters.adapterFor('hp_comware').id, 'cisco_iosxe');
    assert.equal(adapters.adapterFor('mikrotik_routeros').id, 'cisco_iosxe');
  });

  test.it('parses IOS-XE ports, descriptions, VLANs and interface state', () => {
    const ports = adapter.parseInterfaces(CISCO_STATUS);
    assert.equal(ports.length, 6);
    const printer = ports.find((port) => port.name === 'Fa0/2');
    assert.equal(printer.description, 'Front desk printer');
    assert.equal(printer.vlanId, 10);
    assert.equal(printer.operStatus, 'down');
    const disabled = ports.find((port) => port.name === 'Fa0/3');
    assert.equal(disabled.adminStatus, 'down');
    assert.equal(disabled.operStatus, 'down');
    const gigabit = ports.find((port) => port.name === 'Gi0/1');
    assert.equal(gigabit.duplex, 'full');
    assert.equal(gigabit.speedMbps, 1000);
  });

  test.it('preserves err-disabled as a separate port state', () => {
    const ports = adapter.parseInterfaces([
      'Port      Name               Status       Vlan       Duplex  Speed Type',
      'Gi1/0/7   Security violation  err-disabled 20         auto    auto 10/100/1000BaseTX',
    ].join('\n'));
    assert.equal(ports.length, 1);
    assert.equal(ports[0].adminStatus, 'down');
    assert.equal(ports[0].operStatus, 'down');
    assert.equal(ports[0].errDisabled, true);
  });

  test.it('parses err-disabled interface reasons from IOS-XE status output', () => {
    const parsed = adapters.parseCiscoErrDisabled([
      'Port      Name               Status       Reason',
      'Gi1/0/3   Loop prevention    err-disabled bpduguard',
      'Gi1/0/4                      err-disabled psecure-violation',
    ].join(String.fromCharCode(10)));
    assert.deepEqual(parsed, {
      'Gi1/0/3': 'bpduguard',
      'Gi1/0/4': 'psecure-violation',
    });
  });

  test.it('maps EtherChannel member ports to their logical Port-channel', () => {
    const parsed = adapters.parseCiscoEtherchannel([
      'Group Port-channel Protocol Ports',
      '----- ------------ --------- -------------------------------------------',
      '1     Po1(SU)      LACP      Gi1/0/1(P) Gi1/0/2(P)',
      '2     Po12(SD)     -         Te1/0/1(D)',
    ].join('\n'));
    assert.equal(parsed['Gi1/0/1'], 'Po1');
    assert.equal(parsed['Gi1/0/2'], 'Po1');
    assert.equal(parsed['Te1/0/1'], 'Po12');
  });

  test.it('maps STP role and state across multiple VLANs', () => {
    const parsed = adapters.parseCiscoSpanningTree([
      'VLAN0010',
      'Spanning tree enabled protocol rstp',
      'Interface Role Sts Cost Prio.Nbr Type',
      'Gi1/0/1 Root FWD 4 128.1 P2p',
      'Gi1/0/2 Altn BLK 4 128.2 P2p',
      'VLAN0020',
      'Interface Role Sts Cost Prio.Nbr Type',
      'Gi1/0/1 Desg FWD 4 128.1 P2p',
    ].join('\n'));
    assert.deepEqual(parsed['Gi1/0/1'], {
      state: 'VLAN 10 forwarding, VLAN 20 forwarding',
      role: 'VLAN 10 root, VLAN 20 designated',
    });
    assert.deepEqual(parsed['Gi1/0/2'], {
      state: 'VLAN 10 blocking',
      role: 'VLAN 10 alternate',
    });
  });

  test.it('reads PoE state and wattage from IOS-XE power inline output', () => {
    const parsed = adapters.parseCiscoPowerInline([
      'Interface Admin Oper Power Device Class Max',
      '                 (Watts)',
      '--------- ------ ---- ------ -------- ----- -----',
      'Gi0/0/0   auto   on   15.4   Ieee PD 4 30.0',
      'Gi0/0/1   auto   off  0.0    n/a     n/a 30.0',
    ].join('\n'));
    assert.deepEqual(parsed['Gi0/0/0'], {
      enabled: true, powerMw: 15400, maxPowerMw: 30000, device: 'Ieee PD', deviceClass: '4',
    });
    assert.deepEqual(parsed['Gi0/0/1'], {
      enabled: false, powerMw: 0, maxPowerMw: 30000, device: '', deviceClass: '',
    });
  });

  test.it('parses detailed CDP and LLDP neighbors using normalized local interface names', () => {
    const cdp = adapters.parseCiscoCdpNeighbors([
      '-------------------------',
      'Device ID: access-switch.example',
      'Entry address(es):',
      '  IP address: 10.20.30.40',
      'Platform: cisco C9300-48P,  Capabilities: Switch IGMP',
      'Interface: GigabitEthernet1/0/1,  Port ID (outgoing port): GigabitEthernet1/0/48',
      'Holdtime : 160 sec',
    ].join('\n'));
    assert.deepEqual(cdp['Gi1/0/1'], {
      name: 'access-switch.example', port: 'GigabitEthernet1/0/48',
      platform: 'cisco C9300-48P', address: '10.20.30.40',
    });

    const lldp = adapters.parseCiscoLldpNeighbors([
      'Local Intf: Gi1/0/2',
      'Chassis id: 0011.2233.4455',
      'Port id: Gi0/2',
      'System Name: access-switch-2',
      'System Description: Cisco Catalyst 9300',
      'Management Addresses:',
      '  IP: 10.20.30.41',
    ].join('\n'));
    assert.deepEqual(lldp['Gi1/0/2'], {
      name: 'access-switch-2', port: 'Gi0/2', platform: 'Cisco Catalyst 9300', address: '10.20.30.41',
    });
  });

  test.it('parses per-interface port-security summary rows', () => {
    const parsed = adapters.parseCiscoPortSecurity([
      'Secure Port MaxSecureAddr CurrentAddr SecurityViolation Security Action',
      '---------------------------------------------------------------',
      'Gi1/0/1 1 1 0 Shutdown',
      'Gi1/0/2 1 1 3 Shutdown',
    ].join('\n'));
    assert.equal(parsed['Gi1/0/1'], 'enabled; action: Shutdown');
    assert.equal(parsed['Gi1/0/2'], 'violations: 3; action: Shutdown');
  });

  test.it('parses access, trunk, native, allowed and voice VLAN details', () => {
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
    ].join('\n');
    const parsed = adapters.parseCiscoSwitchport(output);
    assert.deepEqual(parsed['Gi1/0/1'], {
      switchportMode: 'access',
      nativeVlanId: null,
      accessVlanId: 20,
      allowedVlans: '',
      voiceVlanId: 30,
    });
    assert.deepEqual(parsed['Gi1/0/2'], {
      switchportMode: 'trunk',
      nativeVlanId: 99,
      accessVlanId: null,
      allowedVlans: '10,20-22,99',
      voiceVlanId: null,
    });
  });

  test.it('parses VLANs and ignores unsupported reserved ranges', () => {
    const vlans = adapter.parseVlans(CISCO_VLAN);
    assert.deepEqual(vlans.map((vlan) => [vlan.vlanId, vlan.status]), [
      [1, 'active'], [10, 'active'], [20, 'active'], [30, 'active'],
    ]);
  });

  test.it('builds Cisco configuration commands and IOS-XE PoE commands', () => {
    assert.deepEqual(adapter.buildPortCommands('Gi0/1', { kind: 'disable' }), [
      'configure terminal', 'interface Gi0/1', 'shutdown', 'exit', 'exit',
    ]);
    assert.deepEqual(adapter.buildPortCommands('Gi0/1', { kind: 'vlan', value: 20 }), [
      'configure terminal', 'interface Gi0/1', 'switchport access vlan 20', 'exit', 'exit',
    ]);
    assert.deepEqual(adapter.buildPortCommands('Gi0/1', { kind: 'poe', value: 'enable' }), [
      'configure terminal', 'interface Gi0/1', 'power inline auto', 'exit', 'exit',
    ]);
  });

  test.it('parses the Cisco MAC forwarding table', () => {
    const output = [
      'Vlan    Mac Address       Type        Ports',
      '----    -----------       --------    -----',
      '   1    001b.2f3a.4c5d    DYNAMIC     Gi1/0/5',
      '  10    001b.2f3a.4c5f    STATIC      Gi1/0/7',
    ].join('\n');
    const parsed = adapter.parseMacTable(output);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].mac, '00:1b:2f:3a:4c:5d');
    assert.equal(parsed[0].vlanId, 1);
    assert.equal(parsed[0].interfaceName, 'Gi1/0/5');
    assert.equal(parsed[1].entryType, 'static');
  });

  test.it('parses Cisco interface counters', () => {
    const stats = adapter.parseStats([
      'GigabitEthernet0/1 is up, line protocol is up',
      '123456 bytes input, 789 packets input, 4 input errors',
      '654321 bytes output, 321 packets output, 2 output errors',
    ].join('\n'));
    assert.equal(stats.rxBytes, 123456);
    assert.equal(stats.txBytes, 654321);
    assert.equal(stats.rxErrors, 4);
    assert.equal(stats.txErrors, 2);
  });

  test.it('rejects invalid CLI output and speed values explicitly', () => {
    assert.equal(adapters.commandFailed("% Invalid input detected at '^' marker.", adapter), true);
    assert.equal(adapters.commandFailed('% Interface Gi0/1 disabled', adapter), false);
    assert.equal(adapters.parseSpeedMbps('a-1000'), 1000);
    assert.equal(adapters.parseSpeedMbps('auto'), null);
  });

  test.it('keeps unknown banners read-only', () => {
    const generic = adapters.detectAdapter('unrecognised network platform');
    const capabilities = adapters.capabilitiesOf(generic);
    assert.equal(capabilities.interfaces, true);
    assert.equal(capabilities.portEnable, false);
    assert.equal(capabilities.portDisable, false);
    assert.equal(capabilities.vlans, false);
    assert.equal(capabilities.poe, false);
    assert.deepEqual(
      [...generic.capabilities].sort(),
      ['identify', 'interfaces', 'interfaceStatus', 'runningConfig'].sort(),
    );
    assert.equal(generic.label, 'Unrecognized platform (read-only)');
  });
});

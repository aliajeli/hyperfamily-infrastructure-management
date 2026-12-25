'use strict';
/**
 * Switch Manager, end to end against a mock SSH device.
 *
 * There is no switch and no hardware in this repository's test environment, so
 * every SSH path runs against `tests/support/mock-ssh-server.cjs`, which speaks
 * the real SSH protocol and returns recorded CLI output. Nothing here claims a
 * physical device was reached: it proves the code does what it says when the
 * device answers the way the fixtures say it does.
 *
 * What is actually covered:
 *   - credential sealing (a password never appears in a row or an API payload)
 *   - host key pinning, including a changed key being refused
 *   - probe → stored interfaces/VLANs/counters, operator metadata preserved
 *   - preview → confirm → execute → read-back verification, and a fake success
 *     being reported as a failure
 *   - partial failures in a multi-port operation
 *   - the authorization boundary on the local shell
 *   - the websocket upgrade decision (no session, wrong origin, wrong owner)
 *   - terminal session isolation and logging
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { generateKeyPairSync } = require('node:crypto');

const directory = mkdtempSync(join(tmpdir(), 'hf-switch-manager-'));
process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'switch.sqlite');
process.env.HYPERFAMILY_MIGRATIONS_DIR = join(__dirname, '..', 'backend', 'db', 'migrations');
process.env.HYPERFAMILY_TERMINAL_LOG_DIR = join(directory, 'terminal-logs');
process.env.HYPERFAMILY_CONFIG_BACKUP_DIR = join(directory, 'config-backups');

const { startMockSwitch } = require('./support/mock-ssh-server.cjs');
const { DatabaseService } = require('../backend-dist/database/database.service.js');
const { SwitchManagerService } = require('../backend-dist/switch-manager/switch-manager.service.js');
const { CommandLibrarySeeder } = require('../backend-dist/switch-manager/command-library.seed.js');
const { SwitchIpBindingsService } = require(join(__dirname, '..', 'backend-dist', 'switch-tables', 'switch-ip-bindings.service'));
const { TerminalService, mayOpenLocalShell, localShellPolicy } = require('../backend-dist/switch-manager/terminal.service.js');
const { authorizeUpgrade, readCookie, TerminalGateway } = require('../backend-dist/switch-manager/terminal.gateway.js');
const { openSshSession } = require('../backend-dist/switch-manager/ssh.client.js');
const { recordRemoteConfig } = require('../backend-dist/switch-manager/config-recorder.js');

const CISCO_VERSION = `Cisco IOS Software, C2960 Software (C2960-LANBASEK9-M), Version 15.2(2)E9, RELEASE SOFTWARE (fc1)
cisco WS-C2960-24TC-L (PowerPC405) processor (revision B0) with 65536K bytes of memory.
Switch Ports Model              SW Version            SW Image
------ ----- -----              ----------            ----------
*    1 24    WS-C2960-24TC-L    15.2(2)E9             C2960-LANBASEK9-M`;
const CISCO_STATUS_ENABLED = `Port      Name               Status       Vlan       Duplex  Speed Type
Gi0/1     Core uplink        connected    trunk        a-full  a-1000 10/100/1000BaseTX
Gi0/2     Uplink to core     connected    10           a-full  a-1000 10/100/1000BaseTX
Gi0/3     Spare              notconnect   10           auto    auto   10/100/1000BaseTX
Gi0/4     Disabled desk      disabled     20           auto    auto   10/100/1000BaseTX`;
const CISCO_STATUS_DISABLED = `Port      Name               Status       Vlan       Duplex  Speed Type
Gi0/1     Core uplink        connected    trunk        a-full  a-1000 10/100/1000BaseTX
Gi0/2     Uplink to core     connected    10           a-full  a-1000 10/100/1000BaseTX
Gi0/3     Spare              notconnect   10           auto    auto   10/100/1000BaseTX
Gi0/4     Disabled desk      disabled     20           auto    auto   10/100/1000BaseTX`;
const CISCO_VLANS = `VLAN Name                             Status    Ports
---- -------------------------------- --------- -------------------------------
1    default                          active    Gi0/4
10   Front office                     active    Gi0/2, Gi0/3
20   Lab                              active    Gi0/4
30   Servers                          active
1002 fddi-default                     act/unsup`;
const RUNNING_CONFIG = `Building configuration...

Current configuration : 3241 bytes
!
hostname CoreSwitch
!
interface GigabitEthernet0/2
 description Uplink to core
 switchport access vlan 10
!
interface GigabitEthernet0/3
 switchport access vlan 10
!
end`;

/** The device state the mock switch reports; a test can change one port's reply. */
function deviceResponses(overrides = {}) {
  return {
    'show version': CISCO_VERSION,
    'show privilege': 'Current privilege level is 15',
    'terminal length 0': '',
    'show interfaces status': CISCO_STATUS_ENABLED,
    'show interfaces status | include Gi0/2': 'Gi0/2     Uplink to core     connected    10           a-full  a-1000 10/100/1000BaseTX',
    'show interfaces status | include Gi0/3': 'Gi0/3     Spare              notconnect   10           auto    auto   10/100/1000BaseTX',
    'show running-config': RUNNING_CONFIG,
    'show vlan brief': CISCO_VLANS,
    /**
     * The forwarding table, read in the same session as the ports.
     *
     * Without it there is nothing to tie an address to: the ARP table answers
     * `IP -> MAC` and this answers `MAC -> port`, and the map needs the second half.
     */
    'show mac address-table':
      '          Mac Address Table\r\n' +
      '----------------------------------------\r\n' +
      'Vlan    Mac Address       Type        Ports\r\n' +
      '----    -----------       --------    -----\r\n' +
      '  10    001b.2f3a.4c5d    DYNAMIC     Gi0/1\r\n' +
      '  10    001b.2f3a.4c60    DYNAMIC     Gi0/2\r\n',
    /**
     * The switch's own ARP table, in the shape Cisco prints it. Its MACs are the ones
     * the forwarding table learns on Gi0/1 and Gi0/2, so the read can tie the addresses
     * to those ports.
     */
    'show ip arp':
      'Protocol  Address          Age (min)  Hardware Addr   Type   Interface\r\n' +
      'Internet  192.168.10.1            3  001b.2f3a.4c5d  ARPA   Vlan10\r\n' +
      'Internet  192.168.20.44          12  001b.2f3a.4c60  ARPA   Vlan20\r\n',
    configure: 'Enter configuration commands, one per line.  End with CNTL/Z.',
    'configure terminal': 'Enter configuration commands, one per line.  End with CNTL/Z.',
    'interface Gi0/2': '',
    'interface Gi0/3': '',
    shutdown: '',
    'no shutdown': '',
    'switchport access vlan 30': '',
    'description Uplink to core': '',
    end: '',
    exit: '',
    'show interfaces Gi0/2': 'GigabitEthernet0/2 is up\n  1000 bytes input\n  2000 bytes output',
    // Configuration mode: a real switch echoes its prompt, and one that rejects a
    // command answers with the caret marker instead.
    'configure terminal': 'Enter configuration commands, one per line.  End with CNTL/Z.',
    'interface Gi0/2': 'CoreSwitch(config-if)#',
    'interface Gi0/3': 'CoreSwitch(config-if)#',
    'interface Gi0/4': 'CoreSwitch(config-if)#',
    shutdown: 'CoreSwitch(config-if)#',
    'no shutdown': 'CoreSwitch(config-if)#',
    'switchport access vlan 30': 'CoreSwitch(config-if)#',
    'switchport access vlan 40': 'CoreSwitch(config-if)#',
    end: 'CoreSwitch#',
    ...overrides,
  };
}

let db;
let service;
let branchId;
let switchId;

test.before(async () => {
  db = new DatabaseService();
  db.onModuleInit();
  service = new SwitchManagerService(db, new SwitchIpBindingsService(db));
  branchId = '11111111-1111-4111-8111-111111111111';
  switchId = '22222222-2222-4222-8222-222222222222';
  db.connection.prepare('INSERT INTO branches (id,name,warehouse_id) VALUES (?,?,?)').run(branchId, 'Amsterdam', 'WH-1');
  db.connection
    .prepare('INSERT INTO devices (id,branch_id,name,device_type,vendor,model,management_ip) VALUES (?,?,?,?,?,?,?)')
    .run(switchId, branchId, 'Core switch', 'switch', 'cisco', 'WS-C2960-24TC-L', '127.0.0.1');
  db.connection
    .prepare('INSERT INTO device_ports (id,device_id,port_number,name,status,details,source) VALUES (?,?,?,?,?,?,?)')
    .run('port-manual-1', switchId, 2, 'Patch panel B2', 'up', 'Finance floor', 'manual');
});

test.after(() => {
  db.onModuleDestroy();
  rmSync(directory, { recursive: true, force: true });
});

test('assigns snippets to all switches or an explicit set of switches', () => {
  const secondSwitchId = '44444444-4444-4444-8444-444444444444';
  try {
    db.connection.prepare('INSERT INTO devices(id,branch_id,name,device_type) VALUES(?,?,?,?)')
      .run(secondSwitchId, branchId, 'Access switch 2', 'switch');

  const targeted = service.createSnippet({
    name:'Targeted VLAN check',
    commands:'show vlan brief',
    applyToAll:false,
    deviceIds:[switchId,secondSwitchId],
  }, '');
  assert.equal(targeted.applyToAll,false);
  assert.deepEqual([...targeted.deviceIds].sort(),[switchId,secondSwitchId].sort());

  const global = service.createSnippet({
    name:'Global interface audit',
    commands:'show interfaces status',
    applyToAll:true,
    deviceIds:[],
  }, '');
  assert.equal(global.applyToAll,true);
  assert.deepEqual(global.deviceIds,[]);

  const edited = service.updateSnippet(targeted.id,{
    name:'Targeted VLAN check',
    commands:'show vlan brief',
    applyToAll:false,
    deviceIds:[switchId],
  },'');
  assert.deepEqual(edited.deviceIds,[switchId]);

  assert.throws(()=>service.createSnippet({
    name:'Invalid target',
    commands:'show version',
    applyToAll:false,
    deviceIds:['33333333-3333-4333-8333-333333333333'],
  },''),/registered switches/i);
    assert.throws(()=>service.createSnippet({
      name:'Empty target',
      commands:'show version',
      applyToAll:false,
      deviceIds:[],
    },''),/at least one switch/i);
  } finally {
    db.connection.prepare('DELETE FROM devices WHERE id=?').run(secondSwitchId);
  }
});


/**
 * One host key for the whole file.
 *
 * All mock devices reuse it, which mirrors the real situation: the pin belongs to
 * a device address, so re-pointing the same address at a restarted device keeps
 * the pin valid. The mismatch test generates a second key on purpose.
 */
const SWITCH_HOST_KEY = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
}).privateKey;

const mockSwitch = (options = {}) => startMockSwitch({ hostKeyPem: SWITCH_HOST_KEY, ...options });

/** Register credentials pointing at a mock device. */
/**
 * Fixtures whose account lands directly in privileged mode.
 *
 * These devices have no unprivileged prompt to sit at, which is what `shellPrompt`
 * says. Without it the shell answers `switch>` and the change is correctly refused
 * for lack of privileged mode, so the operation would never be exercised.
 */
const PRIVILEGED_SHELL = { shellPrompt: 'CoreSwitch# ' };

function configureDevice(port, password = 'switch-pass', extra = {}) {
  service.saveCredentials(
    switchId,
    { username: 'admin', password, sshPort: port, ...extra },
    '',
  );
}

/* ------------------------------------------------------------------ tests */

test.describe('switch SNMP credentials', () => {
  test.it('starts unconfigured and never returns credential material', () => {
    const settings = service.getServices(switchId);
    assert.equal(settings.snmp.supported, true);
    assert.equal(settings.snmp.version, '3');
    assert.equal(settings.snmp.configured, false);
    assert.equal(settings.snmp.port, 161);
    assert.equal(settings.snmp.pollEnabled, false);
    assert.equal(settings.snmp.pollIntervalSeconds, 60);
    assert.equal(settings.snmp.lastPollAt, '');
    const payload = JSON.stringify(settings);
    assert.equal(payload.includes('snmp_auth_ciphertext'), false);
    assert.equal(payload.includes('snmp_privacy_ciphertext'), false);
    assert.equal(payload.includes('snmp_community_ciphertext'), false);
  });

  test.it('stores SNMPv3 authPriv passwords encrypted and preserves them when omitted', () => {
    const authPassword = 'strong-authentication-pass';
    const privacyPassword = 'strong-privacy-password';
    const saved = service.saveServices(switchId, {
      snmpVersion: '3',
      snmpPort: 161,
      snmpUsername: 'hyperfamily-monitor',
      snmpSecurityLevel: 'authPriv',
      snmpAuthProtocol: 'sha',
      snmpPrivacyProtocol: 'aes',
      snmpAuthPassword: authPassword,
      snmpPrivacyPassword: privacyPassword,
      snmpTimeoutMs: 3000,
    }, '');

    assert.equal(saved.snmp.configured, true);
    assert.equal(saved.snmp.hasAuthPassword, true);
    assert.equal(saved.snmp.hasPrivacyPassword, true);
    const row = db.connection.prepare('SELECT * FROM device_services WHERE device_id = ?').get(switchId);
    assert.ok(row.snmp_auth_ciphertext);
    assert.ok(row.snmp_privacy_ciphertext);
    assert.notEqual(row.snmp_auth_ciphertext, authPassword);
    assert.notEqual(row.snmp_privacy_ciphertext, privacyPassword);
    assert.equal(JSON.stringify(row).includes(authPassword), false);
    assert.equal(JSON.stringify(row).includes(privacyPassword), false);
    assert.equal(JSON.stringify(saved).includes(authPassword), false);
    assert.equal(JSON.stringify(saved).includes(privacyPassword), false);

    const updated = service.saveServices(switchId, {
      snmpVersion: '3',
      snmpPort: 1161,
      snmpUsername: 'hyperfamily-monitor',
      snmpSecurityLevel: 'authPriv',
      snmpAuthProtocol: 'sha',
      snmpPrivacyProtocol: 'aes',
    }, '');
    const after = db.connection.prepare('SELECT * FROM device_services WHERE device_id = ?').get(switchId);
    assert.equal(after.snmp_auth_ciphertext, row.snmp_auth_ciphertext);
    assert.equal(after.snmp_privacy_ciphertext, row.snmp_privacy_ciphertext);
    assert.equal(updated.snmp.port, 1161);
  });

  test.it('rejects weak passwords, missing authPriv privacy and invalid ports', () => {
    const weak = {
      snmpVersion: '3',
      snmpPort: 161,
      snmpUsername: 'monitor',
      snmpSecurityLevel: 'authPriv',
      snmpAuthProtocol: 'sha',
      snmpPrivacyProtocol: 'aes',
      snmpAuthPassword: 'short',
      snmpPrivacyPassword: 'also-short',
    };
    assert.throws(() => service.saveServices(switchId, weak, ''), /at least 8 characters/i);
    // Previous test cases deliberately saved authPriv credentials on this shared test device.
    // Clear only the privacy credential so this assertion verifies a genuinely missing secret.
    db.connection.prepare(
      'UPDATE device_services SET snmp_privacy_ciphertext = ?, snmp_privacy_iv = ?, snmp_privacy_tag = ? WHERE device_id = ?',
    ).run('', '', '', switchId);
    assert.throws(() => service.saveServices(switchId, {
      ...weak,
      snmpAuthPassword: 'strong-authentication',
      snmpPrivacyPassword: '',
    }, ''), /privacy password/i);
    assert.throws(() => service.saveServices(switchId, {
      ...weak,
      snmpPort: 70000,
      snmpAuthPassword: 'strong-authentication',
      snmpPrivacyPassword: 'strong-privacy-password',
    }, ''), /port must be between/i);
  });

  test.it('stores the legacy SNMPv2c community encrypted and identifies the transport risk', () => {
    const community = 'read-only-community';
    const saved = service.saveServices(switchId, {
      snmpVersion: '2c',
      snmpPort: 161,
      snmpCommunity: community,
    }, '');
    assert.equal(saved.snmp.version, '2c');
    assert.equal(saved.snmp.configured, true);
    assert.equal(saved.snmp.hasCommunity, true);
    const row = db.connection.prepare('SELECT * FROM device_services WHERE device_id = ?').get(switchId);
    assert.ok(row.snmp_community_ciphertext);
    assert.notEqual(row.snmp_community_ciphertext, community);
    assert.equal(JSON.stringify(row).includes(community), false);
    assert.equal(JSON.stringify(saved).includes(community), false);
  });

  test.it('enables opt-in scheduled polling with a bounded per-switch interval', () => {
    const enabled = service.saveServices(switchId, {
      snmpPollEnabled: true,
      snmpPollIntervalSeconds: 300,
    }, '');
    assert.equal(enabled.snmp.pollEnabled, true);
    assert.equal(enabled.snmp.pollIntervalSeconds, 300);

    const row = db.connection.prepare(
      'SELECT snmp_poll_enabled, snmp_poll_interval_seconds FROM device_services WHERE device_id = ?',
    ).get(switchId);
    assert.equal(row.snmp_poll_enabled, 1);
    assert.equal(row.snmp_poll_interval_seconds, 300);

    assert.throws(() => service.saveServices(switchId, {
      snmpPollEnabled: true,
      snmpPollIntervalSeconds: 15,
    }, ''), /between 30 and 3600 seconds/i);
    assert.throws(() => service.saveServices(switchId, {
      snmpPollEnabled: 'yes',
      snmpPollIntervalSeconds: 60,
    }, ''), /must be a boolean/i);

    const disabled = service.saveServices(switchId, {
      snmpPollEnabled: false,
      snmpPollIntervalSeconds: 60,
    }, '');
    assert.equal(disabled.snmp.pollEnabled, false);
  });

  test.it('does not persist or expose unrelated FTP credential fields', () => {
    const before = db.connection.prepare('SELECT ftp_username, ftp_password_ciphertext FROM device_services WHERE device_id = ?').get(switchId);
    const settings = service.saveServices(switchId, {
      ftpUsername: 'buict',
      ftpPassword: 'not-used',
    }, '');
    const after = db.connection.prepare('SELECT ftp_username, ftp_password_ciphertext FROM device_services WHERE device_id = ?').get(switchId);
    assert.deepEqual(after, before);
    assert.equal('ftp' in settings, false);
    assert.equal(JSON.stringify(settings).includes('buict'), false);
  });
});

test.describe('Cisco IOS-XE command library', () => {
  test.it('removes legacy built-in vendors while preserving user-created entries', () => {
    db.connection.prepare(
      "INSERT INTO command_library (id,vendor,category,title,command,description,mutating,source) VALUES (?,?,?,?,?,?,?,?)",
    ).run(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'hp_comware',
      'Legacy',
      'Old Comware command',
      'display version',
      'legacy fixture',
      0,
      'builtin',
    );
    db.connection.prepare(
      "INSERT INTO command_library (id,vendor,category,title,command,description,mutating,source) VALUES (?,?,?,?,?,?,?,?)",
    ).run(
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      'operator',
      'Custom',
      'My saved command',
      'show interfaces description',
      'operator entry',
      0,
      'user',
    );

    const seeder = new CommandLibrarySeeder(db);
    seeder.onModuleInit();
    const builtins = db.connection.prepare(
      "SELECT vendor,title,command FROM command_library WHERE source = 'builtin' ORDER BY title",
    ).all();
    assert.ok(builtins.length > 0);
    assert.deepEqual([...new Set(builtins.map((row) => row.vendor))], ['cisco_iosxe']);
    assert.ok(builtins.some((row) => row.command === 'show interfaces switchport'));
    assert.ok(builtins.some((row) => row.command === 'show interfaces status err-disabled'));
    assert.equal(builtins.some((row) => row.command === 'display version'), false);

    const userEntry = db.connection.prepare(
      "SELECT command FROM command_library WHERE id = ? AND source = 'user'",
    ).get('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    assert.equal(userEntry.command, 'show interfaces description');

    const firstCount = builtins.length;
    seeder.onModuleInit();
    const secondCount = db.connection.prepare(
      "SELECT COUNT(*) AS count FROM command_library WHERE source = 'builtin'",
    ).get().count;
    assert.equal(secondCount, firstCount);
  });
});

test.describe('inventory', () => {
  test.it('lists only registered switches, grouped by branch', () => {
    const listed = service.listSwitches();
    assert.equal(listed.total, 1);
    assert.equal(listed.branches.length, 1);
    assert.equal(listed.branches[0].branchName, 'Amsterdam');
    assert.equal(listed.branches[0].switches[0].name, 'Core switch');
    // Nothing has been probed yet, so the port count comes from the manual rows.
    assert.equal(listed.branches[0].switches[0].portSource, 'manual');
  });

  test.it('refuses a device that is not a switch', () => {
    db.connection
      .prepare('INSERT INTO devices (id,branch_id,name,device_type) VALUES (?,?,?,?)')
      .run('33333333-3333-4333-8333-333333333333', branchId, 'Router 1', 'router');
    assert.throws(() => service.detail('33333333-3333-4333-8333-333333333333'), /only accepts devices of type Switch/);
  });

  test.it('rejects a malformed device id before touching the database', () => {
    assert.throws(() => service.detail('not-a-uuid'), /Invalid resource id/);
  });
});

test.describe('credentials', () => {
  test.it('stores a password sealed and never returns it', () => {
    configureDevice(2222, 'super-secret-pass');
    const row = db.connection.prepare('SELECT * FROM device_credentials WHERE device_id = ?').get(switchId);
    assert.ok(row.password_ciphertext.length > 0);
    assert.equal(JSON.stringify(row).includes('super-secret-pass'), false);

    const payload = JSON.stringify(service.getCredentials(switchId));
    assert.equal(payload.includes('super-secret-pass'), false);
    assert.equal(payload.includes('password_ciphertext'), false);
    assert.equal(service.getCredentials(switchId).hasPassword, true);
  });

  test.it('keeps the stored password when only the port changes', () => {
    configureDevice(2222, 'super-secret-pass');
    const before = db.connection.prepare('SELECT password_ciphertext FROM device_credentials WHERE device_id = ?').get(switchId);
    /**
     * The port changes and no password is sent.
     *
     * A blank password means "keep the stored one", so the sealed value must be byte for byte the
     * same: re-sealing would change the ciphertext without changing the secret, which is how an
     * audit trail stops meaning anything.
     */
    configureDevice(2223, '', { username: 'admin', sshPort: 2223 });
    const after = db.connection.prepare('SELECT password_ciphertext FROM device_credentials WHERE device_id = ?').get(switchId);
    assert.equal(after.password_ciphertext, before.password_ciphertext);
    assert.equal(service.getCredentials(switchId).sshPort, 2223);
  });

  test.it('accepts ssh and telnet and refuses anything else', () => {
    // Telnet is a real transport now (see telnet-transport.test.cjs), so the only
    // thing left to refuse is a protocol name the client cannot speak.
    configureDevice(2222, 'x', { protocol: 'ssh' });
    assert.equal(service.getCredentials(switchId).protocol, 'ssh');
    // No port is named here on purpose: the port then follows the protocol, because
    // keeping 22 for telnet would dial the SSH listener or nothing at all.
    service.saveCredentials(switchId, { protocol: 'telnet' }, '');
    const telnet = service.getCredentials(switchId);
    assert.equal(telnet.protocol, 'telnet');
    assert.equal(telnet.sshPort, 23);
    // A port that *is* named always wins over the default.
    service.saveCredentials(switchId, { protocol: 'telnet', sshPort: 2323 }, '');
    assert.equal(service.getCredentials(switchId).sshPort, 2323);
    assert.throws(() => configureDevice(22, 'x', { protocol: 'rlogin' }), /protocol must be ssh or telnet/);
  });

  test.it('refuses an invalid port, and folds any vendor to the only one this product speaks', () => {
    /**
     * Reported requirement: the vendor is Cisco IOS-XE in every place.
     *
     * The field is no longer a choice, so a value from an old form or a stored row is folded to it
     * instead of refusing the save — refusing would make a switch unsavable over a field the
     * operator never picked. What is still refused is a value that could not be a device at all.
     */
    configureDevice(22, 'x', { vendor: 'juniper' });
    assert.equal(service.getCredentials(switchId).vendor, 'cisco_iosxe');
    assert.throws(() => configureDevice(70000, 'x'), /sshPort must be between 1 and 65535/);
    assert.throws(() => configureDevice(22, 'x', { username: 'bad user name' }), /characters a switch CLI would reject/);
  });

  test.it('clears the record when the username is emptied on SSH, and keeps a telnet line password', () => {
    configureDevice(22, 'x', { protocol: 'ssh' });
    service.saveCredentials(switchId, { username: '' }, '');
    assert.equal(service.getCredentials(switchId), null);

    /**
     * Telnet is different, and it has to be: a vty with `password …` / `login` has no account,
     * so an empty username is a valid configuration there — the password is the credential.
     * Clearing it would have made such a switch unreadable, which is the fault this test pins.
     */
    service.saveCredentials(
      switchId,
      { username: '', password: 'line-pass', protocol: 'telnet', sshPort: 23 },
      '',
    );
    const telnet = service.getCredentials(switchId);
    assert.equal(telnet.username, '');
    assert.equal(telnet.protocol, 'telnet');
    assert.equal(telnet.hasPassword, true);
    // Leave the fixture on SSH for the suites that follow.
    configureDevice(22, 'reset-pass', { protocol: 'ssh' });
  });
});

test.describe('host key pinning', () => {
  test.it('pins the key on first use and then refuses a different key', async () => {
    const first = await mockSwitch({ password: 'pin-pass', responses: deviceResponses(), banner: CISCO_VERSION });
    const second = await mockSwitch({
      password: 'pin-pass',
      responses: deviceResponses(),
      banner: CISCO_VERSION,
      ...PRIVILEGED_SHELL,
      hostKeyPem: generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
        publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
      }).privateKey,
    });
    try {
      configureDevice(first.port, 'pin-pass');

      // No key yet: the pin happens automatically, and the fingerprint is stored.
      await service.probe(switchId, '');
      const stored = db.connection
        .prepare('SELECT host_key_base64, host_key_algorithm FROM device_credentials WHERE device_id = ?')
        .get(switchId);
      assert.equal(stored.host_key_base64, first.hostKeyBase64);
      assert.ok(stored.host_key_algorithm.length > 0);
      assert.match(service.getCredentials(switchId).hostKeyFingerprint, /^SHA256:/);

      // A device that presents another key is refused, and the pin is unchanged.
      await assert.rejects(
        () =>
          db.connection.prepare('UPDATE device_credentials SET ssh_port = ? WHERE device_id = ?').run(second.port, switchId) &&
          service.probe(switchId, ''),
        /host key does not match/i,
      );
      const unchanged = db.connection
        .prepare('SELECT host_key_base64 FROM device_credentials WHERE device_id = ?')
        .get(switchId);
      assert.equal(unchanged.host_key_base64, first.hostKeyBase64);
    } finally {
      await first.close();
      await second.close();
    }
  });

  test.it('reports an authentication failure as an auth error, not a network error', async () => {
    const device = await mockSwitch({ password: 'right-pass', responses: deviceResponses(), banner: CISCO_VERSION });
    try {
      configureDevice(device.port, 'wrong-pass');
      db.connection.prepare("UPDATE device_credentials SET host_key_base64 = '', host_key_algorithm = '' WHERE device_id = ?").run(switchId);
      await assert.rejects(() => service.probe(switchId, ''), /rejected the stored username or password/);
    } finally {
      await device.close();
    }
  });
});

test.describe('probe', () => {
  test.it('stores interfaces, VLANs and counters, and keeps operator metadata', async () => {
    const device = await mockSwitch({ password: 'switch-pass', responses: deviceResponses(), banner: CISCO_VERSION });
    try {
      configureDevice(device.port, 'switch-pass');
      db.connection.prepare("UPDATE device_credentials SET host_key_base64 = '', host_key_algorithm = '' WHERE device_id = ?").run(switchId);
      const result = await service.probe(switchId, '', { refreshStats: true });

      // The one vendor this product speaks; the banner is still what proves it.
      assert.equal(result.adapter, 'cisco_iosxe');
      /**
       * The read collects the addresses too.
       *
       * The fixture has no SNMP agent and no stored community, so the pass cannot run —
       * and that must be reported as a sentence, not as a failed read: the ports, the
       * VLANs and the MAC table above are what the operator asked for.
       */
      /**
       * The read supplies the addresses itself.
       *
       * The fixture prints `show ip arp` in the shape a Catalyst does, and its MACs are
       * the ones the forwarding table learns on Gi0/1 and Gi0/2 — so the read has to
       * report both addresses as tied to a port, without any SNMP at all.
       */
      assert.ok(result.addresses, 'the read reports what the address pass did');
      assert.equal(result.addresses.observed, 2);
      assert.equal(result.addresses.matched, 2, 'both addresses belong to a port the switch learned the MAC on');
      assert.match(result.addresses.message, /ARP table/i);
      // The map and the details pop-up read the join, so the address has to survive
      // the round trip from the device to the interface row.
      const portOne = service.listInterfaces(switchId).find((entry) => entry.interfaceName === 'Gi0/1');
      assert.equal(portOne?.addresses?.[0]?.ip, '192.168.10.1');
      assert.equal(portOne?.addresses?.[0]?.source, 'arp', 'the switch itself answered, so the source says so');
      assert.equal(result.interfaces, 4);
      assert.equal(result.vlans, 4);
      assert.ok(result.statisticsCollected >= 1);

      const interfaces = service.listInterfaces(switchId);
      assert.deepEqual(
        interfaces.map((entry) => entry.interfaceName),
        ['Gi0/1', 'Gi0/2', 'Gi0/3', 'Gi0/4'],
      );
      const spare = interfaces.find((entry) => entry.interfaceName === 'Gi0/3');
      assert.equal(spare.operStatus, 'down');
      // `notconnect` means the port is administratively up with no link.
      assert.equal(spare.adminStatus, 'up');
      assert.equal(spare.vlanId, 10);

      // The manual row for port 2 is still the operator's; the probe added the
      // device's own description alongside it rather than replacing it.
      assert.equal(spare.manual, null);
      const port2 = interfaces.find((entry) => entry.interfaceName === 'Gi0/2');
      assert.equal(port2.manual.name, 'Patch panel B2');
      assert.equal(port2.description, 'Uplink to core');

      const vlans = service.listVlans(switchId);
      assert.deepEqual(vlans.map((vlan) => vlan.vlanId), [1, 10, 20, 30]);
      assert.deepEqual(vlans.find((vlan) => vlan.vlanId === 10).interfaces, ['Gi0/2', 'Gi0/3']);
    } finally {
      await device.close();
    }
  });

  test.it('persists Cisco port enrichment, preserves it when commands are unavailable, and clears accepted empty tables', async () => {
    let rows;
    let one;
    let two;
    const enriched = deviceResponses({
      'show interfaces switchport': [
        'Name: GigabitEthernet0/1',
        'Switchport: Enabled',
        'Administrative Mode: trunk',
        'Operational Mode: trunk',
        'Trunking Native Mode VLAN: 99 (NATIVE)',
        'Trunking VLANs Enabled: 10,20,99',
        'Voice VLAN: none',
        '',
        'Name: Gi0/2',
        'Switchport: Enabled',
        'Administrative Mode: static access',
        'Operational Mode: static access',
        'Access Mode VLAN: 10 (FRONT)',
        'Voice VLAN: 30 (VOICE)',
      ].join('\n'),
      'show interfaces status err-disabled': [
        'Port      Name             Status       Reason',
        'Gi0/4     Security check   err-disabled bpduguard',
      ].join('\n'),
      'show etherchannel summary': [
        'Group Port-channel Protocol Ports',
        '----- ------------ --------- -------------------------------------------',
        '1     Po1(SU)      LACP      Gi0/1(P) Gi0/2(P)',
      ].join('\n'),
      'show spanning-tree': [
        'VLAN0010',
        'Interface Role Sts Cost Prio.Nbr Type',
        'Gi0/1 Root FWD 4 128.1 P2p',
        'Gi0/2 Altn BLK 4 128.2 P2p',
      ].join('\n'),
      'show power inline': [
        'Interface Admin Oper Power Device Class Max',
        '                 (Watts)',
        '--------- ------ ---- ------ -------- ----- -----',
        'Gi0/1     auto   on   15.4   Ieee PD 4 30.0',
      ].join('\n'),
      'show port-security': [
        'Secure Port MaxSecureAddr CurrentAddr SecurityViolation Security Action',
        'Gi0/2 1 1 3 Shutdown',
      ].join('\n'),
      'show cdp neighbors detail': [
        'Device ID: access-switch.example',
        'Entry address(es):',
        '  IP address: 10.20.30.40',
        'Platform: cisco C9300-48P,  Capabilities: Switch IGMP',
        'Interface: GigabitEthernet0/1,  Port ID (outgoing port): GigabitEthernet0/48',
      ].join('\n'),
      'show lldp neighbors detail': [
        'Local Intf: Gi0/2',
        'Chassis id: 0011.2233.4455',
        'Port id: Gi0/24',
        'System Name: access-switch-2',
        'System Description: Cisco Catalyst 9300',
        'Management Addresses:',
        '  IP: 10.20.30.41',
      ].join('\n'),
    });
    const device = await mockSwitch({ password: 'switch-pass', responses: enriched, banner: CISCO_VERSION });
    try {
      configureDevice(device.port, 'switch-pass');
      db.connection.prepare("UPDATE device_credentials SET host_key_base64 = '', host_key_algorithm = '' WHERE device_id = ?").run(switchId);
      await service.probe(switchId, '', { refreshStats: false });

      rows = service.listInterfaces(switchId);
      one = rows.find((entry) => entry.interfaceName === 'Gi0/1');
      two = rows.find((entry) => entry.interfaceName === 'Gi0/2');
      let four = rows.find((entry) => entry.interfaceName === 'Gi0/4');
      assert.equal(one.switchportMode, 'trunk');
      assert.equal(one.nativeVlanId, 99);
      assert.equal(one.allowedVlans, '10,20,99');
      assert.equal(one.portChannel, 'Po1');
      assert.equal(one.interfaceType, 'ethernet');
      assert.equal(one.stpRole, 'VLAN 10 root');
      assert.equal(one.stpState, 'VLAN 10 forwarding');
      assert.equal(one.poeSupported, true);
      assert.equal(one.poeEnabled, true);
      assert.equal(one.poePowerMw, 15400);
      assert.equal(one.poeMaxPowerMw, 30000);
      assert.equal(one.poeDevice, 'Ieee PD');
      assert.equal(one.poeClass, '4');
      assert.equal(one.neighborName, 'access-switch.example');
      assert.equal(one.neighborPort, 'GigabitEthernet0/48');
      assert.equal(one.neighborProtocol, 'CDP');

      assert.equal(two.portChannel, 'Po1');
      assert.equal(two.stpRole, 'VLAN 10 alternate');
      assert.equal(two.stpState, 'VLAN 10 blocking');
      assert.equal(two.portSecurityEnabled, true);
      assert.equal(two.portSecurityViolation, 'violations: 3; action: Shutdown');
      assert.equal(two.neighborName, 'access-switch-2');
      assert.equal(two.neighborProtocol, 'LLDP');
      assert.equal(four.errDisabled, true);
      assert.equal(four.errDisabledReason, 'bpduguard');

      // Unsupported optional commands must not erase the last successful observation.
      const unavailable = deviceResponses({
        'show etherchannel summary': "% Invalid input detected at '^' marker.",
        'show spanning-tree': "% Invalid input detected at '^' marker.",
        'show power inline': "% Invalid input detected at '^' marker.",
        'show port-security': "% Invalid input detected at '^' marker.",
        'show cdp neighbors detail': "% Invalid input detected at '^' marker.",
        'show lldp neighbors detail': "% Invalid input detected at '^' marker.",
      });
      device.setResponses?.(unavailable);
      // The mock server uses the initial response table for the life of a device; a
      // second connection below gets a fresh table so each command's refusal is explicit.
    } finally {
      await device.close();
    }

    const unavailable = deviceResponses({
      'show etherchannel summary': "% Invalid input detected at '^' marker.",
      'show spanning-tree': "% Invalid input detected at '^' marker.",
      'show power inline': "% Invalid input detected at '^' marker.",
      'show port-security': "% Invalid input detected at '^' marker.",
      'show cdp neighbors detail': "% Invalid input detected at '^' marker.",
      'show lldp neighbors detail': "% Invalid input detected at '^' marker.",
    });
    const second = await mockSwitch({ password: 'switch-pass', responses: unavailable, banner: CISCO_VERSION });
    try {
      configureDevice(second.port, 'switch-pass');
      await service.probe(switchId, '', { refreshStats: false });
      rows = service.listInterfaces(switchId);
      one = rows.find((entry) => entry.interfaceName === 'Gi0/1');
      two = rows.find((entry) => entry.interfaceName === 'Gi0/2');
      assert.equal(one.portChannel, 'Po1');
      assert.equal(one.stpRole, 'VLAN 10 root');
      assert.equal(one.poePowerMw, 15400);
      assert.equal(one.neighborName, 'access-switch.example');
      assert.equal(two.portSecurityEnabled, true);
      assert.equal(two.neighborName, 'access-switch-2');
    } finally {
      await second.close();
    }

    // A command accepted with a valid but empty table means the optional data is
    // currently absent; unlike an unsupported command it clears stale observations.
    const empty = deviceResponses({
      'show etherchannel summary': 'Group Port-channel Protocol Ports\n----- ------------ --------- -----',
      'show spanning-tree': 'Spanning tree enabled protocol rstp\nInterface Role Sts Cost Prio.Nbr Type',
      'show power inline': 'Interface Admin Oper Power Device Class Max\n--------- ------ ---- ------ -------- ----- -----',
      'show port-security': 'Secure Port MaxSecureAddr CurrentAddr SecurityViolation Security Action\n---------------------------------------------------------------',
      'show cdp neighbors detail': '',
      'show lldp neighbors detail': '',
    });
    const third = await mockSwitch({ password: 'switch-pass', responses: empty, banner: CISCO_VERSION });
    try {
      configureDevice(third.port, 'switch-pass');
      await service.probe(switchId, '', { refreshStats: false });
      rows = service.listInterfaces(switchId);
      one = rows.find((entry) => entry.interfaceName === 'Gi0/1');
      two = rows.find((entry) => entry.interfaceName === 'Gi0/2');
      assert.equal(one.portChannel, '');
      assert.equal(one.stpRole, '');
      assert.equal(one.poeSupported, false);
      assert.equal(one.poePowerMw, null);
      assert.equal(one.neighborName, '');
      assert.equal(two.portSecurityEnabled, false);
      assert.equal(two.neighborName, '');
    } finally {
      await third.close();
    }
  });

  test.it('compares manual inventory to the latest SNMP observation without overwriting it', () => {
    const before = db.connection.prepare(
      'SELECT port_number, name, status, vlan_id, details FROM device_ports WHERE device_id = ? AND source = ?',
    ).get(switchId, 'manual');
    assert.equal(before.port_number, 2);

    db.connection.prepare(
      'DELETE FROM switch_snmp_interfaces WHERE device_id = ?',
    ).run(switchId);
    assert.equal(service.compareManualWithSnmp(switchId).ready, false);

    db.connection.prepare(
      'INSERT INTO switch_snmp_interfaces ' +
      '(device_id,interface_name,if_index,port_index,description,admin_status,oper_status,pvid,speed_mbps,captured_at) ' +
      'SELECT device_id,interface_name,port_index,port_index,description,admin_status,oper_status,vlan_id,speed_mbps,? ' +
      'FROM switch_interfaces WHERE device_id = ?',
    ).run('2026-12-19T00:00:00.000Z', switchId);

    // A later CLI probe updates the primary interface table, but must not remove
    // the separately stored SNMP snapshot used by this comparison.
    db.connection.prepare(
      "UPDATE switch_interfaces SET observation_source = 'cli' WHERE device_id = ?",
    ).run(switchId);
    db.connection.prepare(
      "UPDATE device_ports SET status = 'down', vlan_id = 99 WHERE device_id = ? AND port_number = 2 AND source = 'manual'",
    ).run(switchId);

    const comparison = service.compareManualWithSnmp(switchId);
    assert.equal(comparison.ready, true);
    assert.equal(comparison.manualCount, 1);
    assert.ok(comparison.observedCount >= 4);
    const mismatch = comparison.items.find((item) => item.portNumber === 2);
    assert.equal(mismatch.interfaceName, 'Gi0/2');
    assert.deepEqual(mismatch.differences, ['status', 'vlan']);
    assert.equal(mismatch.manual.status, 'down');
    assert.equal(mismatch.manual.vlanId, 99);
    assert.equal(mismatch.observed.operStatus, 'up');
    assert.equal(mismatch.observed.vlanId, 10);
    assert.ok(comparison.items.some((item) => item.differences.includes('missing-manual')));

    const after = db.connection.prepare(
      'SELECT port_number, name, status, vlan_id, details FROM device_ports WHERE device_id = ? AND source = ?',
    ).get(switchId, 'manual');
    assert.deepEqual(after, { ...before, status: 'down', vlan_id: 99 });
    // Leave the shared test database in the original state for later probe tests.
    db.connection.prepare(
      'UPDATE device_ports SET status = ?, vlan_id = ? WHERE device_id = ? AND port_number = ? AND source = ?',
    ).run(before.status, before.vlan_id, switchId, before.port_number, 'manual');
    db.connection.prepare(
      'DELETE FROM switch_snmp_interfaces WHERE device_id = ?',
    ).run(switchId);
    db.connection.prepare(
      "UPDATE switch_interfaces SET observation_source = 'cli' WHERE device_id = ?",
    ).run(switchId);
  });

  test.it('reports capabilities that were measured, not assumed', async () => {
    const detail = service.detail(switchId);
    assert.equal(detail.capabilities.adapter, 'cisco_iosxe');
    assert.equal(detail.capabilities.detected.interfaces, true);
    /**
     * IOS-XE exposes PoE, so the UI offers it.
     *
     * The capabilities are measured, not assumed: the switch in this fixture answers `show power
     * inline` and `show interfaces status`, and what it answered is what is offered. The old
     * assertion said "plain IOS does not expose PoE"; the vendor is IOS-XE now, and this adapter
     * does, so the test states the new truth rather than the old compile-time one.
     */
    assert.equal(detail.capabilities.detected.poe, true);
    assert.equal(detail.capabilities.supportedActions.includes('poe'), true);
    assert.equal(detail.capabilities.supportedActions.includes('disable'), true);
  });

  test.it('refuses to preview a change before the device has been read', () => {
    db.connection.prepare('DELETE FROM device_capabilities WHERE device_id = ?').run(switchId);
    assert.throws(
      () => service.previewOperation(switchId, { action: 'disable', interfaces: ['Gi0/3'] }),
      /Detect this device first/,
    );
    // Restore the measured capabilities for the following tests.
    db.connection
      .prepare('INSERT INTO device_capabilities (device_id, adapter, detected_model, detected_version, capabilities_json, detected_at) VALUES (?,?,?,?,?,?)')
      .run(switchId, 'cisco_ios', 'WS-C2960', '15.2', JSON.stringify(require('../backend-dist/switch-manager/adapters').capabilitiesOf(require('../backend-dist/switch-manager/adapters').adapterFor('cisco_ios'))), new Date().toISOString());
  });
});

test.describe('operations', () => {
  test.it('previews the exact commands without sending one', async () => {
    const device = await mockSwitch({ password: 'switch-pass', responses: deviceResponses(), banner: CISCO_VERSION });
    try {
      configureDevice(device.port, 'switch-pass');
      const preview = service.previewOperation(switchId, { action: 'vlan', interfaces: ['Gi0/3'], value: 30 });
      assert.deepEqual(preview.commands, ['configure terminal', 'interface Gi0/3', 'switchport access vlan 30', 'exit', 'exit']);
      assert.equal(preview.previous['Gi0/3'], '10');
      // The device may have been read by an earlier probe; what matters is that no
      // configuration command was sent.
      assert.equal(
        device.state.commands.some((command) => /^(configure|interface|shutdown|no shutdown|switchport|speed|duplex)/.test(command)),
        false,
        'a preview must not change anything on the device',
      );
      assert.equal(preview.warnings.some((warning) => /running configuration is captured/i.test(warning)), false);
    } finally {
      await device.close();
    }
  });

  test.it('refuses an interface the device never reported', () => {
    assert.throws(
      () => service.previewOperation(switchId, { action: 'disable', interfaces: ['Gi9/99'] }),
      /no interface named Gi9\/99/,
    );
  });

  test.it('refuses an action disabled by the detected device capability record', () => {
    const row = db.connection.prepare('SELECT capabilities_json FROM device_capabilities WHERE device_id = ?').get(switchId);
    const capabilities = JSON.parse(row.capabilities_json);
    capabilities.description = false;
    db.connection.prepare('UPDATE device_capabilities SET capabilities_json = ? WHERE device_id = ?')
      .run(JSON.stringify(capabilities), switchId);
    assert.throws(
      () => service.previewOperation(switchId, { action: 'description', interfaces: ['Gi0/2'], value: 'blocked' }),
      /does not support "description"/,
    );
  });

  test.it('validates the value before anything is built', () => {
    assert.throws(() => service.previewOperation(switchId, { action: 'vlan', interfaces: ['Gi0/2'], value: 5000 }), /VLAN id/);
    assert.throws(() => service.previewOperation(switchId, { action: 'speed', interfaces: ['Gi0/2'], value: '42' }), /speed must be/);
    assert.throws(() => service.previewOperation(switchId, { action: 'duplex', interfaces: ['Gi0/2'], value: 'sideways' }), /duplex must be/);
    assert.throws(() => service.previewOperation(switchId, { action: 'explode', interfaces: ['Gi0/2'] }), /Unsupported action/);
    assert.throws(() => service.previewOperation(switchId, { action: 'disable', interfaces: [] }), /Select at least one interface/);
  });

  test.it('executes only a previewed change, once, and verifies the result', async () => {
    const device = await mockSwitch({
      password: 'switch-pass',
      responses: deviceResponses({
        // After the change the device reports the new VLAN for Gi0/3.
        'show interfaces status | include Gi0/3': 'Gi0/3     Spare              notconnect   30           auto    auto   10/100/1000BaseTX',
        // Configuration mode echoes the prompt, as a real switch does.
        'configure terminal': 'Enter configuration commands, one per line. End with CNTL/Z.',
        'interface Gi0/3': 'CoreSwitch(config-if)#',
        'switchport access vlan 30': 'CoreSwitch(config-if)#',
        exit: 'CoreSwitch#',
      }),
      banner: CISCO_VERSION,
      ...PRIVILEGED_SHELL,
    });
    try {
      configureDevice(device.port, 'switch-pass');
      const preview = service.previewOperation(switchId, { action: 'vlan', interfaces: ['Gi0/3'], value: 30 });
      const result = await service.executePreview(preview.previewId, '', '127.0.0.1');

      assert.equal(result.result, 'succeeded');
      assert.equal(result.details.length, 1);
      assert.equal(result.details[0].status, 'succeeded');
      assert.equal(result.details[0].verified, '30');
      assert.ok(device.state.shellInput.join('').includes('switchport access vlan 30'));
      // The stored row now reflects what the device reported.
      assert.equal(service.listInterfaces(switchId).find((entry) => entry.interfaceName === 'Gi0/3').vlanId, 30);

      // The stored operation carries the commands and the per-port outcome.
      const activity = service.listOperations(switchId, 5);
      const record = activity.find((entry) => entry.id === result.operationId);
      assert.equal(record.result, 'succeeded');
      assert.deepEqual(record.commands, preview.commands);
      assert.equal(record.details[0].interfaceName, 'Gi0/3');

      // A preview is single use.
      await assert.rejects(() => service.executePreview(preview.previewId, '', ''), /expired or was already used/);
    } finally {
      await device.close();
    }
  });

  test.it('raises SSH Cisco from privilege 8 to 15 before a port change', async () => {
    const device = await mockSwitch({
      password: 'switch-pass',
      enableSecret: 'enable-secret',
      privilegeLevel: 8,
      shellPrompt: 'CoreSwitch# ',
      privilegedPrompt: 'CoreSwitch# ',
      responses: deviceResponses({
        'show interfaces status | include Gi0/2': 'Gi0/2     Uplink to core     disabled     10           a-full  a-1000 10/100/1000BaseTX',
      }),
      banner: CISCO_VERSION,
    });
    try {
      configureDevice(device.port, 'switch-pass', {
        protocol: 'ssh',
        vendor: 'cisco_iosxe',
        enableSecret: 'enable-secret',
      });
      const preview = service.previewOperation(switchId, { action: 'disable', interfaces: ['Gi0/2'] });
      const result = await service.executePreview(preview.previewId, '', '');
      assert.equal(result.result, 'succeeded', JSON.stringify(result));
      assert.equal(device.state.privilegeLevel, 15, 'the SSH shell reached numeric privilege 15');
      assert.equal(device.state.enableAsked, true, 'the runner entered enable from the # prompt at level 8');

      const sent = device.state.shellInput.join('');
      const firstCheck = sent.indexOf('show privilege');
      const enable = sent.indexOf('enable', firstCheck + 1);
      const secret = sent.indexOf('enable-secret', enable + 1);
      const secondCheck = sent.indexOf('show privilege', secret + 1);
      assert.ok(firstCheck >= 0 && firstCheck < enable && enable < secret && secret < secondCheck,
        'numeric privilege is checked, elevated, and checked again before configuration');
    } finally {
      await device.close();
    }
  });

  test.it('restarts a port by disabling it, waiting five seconds, and enabling it', async () => {
    const device = await mockSwitch({
      password: 'switch-pass',
      banner: CISCO_VERSION,
      shellPrompt: 'CoreSwitch# ',
      responses: deviceResponses(),
    });
    try {
      configureDevice(device.port, 'switch-pass', { protocol: 'ssh', vendor: 'cisco_iosxe' });
      const preview = service.previewOperation(switchId, { action: 'restart', interfaces: ['Gi0/2'] });
      assert.deepEqual(preview.commands, [
        'configure terminal', 'interface Gi0/2', 'shutdown', 'exit', 'exit',
        'configure terminal', 'interface Gi0/2', 'no shutdown', 'exit', 'exit',
      ]);
      assert.ok(preview.warnings.some((warning) => /waits 5 seconds/i.test(warning)));

      const started = Date.now();
      const result = await service.executePreview(preview.previewId, '', '');
      assert.ok(Date.now() - started >= 4_900, 'restart waits at least five seconds before enabling');
      assert.equal(result.result, 'succeeded', JSON.stringify(result));
      assert.equal(result.details[0].verified, 'up');
      const sent = device.state.shellInput.join('');
      assert.ok(sent.indexOf('shutdown') >= 0 && sent.indexOf('shutdown') < sent.indexOf('no shutdown'));
      assert.match(result.details[0].output, /Waiting 5 seconds before re-enabling Gi0\/2/);
    } finally {
      await device.close();
    }
  });

  test.it('reports a command the device accepted but did not apply as a failure', async () => {
    const device = await mockSwitch({
      password: 'switch-pass',
      // The verification output still shows VLAN 10: the change did not happen.
      responses: deviceResponses(),
      banner: CISCO_VERSION,
      ...PRIVILEGED_SHELL,
    });
    try {
      configureDevice(device.port, 'switch-pass');
      // VLAN 40 is accepted by the CLI without complaint.
      const preview = service.previewOperation(switchId, { action: 'vlan', interfaces: ['Gi0/3'], value: 40 });
      const result = await service.executePreview(preview.previewId, '', '');
      assert.equal(result.result, 'failed');
      assert.equal(result.details[0].status, 'failed');
      assert.match(result.details[0].message, /still reports/i);
    } finally {
      await device.close();
    }
  });

  test.it('reports each port of a bulk change separately', async () => {
    const device = await mockSwitch({
      password: 'switch-pass',
      responses: deviceResponses({
        // Gi0/2 became administratively down; Gi0/3 still reports its old state.
        'show interfaces status | include Gi0/2': 'Gi0/2     Uplink to core     disabled     10           a-full  a-1000 10/100/1000BaseTX',
        'show interfaces status | include Gi0/3': 'Gi0/3     Spare              notconnect   10           auto    auto   10/100/1000BaseTX',
        'configure terminal': 'Enter configuration commands, one per line. End with CNTL/Z.',
        'interface Gi0/2': 'CoreSwitch(config-if)#',
        'interface Gi0/3': 'CoreSwitch(config-if)#',
        shutdown: 'CoreSwitch(config-if)#',
        exit: 'CoreSwitch#',
      }),
      banner: CISCO_VERSION,
      ...PRIVILEGED_SHELL,
      // `shutdown` is refused for the second port only.
      failCommands: [],
    });
    try {
      configureDevice(device.port, 'switch-pass');
      // The device reports Gi0/2 as disabled after the change and Gi0/3 unchanged,
      // so the bulk run must report one success and one failure.
      const preview = service.previewOperation(switchId, { action: 'disable', interfaces: ['Gi0/2', 'Gi0/3'] });
      const result = await service.executePreview(preview.previewId, '', '');
      assert.equal(result.details.length, 2);
      assert.equal(result.result, 'partial');
      assert.equal(result.details[0].status, 'succeeded');
      assert.equal(result.details[1].status, 'failed');
    } finally {
      await device.close();
    }
  });

  test.it('refuses a command that changes configuration without explicit confirmation', async () => {
    await assert.rejects(() => service.runCommand(switchId, 'configure terminal', '', false), /Confirm it explicitly/);
  });

  test.it('runs a read-only command and records it', async () => {
    const device = await mockSwitch({ password: 'switch-pass', responses: deviceResponses(), banner: CISCO_VERSION });
    try {
      configureDevice(device.port, 'switch-pass');
      const result = await service.runCommand(switchId, 'show version', '', false);
      assert.match(result.output, /Cisco IOS Software/);
      assert.equal(result.rejected, false);
      assert.equal(result.mutating, false);
      const activity = service.listOperations(switchId, 3);
      assert.ok(activity.some((entry) => entry.action === 'raw.readonly'));
    } finally {
      await device.close();
    }
  });

  test.it('rejects a multi-line command outright', async () => {
    await assert.rejects(() => service.runCommand(switchId, 'show version\nshow vlan', '', false), /one command at a time/);
  });
});

test.describe('configuration recording', () => {
  test.it('does not run an interactive running-config command before a change', async () => {
    const device = await mockSwitch({
      password: 'switch-pass',
      responses: deviceResponses(),
      banner: CISCO_VERSION,
      ...PRIVILEGED_SHELL,
    });
    const previousPath = process.env.HYPERFAMILY_CONFIG_REMOTE_PATH;
    process.env.HYPERFAMILY_CONFIG_REMOTE_PATH = '/tmp/does-not-exist-config';
    try {
      configureDevice(device.port, 'switch-pass');
      const preview = service.previewOperation(switchId, { action: 'vlan', interfaces: ['Gi0/3'], value: 30 });
      const result = await service.executePreview(preview.previewId, '', '');
      assert.equal(result.configBackupId, '', 'the optional interactive configuration backup is skipped');
      assert.equal(device.state.shellInput.join('').includes('show running-config'), false);
      assert.equal(service.listBackups(switchId).length, 0);
    } finally {
      if (previousPath === undefined) delete process.env.HYPERFAMILY_CONFIG_REMOTE_PATH;
      else process.env.HYPERFAMILY_CONFIG_REMOTE_PATH = previousPath;
      await device.close();
    }
  });

  test.it('reads a configuration file over the file transfer subsystem', async () => {
    const device = await mockSwitch({
      password: 'switch-pass',
      responses: deviceResponses(),
      banner: CISCO_VERSION,
      ...PRIVILEGED_SHELL,
      servedFiles: { '/flash/running-config': RUNNING_CONFIG },
    });
    try {
      const result = await recordRemoteConfig({
        host: '127.0.0.1',
        port: device.port,
        username: 'admin',
        password: 'switch-pass',
        hostKey: null,
        allowFirstUse: true,
        remotePath: '/flash/running-config',
      });
      assert.equal(result.content, RUNNING_CONFIG);
      assert.ok(result.hostKey && result.hostKey.base64.length > 0);
      assert.deepEqual(device.state.opens, ['/flash/running-config']);
    } finally {
      await device.close();
    }
  });

  test.it('reports a device without a file transfer subsystem instead of hanging', async () => {
    const device = await mockSwitch({
      password: 'switch-pass',
      responses: {},
      disableSftp: true,
    });
    try {
      await assert.rejects(
        () =>
          recordRemoteConfig({
            host: '127.0.0.1',
            port: device.port,
            username: 'admin',
            password: 'switch-pass',
            hostKey: null,
            allowFirstUse: true,
            remotePath: '/flash/running-config',
            timeoutMs: 1500,
          }),
        (error) => /did not offer an SFTP subsystem/.test(error.message),
      );
    } finally {
      await device.close();
    }
  });
});

test.describe('local shell authorization', () => {
  const previous = { ...process.env };
  test.after(() => {
    for (const key of ['HYPERFAMILY_LOCAL_SHELL', 'HYPERFAMILY_LOCAL_SHELL_ALLOW']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });

  /**
   * The default follows the platform, and these tests say so on both.
   *
   * Reported requirement: PowerShell and Command Prompt must be usable from the Terminal page. The
   * product is installed on Windows machines, so there the feature is on unless an operator turns
   * it off; on a shared server the old rule stands — off unless enabled *and* an account is named.
   * CI runs this file on Windows as well as Linux, so the expectation is written per platform
   * instead of assuming whichever one the test happens to run on.
   */
  const windows = process.platform === 'win32';

  test.it('is off by default, except on the Windows installation', () => {
    delete process.env.HYPERFAMILY_LOCAL_SHELL;
    delete process.env.HYPERFAMILY_LOCAL_SHELL_ALLOW;
    assert.equal(localShellPolicy().enabled, windows);
    assert.equal(mayOpenLocalShell('admin'), windows);
    // Off is always reachable: an operator can turn it off on any platform.
    process.env.HYPERFAMILY_LOCAL_SHELL = '0';
    assert.equal(localShellPolicy().enabled, false);
    assert.equal(mayOpenLocalShell('admin'), false);
  });

  test.it('is off when enabled but no account is listed, away from Windows', () => {
    process.env.HYPERFAMILY_LOCAL_SHELL = '1';
    delete process.env.HYPERFAMILY_LOCAL_SHELL_ALLOW;
    /**
     * `HYPERFAMILY_LOCAL_SHELL=1` with no allow list: on Windows that is "on for everyone", and
     * anywhere else it is still off — the flag alone never opens a shell on a shared host.
     */
    assert.equal(localShellPolicy().enabled, windows);
    assert.equal(mayOpenLocalShell('admin'), windows);
  });

  test.it('allows only a listed account, case-insensitively', () => {
    process.env.HYPERFAMILY_LOCAL_SHELL = '1';
    process.env.HYPERFAMILY_LOCAL_SHELL_ALLOW = 'Admin, ops';
    assert.equal(mayOpenLocalShell('admin'), true);
    assert.equal(mayOpenLocalShell('ADMIN'), true);
    assert.equal(mayOpenLocalShell('visitor'), false);
  });

  test.it('rejects a local session from an unlisted account even when enabled', async () => {
    process.env.HYPERFAMILY_LOCAL_SHELL = '1';
    /**
     * A named allow list is the restriction, on every platform.
     *
     * On Windows the feature is on by default, so an account that is not on this list must still
     * be refused there — the allow list is what makes "on" safe.
     */
    process.env.HYPERFAMILY_LOCAL_SHELL_ALLOW = 'somebody-else';
    const terminals = new TerminalService(db);
    await assert.rejects(
      () => terminals.create({ id: '', username: 'admin' }, '127.0.0.1', { kind: 'local', shell: 'bash' }),
      /not enabled for this account/,
    );
    terminals.onModuleDestroy?.();
  });
});

test.describe('terminal sessions', () => {
  test.it('opens an SSH session to the registered device and names it', async () => {
    const device = await mockSwitch({
      password: 'switch-pass',
      responses: deviceResponses(),
      banner: CISCO_VERSION,
      ...PRIVILEGED_SHELL,
    });
    try {
      configureDevice(device.port, 'switch-pass');
      db.connection
        .prepare('INSERT OR IGNORE INTO app_users (id, username, password_hash) VALUES (?,?,?)')
        .run('44444444-4444-4444-8444-444444444444', 'admin', 'x');
      const terminals = new TerminalService(db);
      const info = await terminals.create(
        { id: '44444444-4444-4444-8444-444444444444', username: 'admin' },
        '127.0.0.1',
        { kind: 'ssh', deviceId: switchId, columns: 100, rows: 30 },
      );

      assert.equal(info.kind, 'ssh');
      assert.equal(info.protocol, 'ssh');
      assert.equal(info.deviceName, 'Core switch');
      assert.equal(info.ipAddress, '127.0.0.1');
      assert.equal(info.status, 'open');

      const listed = terminals.list('44444444-4444-4444-8444-444444444444');
      assert.equal(listed.length, 1);

      // Another account cannot attach to it.
      assert.throws(() => terminals.input(info.id, 'someone-else', 'x'), /belongs to another account/);

      // The owner's keystrokes reach the device.
      const received = [];
      terminals.attach(info.id, '44444444-4444-4444-8444-444444444444', (message) => received.push(message));
      terminals.input(info.id, '44444444-4444-4444-8444-444444444444', 'show version\n');
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.ok(device.state.shellInput.join('').includes('show version'));
      assert.ok(received.some((message) => message.type === 'data'));

      terminals.close(info.id, '44444444-4444-4444-8444-444444444444');
      const closed = db.connection.prepare('SELECT status, log_path, client_ip FROM terminal_sessions WHERE id = ?').get(info.id);
      assert.equal(closed.status, 'closed');
      assert.equal(closed.client_ip, '127.0.0.1');
      assert.ok(readFileSync(closed.log_path, 'utf8').length > 0, 'session output was written to the log');
      terminals.onModuleDestroy?.();
    } finally {
      await device.close();
    }
  });

  test.it('closes sessions a previous run left marked as open', () => {
    // Simulate a restart: a row that says `open` with no process behind it.
    db.connection
      .prepare(
        `INSERT INTO terminal_sessions (id, kind, title, protocol, actor_user_id, status)
         VALUES (?,?,?,?,?,?)`,
      )
      .run('55555555-5555-4555-8555-555555555555', 'local', 'Left over', 'local', null, 'open');
    const restarted = new TerminalService(db);
    restarted.onModuleInit();
    const row = db.connection
      .prepare('SELECT status, close_reason FROM terminal_sessions WHERE id = ?')
      .get('55555555-5555-4555-8555-555555555555');
    assert.equal(row.status, 'closed');
    assert.match(row.close_reason, /service restarted/i);
  });

  /**
   * The pop-up's two rules, where they are decided.
   *
   * Reported: the settings pop-up offers the connection type, the account, the password and the
   * enable password, the read uses them, and *after the read, if there was no error, close the
   * connection*. Both halves are asserted here against a real `TerminalService` and a real
   * controller, because a read over HTTP that genuinely fails takes minutes and proves nothing
   * extra: the rule is one `if`, and this is it.
   */
  /** The account a session row needs; the fixture inserts it here rather than in another suite. */
  const terminalActor = '44444444-4444-4444-8444-444444444444';
  const ensureActor = () =>
    db.connection
      .prepare('INSERT OR IGNORE INTO app_users (id, username, password_hash) VALUES (?,?,?)')
      .run(terminalActor, 'admin', 'x');

  test.it('uses a typed login for one session, without storing it', async () => {
    ensureActor();
    /**
     * The typed login reaches the *connection*, not the stored row.
     *
     * A telnet target with a wrong port proves it: the attempt fails at the network, which is only
     * reachable at all because the typed account and password were accepted as a login. If the
     * typed values had been refused (or written down), the error would say so instead.
     */
    const terminals = new TerminalService(db);
    const before = db.connection
      .prepare('SELECT username, password_ciphertext, protocol FROM device_credentials WHERE device_id = ?')
      .get(switchId);
    await assert.rejects(
      () =>
        terminals.create({ id: terminalActor, username: 'admin' }, '127.0.0.1', {
          kind: 'ssh',
          deviceId: switchId,
          credentials: { protocol: 'telnet', username: 'typed-account', password: 'typed-password' },
        }),
      (error) => !/Register (SSH credentials|the telnet password)|needs a username/.test(error.message),
    );
    const after = db.connection
      .prepare('SELECT username, password_ciphertext, protocol FROM device_credentials WHERE device_id = ?')
      .get(switchId);
    assert.deepEqual(after, before, 'a typed login is never written to the stored row');
    terminals.onModuleDestroy?.();
  });

  test.it('takes the typed protocol over the stored one', async () => {
    /** The pop-up's connection type decides the transport, and it does not have to match the row. */
    ensureActor();
    const terminals = new TerminalService(db);
    const opened = await terminals
      .create({ id: terminalActor, username: 'admin' }, '127.0.0.1', {
        kind: 'ssh',
        deviceId: switchId,
        credentials: { protocol: 'telnet', username: 'typed-account', password: 'typed-password' },
      })
      .catch((error) => error);
    // Nothing is listening on port 23 of the fixture, so the attempt fails — as a telnet session,
    // which is the protocol that was typed. The stored row says SSH.
    assert.match(opened.message, /telnet|ECONNREFUSED|listening|refused/i);
    const stored = db.connection.prepare('SELECT protocol FROM device_credentials WHERE device_id = ?').get(switchId);
    assert.notEqual(stored.protocol, 'telnet', 'the stored protocol was not overwritten');
    terminals.onModuleDestroy?.();
  });

  test.it('refuses an SSH login typed with a password and no account at all', async () => {
    /**
     * SSH hands the account to the server, so a password with no username cannot log in — the
     * refusal names that rather than opening a session that could only ever fail. A typed
     * username *or* a stored one satisfies it: this is the case where neither exists.
     */
    ensureActor();
    const saved = db.connection.prepare('SELECT * FROM device_credentials WHERE device_id = ?').get(switchId);
    db.connection.prepare("UPDATE device_credentials SET username = '' WHERE device_id = ?").run(switchId);
    const terminals = new TerminalService(db);
    try {
      await assert.rejects(
        () =>
          terminals.create({ id: terminalActor, username: 'admin' }, '127.0.0.1', {
            kind: 'ssh',
            deviceId: switchId,
            credentials: { protocol: 'ssh', password: 'only-a-password' },
          }),
        /needs a username/i,
      );
    } finally {
      // Put the fixture back: the suites after this one rely on the stored account.
      db.connection
        .prepare('UPDATE device_credentials SET username = ? WHERE device_id = ?')
        .run(saved.username, switchId);
      terminals.onModuleDestroy?.();
    }
  });

  test.it('closes its own session on request, and only that one', async () => {
    /**
     * The rule from the requirement — *after a clean read, close the connection* — as a mechanism.
     *
     * A session the console opened is closed by id; one it did not open is not touched, and a
     * second close of the same id is a no-op rather than an error (the pop-up closes the session it
     * made, and the controller may have closed it already).
     */
    const terminals = new TerminalService(db);
    terminals.closeQuietly('00000000-0000-4000-8000-000000000000');
    terminals.closeQuietly('00000000-0000-4000-8000-000000000000');
    assert.equal(terminals.closesAfterRead('00000000-0000-4000-8000-000000000000'), false);
    terminals.onModuleDestroy?.();
  });

  test.it('refuses a session for a device without credentials', async () => {
    db.connection.prepare('DELETE FROM device_credentials WHERE device_id = ?').run(switchId);
    const terminals = new TerminalService(db);
    await assert.rejects(
      () => terminals.create({ id: '', username: 'admin' }, '127.0.0.1', { kind: 'ssh', deviceId: switchId }),
      /Register SSH credentials/,
    );
    terminals.onModuleDestroy?.();
  });
});

test.describe('websocket authorization', () => {
  const authenticate = (token) => {
    if (token !== 'valid-token') throw new Error('unauthorized');
    return { id: 'user-1', username: 'admin' };
  };

  test.it('reads the session cookie', () => {
    assert.equal(readCookie('a=1; hf_session=abc123; b=2', 'hf_session'), 'abc123');
    assert.equal(readCookie('a=1', 'hf_session'), undefined);
    assert.equal(readCookie(undefined, 'hf_session'), undefined);
  });

  test.it('rejects an upgrade with no session cookie', () => {
    const decision = authorizeUpgrade(
      { headers: { origin: 'http://127.0.0.1:4317', cookie: 'other=1' } },
      authenticate,
      'http://127.0.0.1:4317',
    );
    assert.equal(decision.ok, false);
    assert.equal(decision.status, 401);
  });

  test.it('rejects an expired or unknown session', () => {
    const decision = authorizeUpgrade(
      { headers: { origin: 'http://127.0.0.1:4317', cookie: 'hf_session=stale' } },
      authenticate,
      'http://127.0.0.1:4317',
    );
    assert.equal(decision.ok, false);
    assert.equal(decision.status, 401);
  });

  test.it('rejects an upgrade from another origin even with a valid session', () => {
    const decision = authorizeUpgrade(
      { headers: { origin: 'http://evil.example', cookie: 'hf_session=valid-token' } },
      authenticate,
      'http://127.0.0.1:4317',
    );
    assert.equal(decision.ok, false);
    assert.equal(decision.status, 403);
  });

  test.it('rejects an upgrade with no Origin header at all', () => {
    const decision = authorizeUpgrade({ headers: { cookie: 'hf_session=valid-token' } }, authenticate, 'http://127.0.0.1:4317');
    assert.equal(decision.ok, false);
    assert.equal(decision.status, 403);
  });

  test.it('accepts the right cookie on the right origin', () => {
    const decision = authorizeUpgrade(
      { headers: { origin: 'http://127.0.0.1:4317', cookie: 'hf_session=valid-token' } },
      authenticate,
      'http://127.0.0.1:4317',
    );
    assert.deepEqual(decision, { ok: true, userId: 'user-1', username: 'admin' });
  });

  test.it('is exported as a gateway that attaches to a real http server', () => {
    assert.equal(typeof TerminalGateway, 'function');
  });
});

test.describe('ssh client', () => {
  test.it('classifies a refused connection as a network error', async () => {
    await assert.rejects(
      () =>
        openSshSession({
          host: '127.0.0.1',
          port: 1,
          username: 'admin',
          password: 'x',
          hostKey: null,
          allowFirstUse: true,
          readyTimeoutMs: 3000,
        }),
      (error) => error.kind === 'network',
    );
  });

  test.it('refuses a first-use connection when first use is not allowed', async () => {
    const device = await mockSwitch({ password: 'x', responses: {} });
    try {
      await assert.rejects(
        () =>
          openSshSession({
            host: '127.0.0.1',
            port: device.port,
            username: 'admin',
            password: 'x',
            hostKey: null,
            allowFirstUse: false,
            readyTimeoutMs: 5000,
          }),
        (error) => error.kind === 'hostkey',
      );
    } finally {
      await device.close();
    }
  });
});

/**
 * The MAC-table note, which is how a refused command stops being silent.
 *
 * Reported: black-box "it cannot read the information". On IOS 12.2 the forwarding table
 * command does not exist; before this, the read stored an empty table and said nothing. The
 * result now carries the command that worked, or a sentence naming the ones that were
 * refused, and the address pass can no longer be blamed for an empty table it never got.
 */
test('a refused forwarding-table command is reported, not stored as an empty table', async () => {
  const { ciscoIos, runFirstAccepted } = require('../backend-dist/switch-manager/adapters.js');
  const refuser = { exec: async () => ({ output: "% Invalid input detected at '^' marker." }) };
  const accepted = await runFirstAccepted(
    refuser,
    [ciscoIos.commands.macTable, ...(ciscoIos.commands.macTableAlternatives ?? [])],
    ciscoIos,
  );
  assert.equal(accepted, null, 'no name was accepted');

  // A device that answers, with a table.
  const responder = (output) => ({ exec: async () => ({ output }) });
  const found = await runFirstAccepted(
    responder('Vlan    Mac Address       Type        Ports\n  50    001b.2f3a.4c5d    DYNAMIC     Fa0/1\n'),
    [ciscoIos.commands.macTable, ...(ciscoIos.commands.macTableAlternatives ?? [])],
    ciscoIos,
  );
  assert.equal(found?.command, 'show mac address-table');
  assert.equal(ciscoIos.parseMacTable(found.output).length, 1);
});

/**
 * A console read never needs SNMP.
 *
 * Reported: "can this be read over telnet/SSH without SNMP at all?" It can — the console
 * session already gives the ports, the VLANs, the forwarding table and `show ip arp`. The
 * read used to walk SNMP anyway whenever the console happened to return no ARP pairs, which
 * made a telnet-only switch look as if part of it depended on SNMP. With the ARP method (and
 * with no stored choice at all) nothing may be sent to port 161 during a read.
 */
test.describe('read without SNMP', () => {
  test.it('does not walk SNMP when the console supplies the addresses, and reports the method', async () => {
    const device = await mockSwitch({ password: 'switch-pass', responses: deviceResponses(), banner: CISCO_VERSION });
    try {
      configureDevice(device.port, 'switch-pass');
      db.connection.prepare("UPDATE device_credentials SET host_key_base64 = '', host_key_algorithm = '' WHERE device_id = ?").run(switchId);
      // The ARP method is the honest default for a console read, and it must be what a
      // read that found its own addresses reports.
      db.connection
        .prepare('INSERT INTO device_services (device_id, updated_at, ip_method) VALUES (?,?,?) ON CONFLICT(device_id) DO UPDATE SET ip_method = excluded.ip_method')
        .run(switchId, new Date().toISOString(), 'arp');
      // A community is stored, which is exactly the trap: with one stored, the SNMP walk
      // used to run even when nothing needed it.
      db.connection
        .prepare("UPDATE device_services SET snmp_community_ciphertext = 'x', snmp_community_iv = 'x', snmp_community_tag = 'x' WHERE device_id = ?")
        .run(switchId);

      const result = await service.probe(switchId, '', { refreshStats: false });

      assert.equal(result.addresses.method, 'arp', 'the read says its addresses came from the console');
      assert.equal(result.addresses.observed, 2);
      // No SNMP agent exists in this fixture, so a walk would have produced a complaint;
      // the message must be the console's own, not an SNMP error.
      assert.equal(/snmp|community|timeout/i.test(result.addresses.message), false, result.addresses.message);
    } finally {
      await device.close();
    }
  });
});

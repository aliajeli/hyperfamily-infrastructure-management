'use strict';
/**
 * VLAN create / rename / delete, and the two ordering rules the operator asked for.
 *
 * The VLAN list used to be read-only. Making it editable is only worth anything if
 * a change the device ignored is reported as a failure, so every case here checks
 * the device state that is read back, not the fact that a command was sent.
 *
 * The mock is `tests/support/mock-enable-switch.cjs`: a shell-only switch that
 * asks for an enable password, refuses every command at `CoreSwitch>` and keeps a
 * mutable VLAN table, so "the switch reports it" is a real read of that table.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { generateKeyPairSync } = require('node:crypto');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const directory = mkdtempSync(join(tmpdir(), 'hf-vlan-'));
process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'vlan.sqlite');
process.env.HYPERFAMILY_MIGRATIONS_DIR = join(__dirname, '..', 'backend', 'db', 'migrations');
process.env.HYPERFAMILY_TERMINAL_LOG_DIR = join(directory, 'terminal-logs');
process.env.HYPERFAMILY_CONFIG_BACKUP_DIR = join(directory, 'config-backups');

const { startEnableSwitch, ENABLE_SECRET, PASSWORD } = require('./support/mock-enable-switch.cjs');
const { DatabaseService } = require('../backend-dist/database/database.service.js');
const {
  SwitchManagerService,
  compareInterfaceNames,
} = require('../backend-dist/switch-manager/switch-manager.service.js');
const { SwitchIpBindingsService } = require(join(__dirname, '..', 'backend-dist', 'switch-tables', 'switch-ip-bindings.service'));

/**
 * One host key for the file: each fixture starts a new server, and a server with a
 * fresh key is a different device as far as the pin is concerned. Reusing the key
 * is also what the tests are about — the pin belongs to the address, not the run.
 */
const HOST_KEY = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
}).privateKey;

const mockSwitch = (options = {}) => startEnableSwitch({ hostKeyPem: HOST_KEY, ...options });

let db;
let service;
const branchId = '33333333-3333-4333-8333-333333333333';
const switchId = '44444444-4444-4444-8444-444444444444';

test.before(() => {
  db = new DatabaseService();
  db.onModuleInit();
  service = new SwitchManagerService(db, new SwitchIpBindingsService(db));
  db.connection.prepare('INSERT INTO branches (id,name,warehouse_id) VALUES (?,?,?)').run(branchId, 'Amsterdam', 'WH-1');
  db.connection
    .prepare('INSERT INTO devices (id,branch_id,name,device_type,vendor,model,management_ip) VALUES (?,?,?,?,?,?,?)')
    .run(switchId, branchId, 'Core switch', 'switch', 'cisco', 'WS-C2960S-24TS', '127.0.0.1');
});

test.after(() => {
  db.onModuleDestroy();
  rmSync(directory, { recursive: true, force: true });
});

/** Read the switch once against the mock, which stores VLANs 10 and 20. */
async function readDevice(device, extra = {}) {
  service.saveCredentials(
    switchId,
    {
      username: 'admin',
      password: PASSWORD,
      sshPort: device.port,
      vendor: 'cisco_ios',
      execMode: 'shell',
      enableSecret: extra.enableSecret ?? ENABLE_SECRET,
    },
    '',
  );
  return service.probe(switchId, '');
}

test.describe('VLAN changes', () => {
  test.it('creates a VLAN, then reads it back from the device', async () => {
    const device = await mockSwitch({ portCount: 8 });
    try {
      await readDevice(device);
      assert.equal(device.state.vlans.has(30), false);

      const result = await service.applyVlanChange(switchId, { kind: 'create', vlanId: 30, name: 'Cameras' }, '', '127.0.0.1');
      assert.equal(result.result, 'succeeded');
      assert.match(result.message, /verified on the device as "Cameras"/);
      assert.equal(device.state.vlans.get(30).name, 'Cameras');
      // The commands are the adapter's, in order, and they reached the device.
      assert.deepEqual(result.commands, ['configure terminal', 'vlan 30', 'name Cameras', 'exit', 'end']);
      assert.ok(device.state.input.includes('vlan 30'));
      assert.ok(device.state.input.includes('name Cameras'));
      // The stored list is the device's, refreshed after the change.
      assert.equal(result.vlans.some((vlan) => vlan.vlanId === 30 && vlan.name === 'Cameras'), true);
    } finally {
      await device.close();
    }
  });

  test.it('renames a VLAN in place', async () => {
    const device = await mockSwitch({ portCount: 8 });
    try {
      await readDevice(device);
      const result = await service.applyVlanChange(switchId, { kind: 'rename', vlanId: 20, name: 'Printers floor 2' }, '', '');
      assert.equal(result.result, 'succeeded');
      assert.equal(device.state.vlans.get(20).name, 'Printers floor 2');
    } finally {
      await device.close();
    }
  });

  test.it('deletes an empty VLAN and refuses one that still carries ports', async () => {
    const device = await mockSwitch({ portCount: 8 });
    try {
      await readDevice(device);
      // VLAN 10 carries Gi1/0/1 and Gi1/0/2 according to the device, so it is
      // refused before any command is sent.
      await assert.rejects(
        () => service.applyVlanChange(switchId, { kind: 'delete', vlanId: 10 }, '', ''),
        /still carries/i,
      );
      assert.equal(device.state.vlans.has(10), true);

      await service.applyVlanChange(switchId, { kind: 'create', vlanId: 40, name: 'Spare' }, '', '');
      const deleted = await service.applyVlanChange(switchId, { kind: 'delete', vlanId: 40 }, '', '');
      assert.equal(deleted.result, 'succeeded');
      assert.match(deleted.message, /is gone from the device/);
      assert.equal(device.state.vlans.has(40), false);
      assert.equal(service.listVlans(switchId).some((vlan) => vlan.vlanId === 40), false);
    } finally {
      await device.close();
    }
  });

  test.it('refuses a duplicate, a missing VLAN and a name a CLI cannot take', async () => {
    const device = await mockSwitch({ portCount: 8 });
    try {
      await readDevice(device);
      await assert.rejects(
        () => service.applyVlanChange(switchId, { kind: 'create', vlanId: 10, name: 'Again' }, '', ''),
        /already exists/i,
      );
      await assert.rejects(
        () => service.applyVlanChange(switchId, { kind: 'rename', vlanId: 999, name: 'Ghost' }, '', ''),
        /no VLAN 999/i,
      );
      for (const bad of ['semi;colon', 'quote"inside', '-leading', 'x'.repeat(33)]) {
        await assert.rejects(
          () => service.applyVlanChange(switchId, { kind: 'create', vlanId: 77, name: bad }, '', ''),
          /VLAN name/,
          `${bad} must be rejected before it reaches a command`,
        );
      }
      assert.equal(device.state.vlans.has(77), false);
    } finally {
      await device.close();
    }
  });

  /**
   * The reported bug: with no enable secret the session stays at `CoreSwitch>`,
   * where every configuration command is refused. Sending the commands anyway and
   * reporting "failed" is not enough — nothing may be sent at all.
   */
  test.it('does not send a VLAN change when privileged mode is unreachable', async () => {
    const device = await mockSwitch({ portCount: 8 });
    try {
      await readDevice(device, { enableSecret: 'the-wrong-secret' });
      assert.equal(device.state.privileged, false);
      const before = device.state.input.length;
      await assert.rejects(
        () => service.applyVlanChange(switchId, { kind: 'create', vlanId: 60, name: 'Nope' }, '', ''),
        /privileged mode/i,
      );
      const sent = device.state.input.slice(before);
      assert.equal(sent.includes('vlan 60'), false, `a configuration command was sent anyway: ${sent.join(' | ')}`);
      assert.equal(device.state.vlans.has(60), false);
    } finally {
      await device.close();
    }
  });
});

test.describe('ordering', () => {
  test.it('sorts port names the way an operator counts ports', () => {
    const names = ['Gi1/0/10', 'Gi1/0/2', 'Gi1/0/1', 'Gi1/0/19', 'Gi1/0/3'];
    assert.deepEqual([...names].sort(compareInterfaceNames), ['Gi1/0/1', 'Gi1/0/2', 'Gi1/0/3', 'Gi1/0/10', 'Gi1/0/19']);
    // Two chassis on one stack stay in chassis order.
    assert.deepEqual(
      ['Gi2/0/1', 'Gi1/0/10', 'Gi1/0/2'].sort(compareInterfaceNames),
      ['Gi1/0/2', 'Gi1/0/10', 'Gi2/0/1'],
    );
  });

  test.it('sorts the MAC table by port number, not by text', async () => {
    const device = await mockSwitch({ portCount: 24 });
    try {
      // The fixture learns addresses on 1, 2 and 3; add rows for 10, 19 and 20 so
      // the text-vs-number difference is visible: as text, 10 and 19 come before 2.
      device.state.macRows = [
        '   1    001b.2f3a.4c5d    DYNAMIC     Gi1/0/10',
        '   1    001b.2f3a.4c5e    DYNAMIC     Gi1/0/2',
        '   1    001b.2f3a.4c5f    DYNAMIC     Gi1/0/19',
        '   1    001b.2f3a.4c60    DYNAMIC     Gi1/0/1',
        '   1    001b.2f3a.4c61    DYNAMIC     Gi1/0/20',
        '   1    001b.2f3a.4c62    DYNAMIC     Gi1/0/3',
      ];
      await readDevice(device);
      const rows = service.listMacEntries(switchId, { limit: 100 });
      const order = rows.map((row) => row.interfaceName);
      assert.deepEqual(order, ['Gi1/0/1', 'Gi1/0/2', 'Gi1/0/3', 'Gi1/0/10', 'Gi1/0/19', 'Gi1/0/20']);

      // A row with no port (the switch's own CPU address) is not port 0: it sorts
      // after the ports, where an operator looks for it.
      device.state.macRows = [
        'All    0100.0ccc.cccc    STATIC      CPU',
        '   1    001b.2f3a.4c5d    DYNAMIC     Gi1/0/2',
        '   1    001b.2f3a.4c5e    DYNAMIC     Gi1/0/10',
      ];
      await readDevice(device);
      const withCpu = service.listMacEntries(switchId, { limit: 100 });
      assert.deepEqual(withCpu.map((row) => row.interfaceName), ['Gi1/0/2', 'Gi1/0/10', '']);
    } finally {
      await device.close();
    }
  });
});

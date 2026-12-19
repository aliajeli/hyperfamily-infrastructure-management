'use strict';
/**
 * Switch ports: operator-maintained rows stay separate from live switch observations.
 *
 * Full Cisco IOS-XE inventory is collected through Switch Manager → Read device.
 * SNMP monitoring is a separate, read-only source for interface status and counters.
 * The legacy port-discovery route is retained only to explain the current workflows.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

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
    const { SwitchPortsService } = require('../backend-dist/switch-tables/switch-ports.service');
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
    const { SwitchPortsService } = require('../backend-dist/switch-tables/switch-ports.service');
    const service = new SwitchPortsService(db);
    const deviceId = seedSwitch(db, { type: 'router' });
    assert.throws(() => service.list(deviceId), /type Switch/);
    assert.throws(() => service.create(deviceId, { portNumber: 1 }, ACTOR), /type Switch/);
  } finally {
    cleanup();
  }
});

/**
 * The legacy route explains the current separation between CLI inventory and SNMP observations.
 * It must not mutate operator-maintained port rows.
 */
test('legacy port discovery explains the CLI and SNMP workflows, and changes nothing', async () => {
  const { db, cleanup } = freshDatabase();
  try {
    const { SwitchPortsService } = require('../backend-dist/switch-tables/switch-ports.service');
    const service = new SwitchPortsService(db);
    const deviceId = seedSwitch(db);
    service.create(deviceId, { portNumber: 1, name: 'keep me' }, ACTOR);
    await assert.rejects(() => service.discover(deviceId), /Read device.*Read SNMP/);
    assert.equal(service.list(deviceId).length, 1);
    assert.equal(service.list(deviceId)[0].name, 'keep me');
  } finally {
    cleanup();
  }
});

'use strict';
/**
 * Switch ports: the manual rows, and the one place a device's ports come from now.
 *
 * SNMP was removed on request ("if it is not needed at all, remove it"): the port table is
 * read by the console in the session the operator already logged in, so this suite covers the
 * rows an operator types, the removal of the SNMP discovery, and the address table that used
 * to be read over SNMP.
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
 * The SNMP discovery is gone, and says where the ports come from instead.
 *
 * Reported: *if SNMP is not needed at all, remove it.* The port table already comes from the
 * switch's own CLI in the terminal session — the same session the operator logs in by hand —
 * so the button that needed a community string, an agent and UDP/161 was a second way to learn
 * the same thing that could only fail. A failure leaves every row untouched.
 */
test('the SNMP port discovery is refused with the reason, and changes nothing', async () => {
  const { db, cleanup } = freshDatabase();
  try {
    const { SwitchPortsService } = require('../backend-dist/switch-tables/switch-ports.service');
    const service = new SwitchPortsService(db);
    const deviceId = seedSwitch(db);
    service.create(deviceId, { portNumber: 1, name: 'keep me' }, ACTOR);
    await assert.rejects(() => service.discover(deviceId), /Read switch/);
    assert.equal(service.list(deviceId).length, 1);
    assert.equal(service.list(deviceId)[0].name, 'keep me');
  } finally {
    cleanup();
  }
});

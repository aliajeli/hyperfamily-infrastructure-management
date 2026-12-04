'use strict';
/**
 * Device status is measured, not typed.
 *
 * These tests lock in the contract that replaced the manual Status dropdown:
 *
 * 1. an ICMP result is written to `devices.status` by the probe itself,
 * 2. a probe *error* (no ping binary, spawn failure) is `warning`, never
 *    `offline`, because it is evidence about the monitoring host,
 * 3. `maintenance` is an operator pin that a measurement must not overwrite,
 * 4. the API rejects a hand-typed `online`/`warning`/`offline`,
 * 5. a device with no management IP stays `unknown` and is never probed.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { MonitoringService } = require('../backend-dist/monitoring/monitoring.service');
const { InventoryService } = require('../backend-dist/inventory/inventory.service');
const { InventoryMutationService } = require('../backend-dist/inventory/inventory.mutations');
const { statusForProbeResult, isOperatorSettableStatus } = require('../backend-dist/inventory/device-status');

const MIGRATIONS = [
  '0001_core.sql',
  '0002_persistent_auth_rate_limits.sql',
  '0003_monitoring_checks.sql',
  '0004_monitoring_schedule.sql',
  '0005_router_monitoring_history.sql',
  '0006_router_monitoring_schedule.sql',
  '0007_monitoring_intervals_and_retention.sql',
  '0010_device_status_automation.sql',
];

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-status-'));
  const db = new Database(path.join(dir, 'status.sqlite'));
  db.pragma('foreign_keys = ON');
  for (const file of MIGRATIONS) {
    db.exec(fs.readFileSync(path.join(__dirname, '..', 'backend', 'db', 'migrations', file), 'utf8'));
  }
  const actor = '00000000-0000-4000-8000-000000000001';
  db.prepare('INSERT INTO app_users(id,username,password_hash) VALUES(?,?,?)').run(actor, 'admin', 'hash');
  const branchId = '00000000-0000-4000-8000-000000000002';
  db.prepare('INSERT INTO branches(id,name) VALUES(?,?)').run(branchId, 'Status Branch');
  const monitoring = new MonitoringService({ connection: db });
  return {
    db,
    actor,
    branchId,
    monitoring,
    inventory: new InventoryService({ connection: db }, monitoring),
    mutations: new InventoryMutationService({ connection: db }),
    close() {
      monitoring.onModuleDestroy();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const insertDevice = (f, id, type, name, ip, extra = {}) => {
  f.db
    .prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip,status) VALUES(?,?,?,?,?,?)')
    .run(id, f.branchId, type, name, ip, extra.status ?? 'unknown');
};
const statusOf = (f, id) => f.db.prepare('SELECT status,last_checked_at FROM devices WHERE id=?').get(id);

test('a probe result is written to the device status with a measurement timestamp', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const online = '00000000-0000-4000-8000-000000000010';
  const offline = '00000000-0000-4000-8000-000000000011';
  insertDevice(f, online, 'switch', 'Up switch', '192.0.2.1');
  insertDevice(f, offline, 'switch', 'Down switch', '192.0.2.2');
  f.monitoring.probe = async (ip) =>
    ip.endsWith('.1')
      ? { result: 'reachable', latencyMs: 3, detail: 'ICMP echo reply received.' }
      : { result: 'unreachable', latencyMs: null, detail: 'No ICMP echo reply received.' };

  await f.monitoring.checkRegisteredDevices([online, offline], f.actor);

  assert.equal(statusOf(f, online).status, 'online');
  assert.equal(statusOf(f, offline).status, 'offline');
  assert.ok(Date.parse(statusOf(f, online).last_checked_at), 'a measured status carries its timestamp');
  // The audit trail records the derived status, not just the raw ping result.
  const audit = f.db
    .prepare("SELECT details_json FROM audit_events WHERE action='monitoring.icmp_checked' AND entity_id=?")
    .get(online);
  assert.equal(JSON.parse(audit.details_json).status, 'online');
});

test('a probe error reports warning, never offline', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const id = '00000000-0000-4000-8000-000000000012';
  insertDevice(f, id, 'client', 'No ping tool', '192.0.2.9');
  f.monitoring.probe = async () => ({ result: 'error', latencyMs: null, detail: 'Ping utility is unavailable.' });

  await f.monitoring.checkRegisteredDevices([id], f.actor);

  assert.equal(statusOf(f, id).status, 'warning');
  assert.equal(statusForProbeResult('error'), 'warning');
  assert.equal(statusForProbeResult('unreachable'), 'offline');
  assert.equal(statusForProbeResult('reachable'), 'online');
});

test('maintenance is an operator pin that a measurement must not overwrite', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const id = '00000000-0000-4000-8000-000000000013';
  insertDevice(f, id, 'printer', 'Serviced printer', '192.0.2.20', { status: 'maintenance' });
  f.monitoring.probe = async () => ({ result: 'unreachable', latencyMs: null, detail: 'No ICMP echo reply received.' });

  await f.monitoring.checkRegisteredDevices([id], f.actor);

  assert.equal(statusOf(f, id).status, 'maintenance', 'a pinned device keeps its operator status');
  // The measurement itself is still recorded, so the pin hides nothing.
  assert.equal(f.monitoring.listLatest().length, 1);
  assert.equal(f.monitoring.listLatest()[0].result, 'unreachable');
});

test('the API rejects a hand-typed measured status and accepts maintenance', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const created = f.inventory.createDevice(
    { branchId: f.branchId, name: 'NVR', deviceType: 'nvr', managementIp: '192.0.2.30' },
    f.actor,
  );
  assert.equal(created.status, 'unknown', 'a new device is never born "online"');

  for (const text of ['online', 'warning', 'offline']) {
    assert.throws(
      () => f.inventory.createDevice({ branchId: f.branchId, name: 'X', deviceType: 'router', status: text }, f.actor),
      /measured automatically/i,
      `${text} must not be accepted on create`,
    );
    assert.throws(
      () => f.mutations.updateDevice(created.id, { status: text }, f.actor),
      /measured automatically/i,
      `${text} must not be accepted on update`,
    );
  }

  const pinned = f.mutations.updateDevice(created.id, { status: 'maintenance' }, f.actor);
  assert.equal(pinned.status, 'maintenance');
  const released = f.mutations.updateDevice(created.id, { status: 'unknown' }, f.actor);
  assert.equal(released.status, 'unknown');
  assert.equal(isOperatorSettableStatus('maintenance'), true);
  assert.equal(isOperatorSettableStatus('online'), false);
});

test('a device with no management IP stays unknown and is never probed', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  let probes = 0;
  f.monitoring.probe = async () => {
    probes += 1;
    return { result: 'reachable', latencyMs: 1, detail: 'reply' };
  };
  const id = '00000000-0000-4000-8000-000000000014';
  insertDevice(f, id, 'scale', 'Unaddressed scale', '');

  await f.monitoring.checkRegisteredDevices(undefined, f.actor);

  assert.equal(probes, 0);
  assert.equal(statusOf(f, id).status, 'unknown');
});

test('a router with a malformed address does not abort the other-device scheduled run', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const good = '00000000-0000-4000-8000-000000000015';
  const bad = '00000000-0000-4000-8000-000000000016';
  insertDevice(f, good, 'switch', 'Good switch', '192.0.2.40');
  insertDevice(f, bad, 'client', 'Bad address', '999.1.1.1');
  f.monitoring.probe = async () => ({ result: 'reachable', latencyMs: 1, detail: 'reply' });
  f.db
    .prepare('UPDATE monitoring_schedule SET enabled=1,interval_seconds=1,next_run_at=? WHERE id=1')
    .run(new Date(Date.now() - 1000).toISOString());

  await f.monitoring.runScheduledCheck();

  assert.equal(statusOf(f, good).status, 'online');
  assert.equal(statusOf(f, bad).status, 'unknown');
  assert.equal(f.monitoring.getSchedule().lastError, '');
});

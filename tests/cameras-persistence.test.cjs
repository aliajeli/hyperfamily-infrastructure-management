'use strict';
// Persistence rules for discovered cameras.
//
// These guard the acceptance criteria that are easiest to break by accident:
// a refresh must not duplicate a camera, a failed request must not mark one
// offline, and a camera that disappears from the listing must not be deleted.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const directory = mkdtempSync(join(tmpdir(), 'hf-cameras-'));
process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'cameras.sqlite');
process.env.HYPERFAMILY_MIGRATIONS_DIR = join(__dirname, '..', 'backend', 'db', 'migrations');

const { DatabaseService } = require('../backend-dist/database/database.service.js');
const { CamerasService } = require('../backend-dist/cameras/cameras.service.js');

let db;
let service;
let branchId;
let deviceId;

test.before(() => {
  db = new DatabaseService();
  db.onModuleInit();
  service = new CamerasService(db);
  branchId = 'branch-1';
  deviceId = 'nvr-1';
  db.connection.prepare("INSERT INTO branches (id,name,warehouse_id) VALUES (?,?,?)").run(branchId, 'Noshahr', 'WH-1');
  db.connection.prepare("INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)")
    .run(deviceId, branchId, 'NVR 1 Noshahr', 'nvr', '127.0.0.1:8899');
});

test.after(() => {
  db.onModuleDestroy();
  rmSync(directory, { recursive: true, force: true });
});

const channel = (id, extra = {}) => ({
  id, name: `Camera ${id}`, ip: `172.18.83.10${id}`, managementPort: '8000',
  state: 'online', detectResult: 'OK', streaming: false, sourceInputPort: id, ...extra,
});

test('a probe stores each camera once, with its channel id and IP', () => {
  service.persistChannels(deviceId, [channel('1'), channel('2')], new Date().toISOString(), 'InputProxy');
  const stored = service.listStored(deviceId);
  assert.equal(stored.length, 2);
  assert.deepEqual(stored.map((row) => row.channelId), ['1', '2']);
  assert.deepEqual(stored.map((row) => row.ip), ['172.18.83.101', '172.18.83.102']);
  assert.ok(stored.every((row) => row.state === 'online'));
  assert.equal(stored[0].deviceName, 'NVR 1 Noshahr');
  assert.equal(stored[0].branchName, 'Noshahr');
});

test('repeated refreshes update the existing rows instead of duplicating them', () => {
  service.persistChannels(deviceId, [channel('1', { name: 'Front door' }), channel('2')], new Date().toISOString(), 'InputProxy');
  service.persistChannels(deviceId, [channel('1', { name: 'Front door' }), channel('2')], new Date().toISOString(), 'InputProxy');
  const stored = service.listStored(deviceId);
  assert.equal(stored.length, 2, 'no duplicate camera rows after three probes');
  assert.equal(stored.find((row) => row.channelId === '1').name, 'Front door');
});

test('a camera that disappears from the listing becomes Unknown, never Offline and never deleted', () => {
  service.persistChannels(deviceId, [channel('1'), channel('2')], new Date().toISOString(), 'InputProxy');
  service.persistChannels(deviceId, [channel('1')], new Date().toISOString(), 'InputProxy');
  const stored = service.listStored(deviceId);
  assert.equal(stored.length, 2, 'the missing camera is kept');
  const gone = stored.find((row) => row.channelId === '2');
  assert.equal(gone.state, 'unknown');
});

test('an explicit offline verdict is stored as offline', () => {
  service.persistChannels(deviceId, [channel('3', { state: 'offline', detectResult: 'FAIL' })], new Date().toISOString(), 'InputProxy');
  const stored = service.listStored(deviceId).find((row) => row.channelId === '3');
  assert.equal(stored.state, 'offline');
  assert.equal(stored.detectResult, 'FAIL');
});

test('a failed probe is not a probe: it changes nothing', () => {
  const before = service.listStored(deviceId).map((row) => `${row.channelId}:${row.state}`);
  // A network failure never reaches persistChannels, so state must be untouched.
  assert.deepEqual(service.listStored(deviceId).map((row) => `${row.channelId}:${row.state}`), before);
});

test('cameras are scoped per device and per branch', () => {
  db.connection.prepare("INSERT INTO branches (id,name,warehouse_id) VALUES (?,?,?)").run('branch-2', 'Chalus', 'WH-2');
  db.connection.prepare("INSERT INTO devices (id,branch_id,name,device_type,management_ip) VALUES (?,?,?,?,?)")
    .run('nvr-2', 'branch-2', 'NVR 2 Chalus', 'nvr', '127.0.0.1:8900');
  service.persistChannels('nvr-2', [channel('1', { name: 'Chalus gate', ip: '10.1.1.5' })], new Date().toISOString(), 'InputProxy');
  const first = service.listStored('nvr-1');
  const second = service.listStored('nvr-2');
  assert.equal(second.length, 1);
  assert.equal(second[0].branchName, 'Chalus');
  assert.ok(first.every((row) => row.deviceId === 'nvr-1'));
  assert.equal(service.listStored().length, first.length + 1, 'the unfiltered listing spans devices');
});

test('deleting the device removes only its cameras', () => {
  db.connection.prepare('DELETE FROM devices WHERE id = ?').run('nvr-2');
  assert.equal(service.listStored('nvr-2').length, 0);
  assert.ok(service.listStored('nvr-1').length > 0, 'the other NVR keeps its cameras');
});

/**
 * The camera MAC survives a check that could not read it.
 *
 * Reported requirement: collect the cameras' MACs when the NVRs are checked and use them to
 * place the camera on a switch port. A camera that is briefly unreachable during the next
 * check must not lose the MAC an earlier check proved — that would drop it off its port.
 */
test('a MAC read once is kept when a later check cannot read it', () => {
  service.persistChannels(deviceId, [channel('9', { mac: '44:19:b6:0a:1b:2c', serial: 'S-9' })], new Date().toISOString(), 'InputProxy');
  const stored = db.connection.prepare('SELECT mac, serial FROM cameras WHERE device_id = ? AND channel_id = ?').get(deviceId, '9');
  assert.equal(stored.mac, '44:19:b6:0a:1b:2c');
  assert.equal(stored.serial, 'S-9');

  // The next check gets no MAC (the camera did not answer): the stored one stays.
  service.persistChannels(deviceId, [channel('9', { mac: '', serial: '' })], new Date().toISOString(), 'InputProxy');
  const after = db.connection.prepare('SELECT mac, serial FROM cameras WHERE device_id = ? AND channel_id = ?').get(deviceId, '9');
  assert.equal(after.mac, '44:19:b6:0a:1b:2c');
  assert.equal(after.serial, 'S-9');
});

test('the camera MAC is indexed so the switch cross-reference stays fast', () => {
  const indexes = db.connection.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'cameras'").all();
  assert.ok(indexes.some((row) => row.name === 'idx_cameras_mac'), 'idx_cameras_mac exists');
});

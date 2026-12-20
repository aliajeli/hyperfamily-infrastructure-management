'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-device-access-'));
process.env.HYPERFAMILY_DATABASE_PATH = path.join(directory, 'device-access.sqlite');
process.env.HYPERFAMILY_MIGRATIONS_DIR = path.join(__dirname, '..', 'backend', 'db', 'migrations');

const { DatabaseService } = require('../backend-dist/database/database.service.js');
const { DeviceAccessService } = require('../backend-dist/device-access/device-access.service.js');

let db;
let service;
const actor = '00000000-0000-4000-8000-000000000101';

function validPe() {
  const bytes = Buffer.alloc(512);
  bytes.write('MZ', 0, 'ascii');
  bytes.writeUInt32LE(0x80, 0x3c);
  bytes.write('PE\u0000\u0000', 0x80, 'binary');
  return bytes;
}

test.before(() => {
  db = new DatabaseService();
  db.onModuleInit();
  service = new DeviceAccessService(db);
  db.connection.prepare('INSERT INTO app_users(id,username,password_hash) VALUES(?,?,?)')
    .run(actor, 'device-access-test', 'unused');
  db.connection.prepare('INSERT INTO branches(id,name) VALUES(?,?)')
    .run('branch-device-access', 'Device Access Test');
  db.connection.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)')
    .run('router-device-access', 'branch-device-access', 'router', 'Test Router', '172.18.168.1');
});

test.after(() => {
  if (db) db.onModuleDestroy();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('the browser-uploaded Winbox executable is validated, stored locally and used by launch', async () => {
  const bytes = validPe();
  const saved = await service.uploadWinbox({ originalname: 'winbox64.exe', buffer: bytes }, actor);

  assert.equal(saved.configured, true);
  assert.equal(saved.fileName, 'winbox64.exe');
  assert.equal(saved.size, bytes.length);
  assert.match(saved.sha256, /^[a-f0-9]{64}$/);
  assert.match(saved.winboxPath, /winbox64\.exe$/i);
  assert.deepEqual(fs.readFileSync(saved.winboxPath), bytes);

  const launch = service.launch('router-device-access');
  const target = new URL(launch.uri);
  assert.equal(target.protocol, 'hyperfamily-winbox:');
  assert.equal(target.hostname, 'launch');
  assert.equal(target.searchParams.get('exe'), saved.winboxPath);
  assert.equal(target.searchParams.get('ip'), '172.18.168.1');
  assert.equal(target.searchParams.get('port'), '2121');
});

test('invalid file names and non-PE content are rejected without changing the configured path', async () => {
  const before = service.settings().winboxPath;
  await assert.rejects(
    service.uploadWinbox({ originalname: 'not-winbox.exe', buffer: validPe() }, actor),
    /Select winbox\.exe or winbox64\.exe/i,
  );
  await assert.rejects(
    service.uploadWinbox({ originalname: 'winbox.exe', buffer: Buffer.from('not a Windows executable') }, actor),
    /valid Windows executable/i,
  );
  assert.equal(service.settings().winboxPath, before);
});

test('a new upload replaces and removes only the previous app-managed executable', async () => {
  const previous = service.settings().winboxPath;
  const next = await service.uploadWinbox({ originalname: 'winbox.exe', buffer: validPe() }, actor);
  assert.notEqual(next.winboxPath, previous);
  assert.equal(fs.existsSync(previous), false);
  assert.equal(fs.existsSync(next.winboxPath), true);
  assert.equal(path.basename(next.winboxPath), 'winbox.exe');
});

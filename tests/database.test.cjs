const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { createDatabase, DEFAULT_BRANCHES } = require('../electron/database.cjs');

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperfamily-db-'));
  const databasePath = path.join(directory, 'test.sqlite');
  const migrationPath = path.join(__dirname, '..', 'backend', 'db', 'migrations', '0001_core.sql');
  const database = createDatabase({ databasePath, migrationPath });
  return {
    directory, databasePath, database,
    close() { database.close(); fs.rmSync(directory, { recursive: true, force: true }); }
  };
}
test('creates a WAL database, enables foreign keys and seeds branches once', t => {
  const f = fixture();
  t.after(() => f.close());
  const status = f.database.getStatus();
  assert.equal(status.ready, true);
  assert.equal(status.engine, 'SQLite');
  assert.equal(status.journalMode.toLowerCase(), 'wal');
  assert.equal(status.foreignKeys, true);
  assert.equal(status.branchCount, DEFAULT_BRANCHES.length);
  assert.deepEqual(f.database.listBranches().map(branch => branch.id), DEFAULT_BRANCHES.map(branch => branch.id));
});
test('creates and updates a branch and persists it after reopening the database', t => {
  const f = fixture();
  t.after(() => { try { f.database.close(); } catch {} fs.rmSync(f.directory, { recursive: true, force: true }); });
  const created = f.database.saveBranch({
    id: '', name: 'Tehran North', warehouseId: 'WH-007',
    manager: 'Test Manager', managerPhone: '02100000000',
    deputy: 'Deputy', deputyPhone: '02100000001', links: ['WAN-A', 'WAN-B', '']
  });
  assert.equal(created.id, 'BR-007');
  assert.deepEqual(created.links, ['WAN-A', 'WAN-B', '']);
  f.database.saveBranch({ ...created, name: 'Tehran North Updated' });
  f.database.close();
  const reopened = createDatabase({ databasePath: f.databasePath, migrationPath: path.join(__dirname, '..', 'backend', 'db', 'migrations', '0001_core.sql') });
  assert.equal(reopened.listBranches().find(branch => branch.id === 'BR-007').name, 'Tehran North Updated');
  reopened.close();
});
test('rejects duplicate branch names case-insensitively', t => {
  const f = fixture();
  t.after(() => f.close());
  assert.throws(() => f.database.saveBranch({
    name: 'tehran CENTRAL', warehouseId: '', manager: '', managerPhone: '',
    deputy: '', deputyPhone: '', links: ['', '', '']
  }), /already exists/i);
  assert.equal(f.database.listBranches().length, DEFAULT_BRANCHES.length);
});
test('prevents deleting a branch while a device references it', t => {
  const f = fixture();
  t.after(() => f.close());
  const raw = new Database(f.databasePath);
  raw.pragma('foreign_keys = ON');
  raw.prepare('INSERT INTO devices (id, branch_id, device_type, name) VALUES (?, ?, ?, ?)')
    .run('TEST-DEVICE', 'BR-001', 'router', 'Test Router');
  raw.close();
  assert.deepEqual(f.database.deleteBranch('BR-001'), { deleted: false, reason: 'branch_has_devices' });
  assert.equal(f.database.listBranches().some(branch => branch.id === 'BR-001'), true);
});
test('writes audit events for branch create, update and delete', t => {
  const f = fixture();
  t.after(() => f.close());
  const created = f.database.saveBranch({
    name: 'Test Branch', warehouseId: '', manager: '', managerPhone: '',
    deputy: '', deputyPhone: '', links: ['', '', '']
  });
  f.database.saveBranch({ ...created, manager: 'Updated Manager' });
  assert.deepEqual(f.database.deleteBranch(created.id), { deleted: true });
  const raw = new Database(f.databasePath);
  const rows = raw.prepare('SELECT action FROM audit_events WHERE entity_type = ? ORDER BY created_at, rowid').all('branch');
  raw.close();
  assert.deepEqual(rows.map(row => row.action), ['branch.created', 'branch.updated', 'branch.deleted']);
});
test('imports existing browser branch data exactly once', t => {
  const f = fixture();
  t.after(() => f.close());
  const legacy = [{ id: 'BR-001', name: 'Legacy Main', warehouseId: 'WH-X', manager: 'Legacy', managerPhone: '', deputy: '', deputyPhone: '', links: ['L1', '', ''] }];
  assert.deepEqual(f.database.importLegacyBranches(legacy), { imported: true, count: 1 });
  assert.equal(f.database.listBranches()[0].name, 'Legacy Main');
  assert.deepEqual(f.database.importLegacyBranches([{ ...legacy[0], name: 'Should Not Replace' }]), { imported: false, count: 1 });
  assert.equal(f.database.listBranches()[0].name, 'Legacy Main');
});
test('reset restores sample branches', t => {
  const f = fixture();
  t.after(() => f.close());
  f.database.saveBranch({ name: 'Temporary', warehouseId: '', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] });
  const result = f.database.resetBranches();
  assert.equal(result.reset, true);
  assert.equal(result.branches.length, DEFAULT_BRANCHES.length);
});

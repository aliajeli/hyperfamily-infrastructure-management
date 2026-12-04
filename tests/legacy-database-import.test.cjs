'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { createDatabase } = require('../electron/database.cjs');
const { importLegacyDatabase } = require('../scripts/import-legacy-database.cjs');

const migrationPath = path.join(__dirname, '..', 'backend', 'db', 'migrations', '0001_core.sql');

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperfamily-legacy-import-'));
  const sourcePath = path.join(directory, 'legacy.sqlite');
  const targetPath = path.join(directory, 'target.sqlite');
  const backupDirectory = path.join(directory, 'backups');

  const legacy = createDatabase({ databasePath: sourcePath, migrationPath });
  legacy.saveBranch({
    id: 'BR-LEGACY', name: 'Legacy Branch', warehouseId: 'WH-LEGACY',
    manager: 'Legacy Manager', managerPhone: '02100000000',
    deputy: 'Legacy Deputy', deputyPhone: '02100000001',
    links: ['WAN-A', 'WAN-B', 'WAN-C']
  });
  const switchDevice = legacy.saveDevice({
    id: 'SW-LEGACY', name: 'Legacy Switch', type: 'Switch',
    branch: 'Legacy Branch', ip: '10.77.0.2', status: 'Online',
    vendor: 'MikroTik', model: 'CRS326'
  });
  legacy.saveSwitchPort({
    id: 'SW-LEGACY-P001', deviceId: switchDevice.id, portNumber: 1,
    name: 'Uplink', status: 'Up', vlanId: 7, ipAddress: '10.77.0.1',
    details: 'Legacy uplink'
  });
  legacy.close();

  const target = new Database(targetPath);
  target.pragma('foreign_keys = ON');
  target.exec(fs.readFileSync(migrationPath, 'utf8'));
  target.close();

  return {
    directory, sourcePath, targetPath, backupDirectory,
    close() { fs.rmSync(directory, { recursive: true, force: true }); }
  };
}

test('backs up and imports legacy inventory without modifying the source database', async t => {
  const f = fixture();
  t.after(() => f.close());

  const before = new Database(f.sourcePath, { readonly: true });
  const sourceCounts = {
    branches: before.prepare('SELECT COUNT(*) AS count FROM branches').get().count,
    devices: before.prepare('SELECT COUNT(*) AS count FROM devices').get().count,
    ports: before.prepare('SELECT COUNT(*) AS count FROM device_ports').get().count,
    auditEvents: before.prepare('SELECT COUNT(*) AS count FROM audit_events').get().count
  };
  before.close();

  const result = await importLegacyDatabase({
    sourcePath: f.sourcePath, targetPath: f.targetPath, backupDirectory: f.backupDirectory
  });

  assert.equal(result.imported, true);
  assert.equal(result.counts.source.branches, sourceCounts.branches);
  assert.equal(result.counts.source.devices, sourceCounts.devices);
  assert.equal(result.counts.source.device_ports, sourceCounts.ports);
  assert.equal(result.counts.source.audit_events, sourceCounts.auditEvents);
  assert.equal(result.counts.target.branches, sourceCounts.branches);
  assert.equal(result.counts.target.devices, sourceCounts.devices);
  assert.equal(result.counts.target.device_ports, sourceCounts.ports);
  assert.equal(result.counts.target.audit_events, sourceCounts.auditEvents);
  assert.equal(fs.existsSync(result.backupPath), true);

  const target = new Database(f.targetPath, { readonly: true });
  assert.equal(target.prepare('SELECT name FROM branches WHERE id = ?').get('BR-LEGACY').name, 'Legacy Branch');
  assert.equal(target.prepare('SELECT management_ip FROM devices WHERE id = ?').get('SW-LEGACY').management_ip, '10.77.0.2');
  assert.equal(target.prepare('SELECT name FROM device_ports WHERE id = ?').get('SW-LEGACY-P001').name, 'Uplink');
  assert.equal(target.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE id LIKE 'legacy:%'").get().count, sourceCounts.auditEvents);
  assert.equal(target.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = ?').get('0002_legacy_database_import').count, 1);
  assert.deepEqual(target.pragma('foreign_key_check'), []);
  target.close();

  const sourceAfter = new Database(f.sourcePath, { readonly: true });
  assert.equal(sourceAfter.prepare('SELECT name FROM branches WHERE id = ?').get('BR-LEGACY').name, 'Legacy Branch');
  sourceAfter.close();
});

test('is idempotent and does not create another backup after a completed import', async t => {
  const f = fixture();
  t.after(() => f.close());
  const first = await importLegacyDatabase({
    sourcePath: f.sourcePath, targetPath: f.targetPath, backupDirectory: f.backupDirectory
  });
  const second = await importLegacyDatabase({
    sourcePath: f.sourcePath, targetPath: f.targetPath, backupDirectory: f.backupDirectory
  });
  assert.equal(first.imported, true);
  assert.equal(second.imported, false);
  assert.equal(second.reason, 'already_imported');
  assert.equal(fs.readdirSync(f.backupDirectory).length, 1);
});

test('refuses to merge into a target that already contains inventory', async t => {
  const f = fixture();
  t.after(() => f.close());
  const target = new Database(f.targetPath);
  target.prepare('INSERT INTO branches (id, name) VALUES (?, ?)').run('BR-EXISTING', 'Existing');
  target.close();

  await assert.rejects(importLegacyDatabase({
    sourcePath: f.sourcePath, targetPath: f.targetPath, backupDirectory: f.backupDirectory
  }), /target inventory is not empty/i);
  assert.equal(fs.existsSync(f.backupDirectory), false);
});

test('rejects source and target pointing to the same file', async t => {
  const f = fixture();
  t.after(() => f.close());
  await assert.rejects(importLegacyDatabase({
    sourcePath: f.sourcePath, targetPath: f.sourcePath, backupDirectory: f.backupDirectory
  }), /must be different/i);
});

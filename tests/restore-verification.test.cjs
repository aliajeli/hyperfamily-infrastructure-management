'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseService } = require('../backend-dist/database/database.service');
const { BackupService } = require('../backend-dist/backups/backups.service');
const { verifyBackupRecovery } = require('../scripts/verify-backup-recovery.cjs');

test('rehearses isolated backup recovery and never modifies the live database', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'hyperfamily-recovery-'));
  const previous = {
    database: process.env.HYPERFAMILY_DATABASE_PATH,
    migrations: process.env.HYPERFAMILY_MIGRATIONS_DIR,
    backups: process.env.HYPERFAMILY_BACKUP_DIR
  };
  process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'database.sqlite');
  process.env.HYPERFAMILY_MIGRATIONS_DIR = join(__dirname, '..', 'backend', 'db', 'migrations');
  process.env.HYPERFAMILY_BACKUP_DIR = join(directory, 'backups');
  const database = new DatabaseService();
  database.onModuleInit();
  t.after(() => {
    try { database.onModuleDestroy(); } catch {}
    rmSync(directory, { recursive: true, force: true });
    for (const [key, env] of [['database', 'HYPERFAMILY_DATABASE_PATH'], ['migrations', 'HYPERFAMILY_MIGRATIONS_DIR'], ['backups', 'HYPERFAMILY_BACKUP_DIR']]) {
      if (previous[key] === undefined) delete process.env[env];
      else process.env[env] = previous[key];
    }
  });
  database.connection.prepare('INSERT INTO branches (id, name, warehouse_id) VALUES (?, ?, ?)').run('BR-RECOVERY-01', 'Recovery Drill Branch', 'WH-RECOVERY');
  database.connection.prepare("INSERT INTO devices (id, branch_id, device_type, name, vendor, model, management_ip) VALUES (?, ?, 'switch', ?, ?, ?, ?)").run('SW-RECOVERY-01', 'BR-RECOVERY-01', 'Recovery Drill Switch', 'MikroTik', 'CRS326', '172.18.168.10');
  database.connection.prepare("INSERT INTO device_ports (id, device_id, port_number, name, status, vlan_id, ip_address) VALUES (?, ?, ?, ?, 'up', ?, ?)").run('PORT-RECOVERY-01', 'SW-RECOVERY-01', 1, 'Uplink', 30, '172.18.168.1');
  const backup = await new BackupService(database).createBackup(undefined, 'manual');
  const backupPath = join(process.env.HYPERFAMILY_BACKUP_DIR, backup.id + '.sqlite');
  const manifestPath = join(process.env.HYPERFAMILY_BACKUP_DIR, backup.id + '.json');
  const workDirectory = join(directory, 'rehearsal-work');
  const result = await verifyBackupRecovery({ backupPath, manifestPath, workDirectory });
  assert.equal(result.verified, true);
  assert.equal(result.integrity, 'ok');
  assert.equal(result.foreignKeyViolations, 0);
  assert.equal(result.sourceFilesModified, false);
  assert.deepEqual(result.recordCounts, { branches: 1, devices: 1, switchPorts: 1 });
  assert.equal(result.recoveredCopyPath, null);
  assert.deepEqual(readdirSync(workDirectory), []);
  assert.equal(database.connection.prepare('SELECT name FROM branches WHERE id = ?').get('BR-RECOVERY-01').name, 'Recovery Drill Branch');
  assert.equal(database.connection.pragma('integrity_check', { simple: true }), 'ok');
  const originalBytes = readFileSync(backupPath);
  writeFileSync(backupPath, Buffer.concat([originalBytes, Buffer.from('tampered')]));
  await assert.rejects(() => verifyBackupRecovery({ backupPath, manifestPath, workDirectory }), /size does not match/i);
  assert.equal(database.connection.prepare('SELECT COUNT(*) AS count FROM branches').get().count, 1);
});

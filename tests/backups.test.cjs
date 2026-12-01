'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const Database = require('better-sqlite3');
const { DatabaseService } = require('../backend-dist/database/database.service');
const { BackupService } = require('../backend-dist/backups/backups.service');

test('creates a consistent SQLite snapshot, lists it and verifies SHA-256 before download', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'hyperfamily-backups-'));
  const previousDatabasePath = process.env.HYPERFAMILY_DATABASE_PATH;
  const previousMigrationsDirectory = process.env.HYPERFAMILY_MIGRATIONS_DIR;
  const previousBackupDirectory = process.env.HYPERFAMILY_BACKUP_DIR;
  process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'database.sqlite');
  process.env.HYPERFAMILY_MIGRATIONS_DIR = join(__dirname, '..', 'backend', 'db', 'migrations');
  process.env.HYPERFAMILY_BACKUP_DIR = join(directory, 'backups');

  const database = new DatabaseService();
  database.onModuleInit();
  t.after(() => {
    try { database.onModuleDestroy(); } catch {}
    rmSync(directory, { recursive: true, force: true });
    if (previousDatabasePath === undefined) delete process.env.HYPERFAMILY_DATABASE_PATH;
    else process.env.HYPERFAMILY_DATABASE_PATH = previousDatabasePath;
    if (previousMigrationsDirectory === undefined) delete process.env.HYPERFAMILY_MIGRATIONS_DIR;
    else process.env.HYPERFAMILY_MIGRATIONS_DIR = previousMigrationsDirectory;
    if (previousBackupDirectory === undefined) delete process.env.HYPERFAMILY_BACKUP_DIR;
    else process.env.HYPERFAMILY_BACKUP_DIR = previousBackupDirectory;
  });

  database.connection.prepare('INSERT INTO branches (id, name, warehouse_id) VALUES (?, ?, ?)')
    .run('BR-BACKUP-01', 'Backup Test Branch', 'WH-BACKUP');
  const backups = new BackupService(database);

  const created = await backups.createBackup(undefined, 'manual');
  assert.match(created.id, /^\d{8}-\d{6}-[a-f0-9]{8}$/);
  assert.equal(created.trigger, 'manual');
  assert.equal(created.recordCounts.branches, 1);
  assert.equal(created.recordCounts.devices, 0);
  assert.equal(created.recordCounts.switchPorts, 0);
  assert.match(created.sha256, /^[a-f0-9]{64}$/);
  assert.ok(created.sizeBytes > 0);

  const listed = backups.listBackups();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, created.id);
  assert.equal(backups.getSchedule().enabled, true);
  assert.equal(backups.getSchedule().localTime, '02:00');

  const verified = await backups.getVerifiedBackupFile(created.id);
  const snapshot = new Database(verified.path, { readonly: true, fileMustExist: true });
  try {
    assert.equal(
      snapshot.prepare('SELECT name FROM branches WHERE id = ?').get('BR-BACKUP-01').name,
      'Backup Test Branch',
    );
    assert.equal(snapshot.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(snapshot.pragma('foreign_key_check').length, 0);
  } finally {
    snapshot.close();
  }

  await assert.rejects(
    () => backups.getVerifiedBackupFile('../outside'),
    /Backup was not found/i,
  );

  writeFileSync(verified.path, Buffer.concat([readFileSync(verified.path), Buffer.from('tampered')]));
  await assert.rejects(
    () => backups.getVerifiedBackupFile(created.id),
    /size verification failed/i,
  );
});

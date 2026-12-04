#!/usr/bin/env node
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  return new Promise((resolve, reject) => {
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}
function latestSchemaVersion(database) {
  if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()) throw new Error('Recovery copy has no schema_migrations table.');
  const row = database.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1').get();
  if (!row || typeof row.version !== 'string') throw new Error('Recovery copy has no recognized schema version.');
  return row.version;
}
function applyMigrations(database, directory) {
  const files = fs.readdirSync(directory).filter(name => /^\d+_.+\.sql$/i.test(name)).sort();
  const applied = [];
  for (const fileName of files) {
    const version = fileName.replace(/\.sql$/i, '');
    if (!database.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(version)) {
      const sql = fs.readFileSync(path.join(directory, fileName), 'utf8');
      database.transaction(() => {
        database.exec(sql);
        if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()) throw new Error('Migration ' + version + ' did not preserve schema_migrations.');
        database.prepare('INSERT OR IGNORE INTO schema_migrations(version) VALUES (?)').run(version);
      })();
      applied.push(version);
    }
  }
  return applied;
}
function counts(db) {
  const count = table => Number(db.prepare('SELECT COUNT(*) AS count FROM ' + table).get().count);
  return { branches: count('branches'), devices: count('devices'), switchPorts: count('device_ports') };
}
function assertIntegrity(db, label) {
  const result = db.pragma('integrity_check');
  if (result.length !== 1 || result[0].integrity_check !== 'ok') throw new Error(label + ' failed SQLite integrity_check.');
  const violations = db.pragma('foreign_key_check');
  if (violations.length) throw new Error(label + ' has ' + violations.length + ' foreign-key violation(s).');
}
async function verifyBackupRecovery(options) {
  if (!options.backupPath || !options.manifestPath) throw new Error('Both --backup and --manifest are required.');
  const backupPath = path.resolve(options.backupPath);
  const manifestPath = path.resolve(options.manifestPath);
  const migrationsDirectory = path.resolve(options.migrationsDirectory || path.join(__dirname, '..', 'backend', 'db', 'migrations'));
  const workDirectory = path.resolve(options.workDirectory || os.tmpdir());
  for (const [file, label] of [[backupPath, 'Backup'], [manifestPath, 'Manifest']]) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(label + ' file does not exist: ' + file);
  }
  if (!fs.existsSync(migrationsDirectory) || !fs.statSync(migrationsDirectory).isDirectory()) throw new Error('Migration directory does not exist.');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest || manifest.format !== 'sqlite' || typeof manifest.id !== 'string' ||
      !/^\d{8}-\d{6}-[a-f0-9]{8}$/.test(manifest.id) || manifest.fileName !== manifest.id + '.sqlite' ||
      path.basename(backupPath) !== manifest.fileName || !Number.isSafeInteger(manifest.sizeBytes) ||
      manifest.sizeBytes < 1 || !/^[a-f0-9]{64}$/.test(manifest.sha256 || '') ||
      typeof manifest.schemaVersion !== 'string' || !manifest.recordCounts ||
      !['branches', 'devices', 'switchPorts'].every(k => Number.isSafeInteger(manifest.recordCounts[k]) && manifest.recordCounts[k] >= 0)) {
    throw new Error('Backup manifest is invalid or does not describe the selected backup.');
  }
  if (fs.statSync(backupPath).size !== manifest.sizeBytes) throw new Error('Backup size does not match its manifest.');
  const digest = await sha256File(backupPath);
  if (digest !== manifest.sha256) throw new Error('Backup SHA-256 does not match its manifest.');
  fs.mkdirSync(workDirectory, { recursive: true });
  const tempDirectory = fs.mkdtempSync(path.join(workDirectory, 'hyperfamily-recovery-drill-'));
  const recoveredPath = path.join(tempDirectory, 'recovered.sqlite');
  let db;
  let keep = false;
  try {
    fs.copyFileSync(backupPath, recoveredPath, fs.constants.COPYFILE_EXCL);
    db = new Database(recoveredPath);
    db.pragma('foreign_keys = ON');
    assertIntegrity(db, 'Source snapshot');
    const originalSchemaVersion = latestSchemaVersion(db);
    if (originalSchemaVersion !== manifest.schemaVersion) throw new Error('Snapshot schema version does not match its manifest.');
    const originalCounts = counts(db);
    for (const key of Object.keys(originalCounts)) if (originalCounts[key] !== manifest.recordCounts[key]) throw new Error('Snapshot ' + key + ' count does not match its manifest.');
    const migrationsApplied = applyMigrations(db, migrationsDirectory);
    assertIntegrity(db, 'Recovered copy');
    const recoveredSchemaVersion = latestSchemaVersion(db);
    const recoveredCounts = counts(db);
    if (JSON.stringify(recoveredCounts) !== JSON.stringify(originalCounts)) throw new Error('Inventory counts changed during recovery rehearsal.');
    db.close();
    db = undefined;
    const reopened = new Database(recoveredPath, { readonly: true, fileMustExist: true });
    try { assertIntegrity(reopened, 'Reopened recovery copy'); reopened.prepare('SELECT 1').get(); }
    finally { reopened.close(); }
    keep = options.keepRecovered === true;
    return {
      verified: true, backupId: manifest.id, backupSha256: digest,
      originalSchemaVersion, recoveredSchemaVersion, migrationsApplied,
      recordCounts: recoveredCounts, integrity: 'ok', foreignKeyViolations: 0,
      sourceFilesModified: false, recoveredCopyPath: keep ? recoveredPath : null
    };
  } finally {
    if (db) db.close();
    if (!keep) fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
}
function parseArguments(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--keep-recovered') { result[key] = true; continue; }
    if (!['--backup', '--manifest', '--work-dir', '--migrations-dir'].includes(key)) throw new Error('Unknown argument: ' + key);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new Error('Missing value for ' + key);
    result[key] = value; i++;
  }
  return result;
}
if (require.main === module) {
  try {
    const args = parseArguments(process.argv.slice(2));
    verifyBackupRecovery({
      backupPath: args['--backup'], manifestPath: args['--manifest'],
      workDirectory: args['--work-dir'], migrationsDirectory: args['--migrations-dir'],
      keepRecovered: args['--keep-recovered'] === true
    }).then(result => console.log(JSON.stringify(result, null, 2)))
      .catch(error => { console.error(JSON.stringify({ verified: false, error: error.message || String(error) }, null, 2)); process.exitCode = 1; });
  } catch (error) {
    console.error(JSON.stringify({ verified: false, error: error.message || String(error) }, null, 2)); process.exitCode = 1;
  }
}
module.exports = { verifyBackupRecovery };

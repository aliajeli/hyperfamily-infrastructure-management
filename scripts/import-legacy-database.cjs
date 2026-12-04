#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const INVENTORY_TABLES = ['branches', 'devices', 'device_ports', 'audit_events'];
const REQUIRED_TABLES = ['schema_migrations', ...INVENTORY_TABLES];

function quoteSqlString(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function tableColumns(database, schema, table) {
  return database.pragma(schema + '.table_info(' + table + ')').map(column => column.name);
}

function assertCompatibleSchema(database) {
  for (const table of REQUIRED_TABLES) {
    if (!tableColumns(database, 'main', table).length) {
      throw new Error('Target database is missing required table: ' + table);
    }
  }
}

function assertSameColumns(database, table) {
  const target = tableColumns(database, 'main', table);
  const legacy = tableColumns(database, 'legacy', table);
  if (target.length !== legacy.length || target.some((name, index) => name !== legacy[index])) {
    throw new Error('Legacy schema mismatch for table "' + table + '". No data was imported.');
  }
}

function countRows(database, schema, table) {
  return Number(database.prepare('SELECT COUNT(*) AS count FROM ' + schema + '.' + table).get().count);
}

function integrityCheck(database, schema) {
  const result = database.pragma(schema + '.integrity_check');
  if (result.length !== 1 || result[0].integrity_check !== 'ok') {
    throw new Error(schema + ' database integrity check failed: ' + JSON.stringify(result.slice(0, 5)));
  }
}

async function importLegacyDatabase({ sourcePath, targetPath, backupDirectory }) {
  if (!sourcePath || !targetPath || !backupDirectory) {
    throw new Error('sourcePath, targetPath and backupDirectory are required.');
  }

  const source = path.resolve(sourcePath);
  const target = path.resolve(targetPath);
  const backups = path.resolve(backupDirectory);
  if (source.toLowerCase() === target.toLowerCase()) {
    throw new Error('Legacy source and target database paths must be different.');
  }
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
    throw new Error('Legacy database file was not found: ' + source);
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    throw new Error('Target database must already exist and be initialized by the application.');
  }

  const targetDb = new Database(target);
  let sourceDb;
  let attached = false;
  let backupPath;
  try {
    assertCompatibleSchema(targetDb);
    const marker = targetDb.prepare('SELECT version FROM schema_migrations WHERE version = ?')
      .get('0002_legacy_database_import');
    if (marker) {
      return { imported: false, reason: 'already_imported', backupPath: null, counts: null };
    }

    const existing = {
      branches: countRows(targetDb, 'main', 'branches'),
      devices: countRows(targetDb, 'main', 'devices'),
      device_ports: countRows(targetDb, 'main', 'device_ports')
    };
    if (Object.values(existing).some(count => count !== 0)) {
      throw new Error('Target inventory is not empty. Import was stopped to prevent merging or overwriting existing records.');
    }

    sourceDb = new Database(source, { readonly: true, fileMustExist: true });
    integrityCheck(sourceDb, 'main');
    for (const table of REQUIRED_TABLES) {
      if (!tableColumns(sourceDb, 'main', table).length) {
        throw new Error('Legacy database is missing required table: ' + table);
      }
    }

    fs.mkdirSync(backups, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupPath = path.join(backups, 'hyperfamily-legacy-before-import-' + stamp + '.sqlite');
    if (fs.existsSync(backupPath)) throw new Error('Refusing to overwrite an existing backup: ' + backupPath);

    await sourceDb.backup(backupPath);
    const backupDb = new Database(backupPath, { readonly: true, fileMustExist: true });
    try {
      integrityCheck(backupDb, 'main');
    } finally {
      backupDb.close();
    }

    targetDb.exec('ATTACH DATABASE ' + quoteSqlString(backupPath) + ' AS legacy');
    attached = true;
    integrityCheck(targetDb, 'legacy');
    for (const table of INVENTORY_TABLES) assertSameColumns(targetDb, table);

    const counts = Object.fromEntries(INVENTORY_TABLES.map(table => [table, countRows(targetDb, 'legacy', table)]));
    const transaction = targetDb.transaction(() => {
      targetDb.exec('INSERT INTO main.branches SELECT * FROM legacy.branches');
      targetDb.exec('INSERT INTO main.devices SELECT * FROM legacy.devices');
      targetDb.exec('INSERT INTO main.device_ports SELECT * FROM legacy.device_ports');

      // Keep the historical audit trail, but detach legacy user IDs because
      // authentication accounts and sessions are intentionally not migrated.
      targetDb.exec(
        "INSERT INTO main.audit_events (id, actor_user_id, action, entity_type, entity_id, details_json, created_at) " +
        "SELECT 'legacy:' || id, NULL, action, entity_type, entity_id, details_json, created_at FROM legacy.audit_events"
      );

      const imported = {
        branches: countRows(targetDb, 'main', 'branches'),
        devices: countRows(targetDb, 'main', 'devices'),
        device_ports: countRows(targetDb, 'main', 'device_ports'),
        audit_events: countRows(targetDb, 'main', 'audit_events')
      };
      if (imported.branches !== counts.branches ||
          imported.devices !== counts.devices ||
          imported.device_ports !== counts.device_ports) {
        throw new Error('Imported inventory counts do not match the legacy source.');
      }

      const violations = targetDb.pragma('foreign_key_check');
      if (violations.length) {
        throw new Error('Imported data violates target foreign keys: ' + JSON.stringify(violations.slice(0, 10)));
      }
      targetDb.prepare('INSERT INTO schema_migrations(version) VALUES (?)')
        .run('0002_legacy_database_import');
      return imported;
    });

    const imported = transaction();
    return {
      imported: true,
      reason: null,
      backupPath,
      counts: { source: counts, target: imported }
    };
  } finally {
    if (attached) {
      try { targetDb.exec('DETACH DATABASE legacy'); } catch {}
    }
    if (sourceDb) sourceDb.close();
    targetDb.close();
  }
}

function parseArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!['--source', '--target', '--backup-dir'].includes(key)) {
      throw new Error('Unknown argument: ' + key);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error('Missing value for ' + key);
    values[key] = value;
    index += 1;
  }
  return values;
}

if (require.main === module) {
  try {
    const args = parseArguments(process.argv.slice(2));
    importLegacyDatabase({
      sourcePath: args['--source'],
      targetPath: args['--target'],
      backupDirectory: args['--backup-dir']
    }).then(result => {
      console.log(JSON.stringify(result, null, 2));
      if (!result.imported && result.reason === 'already_imported') {
        console.log('Legacy database import was already completed; no changes were made.');
      }
    }).catch(error => {
      console.error('Legacy database import failed:', error.message || String(error));
      process.exitCode = 1;
    });
  } catch (error) {
    console.error('Legacy database import failed:', error.message || String(error));
    process.exitCode = 1;
  }
}

module.exports = { importLegacyDatabase };

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');

const DEFAULT_BRANCHES = [
  { id: 'BR-001', name: 'Tehran Central', warehouseId: 'WH-001', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] },
  { id: 'BR-002', name: 'Karaj', warehouseId: 'WH-002', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] },
  { id: 'BR-003', name: 'Isfahan', warehouseId: 'WH-003', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] },
  { id: 'BR-004', name: 'Shiraz', warehouseId: 'WH-004', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] },
  { id: 'BR-005', name: 'Tabriz', warehouseId: 'WH-005', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] },
  { id: 'BR-006', name: 'Mashhad', warehouseId: 'WH-006', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] }
];

function cleanText(value, field, maxLength) {
  if (typeof value !== 'string') throw new Error(field + ' must be text.');
  const result = value.trim();
  if (result.length > maxLength) throw new Error(field + ' exceeds ' + maxLength + ' characters.');
  return result;
}
function normalizeBranch(input, fallbackId) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Branch payload is invalid.');
  const id = cleanText(input.id || fallbackId || '', 'Branch ID', 40);
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(id)) throw new Error('Branch ID contains unsupported characters.');
  const branch = {
    id,
    name: cleanText(input.name, 'Branch name', 120),
    warehouseId: cleanText(input.warehouseId || '', 'Warehouse ID', 80),
    manager: cleanText(input.manager || '', 'Manager name', 120),
    managerPhone: cleanText(input.managerPhone || '', 'Manager phone', 40),
    deputy: cleanText(input.deputy || '', 'Deputy name', 120),
    deputyPhone: cleanText(input.deputyPhone || '', 'Deputy phone', 40),
    links: Array.isArray(input.links)
      ? input.links.map((value, index) => cleanText(value, 'Link ' + (index + 1), 240))
      : ['', '', '']
  };
  if (!branch.name) throw new Error('Branch name is required.');
  if (branch.links.length !== 3) throw new Error('Exactly three link fields are required.');
  return branch;
}
function mapBranch(row) {
  return {
    id: row.id, name: row.name, warehouseId: row.warehouse_id,
    manager: row.manager_name, managerPhone: row.manager_phone,
    deputy: row.deputy_name, deputyPhone: row.deputy_phone,
    links: [row.link_1, row.link_2, row.link_3]
  };
}
function createDatabase({ databasePath, migrationPath }) {
  if (!databasePath || !migrationPath) throw new Error('Database and migration paths are required.');
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new Database(databasePath);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  const migrationSql = fs.readFileSync(migrationPath, 'utf8');
  db.transaction(() => db.exec(migrationSql))();

  const insertBranch = db.prepare(
    'INSERT INTO branches (id, name, warehouse_id, manager_name, manager_phone, deputy_name, deputy_phone, link_1, link_2, link_3) ' +
    'VALUES (@id, @name, @warehouseId, @manager, @managerPhone, @deputy, @deputyPhone, @link1, @link2, @link3)'
  );
  const insertNormalized = branch => insertBranch.run({
    ...branch, link1: branch.links[0], link2: branch.links[1], link3: branch.links[2]
  });
  db.transaction(() => {
    const count = db.prepare('SELECT COUNT(*) AS count FROM branches').get().count;
    if (count === 0) DEFAULT_BRANCHES.forEach(insertNormalized);
  })();

  const listBranches = () => db.prepare('SELECT * FROM branches ORDER BY id COLLATE NOCASE').all().map(mapBranch);
  function nextBranchId() {
    const ids = new Set(db.prepare('SELECT id FROM branches').all().map(row => row.id));
    let index = 1;
    while (ids.has('BR-' + String(index).padStart(3, '0'))) index += 1;
    return 'BR-' + String(index).padStart(3, '0');
  }
  function writeAudit(action, entityId, details) {
    db.prepare('INSERT INTO audit_events (id, action, entity_type, entity_id, details_json) VALUES (?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), action, 'branch', entityId, JSON.stringify(details));
  }
  function importLegacyBranches(records) {
    const marker = db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get('0002_legacy_branch_import');
    if (marker) return { imported: false, count: listBranches().length };
    if (records !== null && !Array.isArray(records)) throw new Error('Legacy branch data must be an array or null.');
    const normalized = records === null ? null : records.map((record, index) => normalizeBranch(record, 'BR-' + String(index + 1).padStart(3, '0')));
    if (normalized) {
      const ids = new Set();
      const names = new Set();
      for (const branch of normalized) {
        const name = branch.name.toLocaleLowerCase();
        if (ids.has(branch.id)) throw new Error('Legacy branch data contains duplicate IDs.');
        if (names.has(name)) throw new Error('Legacy branch data contains duplicate names.');
        ids.add(branch.id);
        names.add(name);
      }
    }
    db.transaction(() => {
      if (normalized !== null) {
        db.prepare('DELETE FROM branches').run();
        normalized.forEach(insertNormalized);
      }
      writeAudit('branch.legacy_import', 'all', { importedCount: normalized ? normalized.length : 0 });
      db.prepare('INSERT OR IGNORE INTO schema_migrations(version) VALUES (?)').run('0002_legacy_branch_import');
    })();
    return { imported: normalized !== null, count: listBranches().length };
  }
  function saveBranch(input) {
    const id = cleanText(input && input.id || '', 'Branch ID', 40) || nextBranchId();
    const branch = normalizeBranch({ ...input, id });
    const duplicate = db.prepare('SELECT id FROM branches WHERE name = ? COLLATE NOCASE AND id <> ?').get(branch.name, id);
    if (duplicate) throw new Error('A branch with this name already exists.');
    const existing = db.prepare('SELECT id FROM branches WHERE id = ?').get(id);
    db.transaction(() => {
      db.prepare(
        'INSERT INTO branches (id, name, warehouse_id, manager_name, manager_phone, deputy_name, deputy_phone, link_1, link_2, link_3, updated_at) ' +
        'VALUES (@id, @name, @warehouseId, @manager, @managerPhone, @deputy, @deputyPhone, @link1, @link2, @link3, @updatedAt) ' +
        'ON CONFLICT(id) DO UPDATE SET name=excluded.name, warehouse_id=excluded.warehouse_id, manager_name=excluded.manager_name, ' +
        'manager_phone=excluded.manager_phone, deputy_name=excluded.deputy_name, deputy_phone=excluded.deputy_phone, ' +
        'link_1=excluded.link_1, link_2=excluded.link_2, link_3=excluded.link_3, updated_at=excluded.updated_at'
      ).run({
        ...branch, link1: branch.links[0], link2: branch.links[1], link3: branch.links[2],
        updatedAt: new Date().toISOString()
      });
      writeAudit(existing ? 'branch.updated' : 'branch.created', id, { name: branch.name });
    })();
    return mapBranch(db.prepare('SELECT * FROM branches WHERE id = ?').get(id));
  }
  function deleteBranch(id) {
    const cleanId = cleanText(id, 'Branch ID', 40);
    const existing = db.prepare('SELECT id, name FROM branches WHERE id = ?').get(cleanId);
    if (!existing) return { deleted: false, reason: 'not_found' };
    try {
      db.transaction(() => {
        db.prepare('DELETE FROM branches WHERE id = ?').run(cleanId);
        writeAudit('branch.deleted', cleanId, { name: existing.name });
      })();
      return { deleted: true };
    } catch (error) {
      if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) return { deleted: false, reason: 'branch_has_devices' };
      throw error;
    }
  }
  function resetBranches() {
    const deviceCount = db.prepare('SELECT COUNT(*) AS count FROM devices').get().count;
    if (deviceCount > 0) return { reset: false, reason: 'devices_exist', branches: listBranches() };
    db.transaction(() => {
      db.prepare('DELETE FROM branches').run();
      DEFAULT_BRANCHES.forEach(insertNormalized);
      writeAudit('branch.demo_reset', 'all', { restoredCount: DEFAULT_BRANCHES.length });
    })();
    return { reset: true, branches: listBranches() };
  }
  function getStatus() {
    return {
      ready: true, engine: 'SQLite',
      journalMode: db.pragma('journal_mode', { simple: true }),
      foreignKeys: db.pragma('foreign_keys', { simple: true }) === 1,
      branchCount: db.prepare('SELECT COUNT(*) AS count FROM branches').get().count
    };
  }
  return { listBranches, saveBranch, deleteBranch, resetBranches, importLegacyBranches, getStatus, close: () => db.close() };
}
module.exports = { createDatabase, DEFAULT_BRANCHES };

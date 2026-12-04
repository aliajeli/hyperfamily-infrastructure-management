const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Database = require('better-sqlite3');
const { AuthService } = require('../backend-dist/auth/auth.service');
const { DatabaseService } = require('../backend-dist/database/database.service');

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperfamily-auth-'));
  const database = new Database(path.join(directory, 'auth.sqlite'));
  database.pragma('foreign_keys = ON');
  const migrationDirectory = path.join(__dirname, '..', 'backend', 'db', 'migrations');
  for (const migration of fs.readdirSync(migrationDirectory).filter(name => name.endsWith('.sql')).sort()) {
    database.exec(fs.readFileSync(path.join(migrationDirectory, migration), 'utf8'));
  }
  const service = new AuthService({ connection: database });
  return {
    database, service,
    close() { database.close(); fs.rmSync(directory, { recursive: true, force: true }); }
  };
}

test('bootstrap creates exactly one administrator and reports initialized state', async t => {
  const f = fixture(); t.after(() => f.close());
  assert.deepEqual(f.service.bootstrapStatus(), { initialized: false });
  const user = await f.service.bootstrap('admin', 'correct-horse-battery-42');
  assert.equal(user.username, 'admin');
  assert.deepEqual(f.service.bootstrapStatus(), { initialized: true });
  await assert.rejects(() => f.service.bootstrap('other', 'correct-horse-battery-42'), /already initialized/i);
  assert.equal(f.database.prepare('SELECT COUNT(*) AS count FROM app_users').get().count, 1);
});

test('rejects weak credentials before creating an account', async t => {
  const f = fixture(); t.after(() => f.close());
  await assert.rejects(() => f.service.bootstrap('x', 'short'), /Username|Password/);
  assert.equal(f.service.bootstrapStatus().initialized, false);
});

test('login stores only a token hash and authentication returns the active user', async t => {
  const f = fixture(); t.after(() => f.close());
  await f.service.bootstrap('admin', 'correct-horse-battery-42');
  const session = await f.service.login('ADMIN', 'correct-horse-battery-42');
  assert.equal(session.user.username, 'admin');
  assert.equal(f.service.authenticate(session.token).id, session.user.id);
  const stored = f.database.prepare('SELECT token_hash FROM auth_sessions').get().token_hash;
  assert.notEqual(stored, session.token);
  assert.equal(stored.length, 64);
  assert.throws(() => f.service.authenticate('not-a-valid-token'));
});

test('logout revokes the session and prevents subsequent authentication', async t => {
  const f = fixture(); t.after(() => f.close());
  await f.service.bootstrap('admin', 'correct-horse-battery-42');
  const session = await f.service.login('admin', 'correct-horse-battery-42');
  f.service.logout(session.token);
  assert.throws(() => f.service.authenticate(session.token));
  assert.equal(f.database.prepare('SELECT revoked_at FROM auth_sessions').get().revoked_at !== null, true);
});

test('expired and disabled-user sessions cannot authenticate', async t => {
  const f = fixture(); t.after(() => f.close());
  await f.service.bootstrap('admin', 'correct-horse-battery-42');
  const session = await f.service.login('admin', 'correct-horse-battery-42');
  f.database.prepare("UPDATE auth_sessions SET expires_at = '2000-01-01T00:00:00.000Z'").run();
  assert.throws(() => f.service.authenticate(session.token));
  const next = await f.service.login('admin', 'correct-horse-battery-42');
  f.database.prepare('UPDATE app_users SET is_active = 0 WHERE id = ?').run(next.user.id);
  assert.throws(() => f.service.authenticate(next.token));
  await assert.rejects(() => f.service.login('admin', 'correct-horse-battery-42'));
});

test('applies additive auth throttling migration and preserves limits across backend restarts', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperfamily-auth-migration-'));
  const databasePath = path.join(directory, 'auth.sqlite');
  const migrationDirectory = path.join(__dirname, '..', 'backend', 'db', 'migrations');
  const previousDatabasePath = process.env.HYPERFAMILY_DATABASE_PATH;
  const previousMigrationsDirectory = process.env.HYPERFAMILY_MIGRATIONS_DIR;
  let service;

  t.after(() => {
    try { service?.onModuleDestroy(); } catch {}
    fs.rmSync(directory, { recursive: true, force: true });
    if (previousDatabasePath === undefined) delete process.env.HYPERFAMILY_DATABASE_PATH;
    else process.env.HYPERFAMILY_DATABASE_PATH = previousDatabasePath;
    if (previousMigrationsDirectory === undefined) delete process.env.HYPERFAMILY_MIGRATIONS_DIR;
    else process.env.HYPERFAMILY_MIGRATIONS_DIR = previousMigrationsDirectory;
  });

  // Simulate an existing 0.6.3 database where only the original migration exists.
  const legacy = new Database(databasePath);
  legacy.pragma('foreign_keys = ON');
  legacy.exec(fs.readFileSync(path.join(migrationDirectory, '0001_core.sql'), 'utf8'));
  legacy.prepare('INSERT INTO branches (id, name) VALUES (?, ?)').run('BR-KEEP', 'Existing Branch');
  legacy.close();

  process.env.HYPERFAMILY_DATABASE_PATH = databasePath;
  process.env.HYPERFAMILY_MIGRATIONS_DIR = migrationDirectory;
  service = new DatabaseService();
  service.onModuleInit();

  assert.equal(
    service.connection.prepare('SELECT name FROM branches WHERE id = ?').get('BR-KEEP').name,
    'Existing Branch',
  );
  assert.equal(
    service.connection.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get('0002_persistent_auth_rate_limits') !== undefined,
    true,
  );
  assert.equal(
    service.connection.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'auth_rate_limits'").get() !== undefined,
    true,
  );

  const auth = new AuthService(service);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    auth.consumeAuthAttempt('login', '192.0.2.10');
  }
  assert.throws(() => auth.consumeAuthAttempt('login', '192.0.2.10'), /too many authentication attempts/i);

  const storedBucket = service.connection.prepare('SELECT bucket_key FROM auth_rate_limits').get().bucket_key;
  assert.match(storedBucket, /^[a-f0-9]{64}$/);
  assert.equal(storedBucket.includes('192.0.2.10'), false);
  service.onModuleDestroy();

  // A new DatabaseService instance represents a Windows Service process restart.
  service = new DatabaseService();
  service.onModuleInit();
  const restartedAuth = new AuthService(service);
  assert.throws(() => restartedAuth.consumeAuthAttempt('login', '192.0.2.10'), /too many authentication attempts/i);
  assert.doesNotThrow(() => restartedAuth.consumeAuthAttempt('login', '192.0.2.11'));
  assert.doesNotThrow(() => restartedAuth.consumeAuthAttempt('bootstrap', '192.0.2.10'));

  service.connection.prepare('UPDATE auth_rate_limits SET window_started_at = ? WHERE bucket_key = ?')
    .run(Date.now() - (15 * 60 * 1000) - 1, storedBucket);
  assert.doesNotThrow(() => restartedAuth.consumeAuthAttempt('login', '192.0.2.10'));
});

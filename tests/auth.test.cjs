const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Database = require('better-sqlite3');
const { AuthService } = require('../backend-dist/auth/auth.service');

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperfamily-auth-'));
  const database = new Database(path.join(directory, 'auth.sqlite'));
  database.pragma('foreign_keys = ON');
  database.exec(fs.readFileSync(path.join(__dirname, '..', 'backend', 'db', 'migrations', '0001_core.sql'), 'utf8'));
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

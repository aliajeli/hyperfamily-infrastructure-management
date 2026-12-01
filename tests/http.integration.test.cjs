const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('HTTP authentication, origin enforcement and inventory lifecycle', async t => {
  // Load the application inside the test so bootstrap errors retain their stack.
  require('reflect-metadata');
  const { NestFactory } = require('@nestjs/core');
  const cookieParser = require('cookie-parser');
  const { AppModule } = require('../backend-dist/app.module');
  const { DatabaseService } = require('../backend-dist/database/database.service');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperfamily-http-'));
  const previousDatabasePath = process.env.HYPERFAMILY_DATABASE_PATH;
  const previousMigrationsDir = process.env.HYPERFAMILY_MIGRATIONS_DIR;
  process.env.HYPERFAMILY_DATABASE_PATH = path.join(directory, 'http.sqlite');
  process.env.HYPERFAMILY_MIGRATIONS_DIR = path.join(__dirname, '..', 'backend', 'db', 'migrations');

  let app;
  t.after(async () => {
    if (app) await app.close();
    fs.rmSync(directory, { recursive: true, force: true });
    if (previousDatabasePath === undefined) delete process.env.HYPERFAMILY_DATABASE_PATH;
    else process.env.HYPERFAMILY_DATABASE_PATH = previousDatabasePath;
    if (previousMigrationsDir === undefined) delete process.env.HYPERFAMILY_MIGRATIONS_DIR;
    else process.env.HYPERFAMILY_MIGRATIONS_DIR = previousMigrationsDir;
  });

  // Do not let Nest terminate the test worker on bootstrap/DI failures.
  // With abortOnError=false, NestFactory rejects and node:test prints the
  // original exception and stack instead of reporting only exitCode: 1.
  app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
    abortOnError: false,
  });
  app.use(cookieParser());
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const origin = baseUrl;

  async function call(route, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.origin !== false) headers.origin = options.originValue || origin;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (options.cookie) headers.cookie = options.cookie;
    const response = await fetch(baseUrl + route, {
      method: options.method || 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const raw = await response.text();
    let body;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
    return {
      status: response.status,
      body,
      setCookie: response.headers.get('set-cookie') || '',
      securityHeaders: {
        contentSecurityPolicy: response.headers.get('content-security-policy'),
        frameOptions: response.headers.get('x-frame-options'),
        contentTypeOptions: response.headers.get('x-content-type-options'),
        referrerPolicy: response.headers.get('referrer-policy'),
      },
    };
  }

  assert.equal((await call('/api/v1/backups')).status, 401);

  const status = await call('/api/v1/auth/bootstrap-status');
  assert.equal(status.status, 200);
  assert.deepEqual(status.body, { initialized: false });
  assert.match(status.securityHeaders.contentSecurityPolicy, /default-src 'self'/);
  assert.match(status.securityHeaders.contentSecurityPolicy, /connect-src 'self' https:\/\/api\.github\.com/);
  assert.equal(status.securityHeaders.frameOptions, 'DENY');
  assert.equal(status.securityHeaders.contentTypeOptions, 'nosniff');
  assert.equal(status.securityHeaders.referrerPolicy, 'no-referrer');

  assert.equal((await call('/api/v1/auth/bootstrap', {
    method: 'POST', origin: false, body: { username: 'admin', password: 'correct-horse-battery-42' },
  })).status, 403);
  assert.equal((await call('/api/v1/auth/bootstrap', {
    method: 'POST', originValue: 'https://attacker.invalid',
    body: { username: 'admin', password: 'correct-horse-battery-42' },
  })).status, 403);

  const bootstrapped = await call('/api/v1/auth/bootstrap', {
    method: 'POST', body: { username: 'admin', password: 'correct-horse-battery-42' },
  });
  assert.equal(bootstrapped.status, 201);
  assert.equal(bootstrapped.body.user.username, 'admin');
  const bootstrapCookie = bootstrapped.setCookie.split(';')[0];
  assert.match(bootstrapCookie, /^hf_session=/);

  assert.equal((await call('/api/v1/auth/bootstrap', {
    method: 'POST', body: { username: 'second-admin', password: 'correct-horse-battery-42' },
  })).status, 409);
  assert.equal((await call('/api/v1/auth/bootstrap', {
    method: 'POST', body: { username: 'third-admin', password: 'correct-horse-battery-42' },
  })).status, 409);
  assert.equal((await call('/api/v1/auth/bootstrap', {
    method: 'POST', body: { username: 'fourth-admin', password: 'correct-horse-battery-42' },
  })).status, 409);
  assert.equal((await call('/api/v1/auth/bootstrap', {
    method: 'POST', body: { username: 'fifth-admin', password: 'correct-horse-battery-42' },
  })).status, 409);
  assert.equal((await call('/api/v1/auth/bootstrap', {
    method: 'POST', body: { username: 'sixth-admin', password: 'correct-horse-battery-42' },
  })).status, 429);
  assert.equal((await call('/api/v1/auth/me')).status, 401);
  assert.equal((await call('/api/v1/branches')).status, 401);
  assert.equal((await call('/api/v1/auth/login', {
    method: 'POST', body: { username: 'admin', password: 'incorrect-password' },
  })).status, 401);

  const database = app.get(DatabaseService).connection;
  const sessionsBeforeFault = database.prepare('SELECT COUNT(*) AS count FROM auth_sessions').get().count;
  database.exec(`CREATE TRIGGER reject_last_login BEFORE UPDATE OF last_login_at ON app_users
    BEGIN SELECT RAISE(ABORT, 'simulated last-login write failure'); END;`);
  const failedLogin = await call('/api/v1/auth/login', {
    method: 'POST', body: { username: 'admin', password: 'correct-horse-battery-42' },
  });
  assert.equal(failedLogin.status, 500);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM auth_sessions').get().count, sessionsBeforeFault);
  database.exec('DROP TRIGGER reject_last_login');

  const login = await call('/api/v1/auth/login', {
    method: 'POST', body: { username: 'ADMIN', password: 'correct-horse-battery-42' },
  });
  assert.equal(login.status, 201);
  const cookie = login.setCookie.split(';')[0];
  assert.match(cookie, /^hf_session=/);
  const me = await call('/api/v1/auth/me', { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.body.username, 'admin');

  const backupCreated = await call('/api/v1/backups', {
    method: 'POST', cookie, body: {},
  });
  assert.equal(backupCreated.status, 201);
  assert.equal(backupCreated.body.backup.trigger, 'manual');
  assert.equal(backupCreated.body.backup.recordCounts.branches, 0);
  const backupId = backupCreated.body.backup.id;
  assert.equal((await call('/api/v1/backups/' + encodeURIComponent(backupId) + '/preview')).status, 401);

  const backupPreview = await call('/api/v1/backups/' + encodeURIComponent(backupId) + '/preview', { cookie });
  assert.equal(backupPreview.status, 200);
  assert.equal(backupPreview.body.integrity, 'ok');
  assert.deepEqual(backupPreview.body.recordCounts, { branches: 0, devices: 0, switchPorts: 0 });
  assert.deepEqual(backupPreview.body.branches, []);
  assert.deepEqual(backupPreview.body.devices, []);
  assert.deepEqual(backupPreview.body.switchPorts, []);

  const backupList = await call('/api/v1/backups', { cookie });
  assert.equal(backupList.status, 200);
  assert.equal(backupList.body.items.some(item => item.id === backupId), true);
  assert.equal(backupList.body.schedule.localTime, '02:00');

  const backupDownload = await fetch(baseUrl + '/api/v1/backups/' + encodeURIComponent(backupId) + '/download', {
    headers: { cookie },
    cache: 'no-store',
  });
  assert.equal(backupDownload.status, 200);
  const backupBytes = Buffer.from(await backupDownload.arrayBuffer());
  assert.equal(backupBytes.subarray(0, 15).toString('ascii'), 'SQLite format 3');
  assert.equal(backupBytes[15], 0);

  assert.equal((await call('/api/v1/branches', {
    method: 'POST', origin: false, cookie, body: { name: 'Originless Branch' },
  })).status, 403);
  assert.equal((await call('/api/v1/branches', {
    method: 'POST', originValue: 'https://attacker.invalid', cookie, body: { name: 'Cross Origin Branch' },
  })).status, 403);

  // Request DTO boundaries reject non-object payloads and unknown properties.
  assert.equal((await call('/api/v1/branches', {
    method: 'POST', cookie, body: [],
  })).status, 400);
  assert.equal((await call('/api/v1/branches', {
    method: 'POST', cookie, body: { name: 'Unexpected Field Branch', isAdmin: true },
  })).status, 400);
  assert.equal((await call('/api/v1/branches', {
    method: 'POST', cookie, body: { name: 42 },
  })).status, 400);
  assert.equal((await call('/api/v1/devices', {
    method: 'POST', cookie, body: { branchId: 'not-an-id', name: 'Bad Device', deviceType: 'switch', extra: 'blocked' },
  })).status, 400);

  const branch = await call('/api/v1/branches', {
    method: 'POST', cookie, body: { name: 'HTTP Integration Branch', warehouseId: 'WH-HTTP' },
  });
  assert.equal(branch.status, 201);
  const branchId = branch.body.id;

  const switchDevice = await call('/api/v1/devices', {
    method: 'POST', cookie, body: { branchId, name: 'Core Switch', deviceType: 'switch' },
  });
  assert.equal(switchDevice.status, 201);
  const switchId = switchDevice.body.id;

  const clientDevice = await call('/api/v1/devices', {
    method: 'POST', cookie, body: { branchId, name: 'Office Client', deviceType: 'client' },
  });
  assert.equal(clientDevice.status, 201);
  const clientId = clientDevice.body.id;

  assert.equal((await call(`/api/v1/devices/${clientId}/ports`, { cookie })).status, 400);
  assert.equal((await call(`/api/v1/devices/${clientId}/ports`, {
    method: 'POST', cookie, body: { portNumber: 1 },
  })).status, 400);

  const createdPort = await call(`/api/v1/devices/${switchId}/ports`, {
    method: 'POST', cookie, body: { portNumber: 1, name: 'Uplink', vlanId: 30, status: 'up' },
  });
  assert.equal(createdPort.status, 201);
  const portId = createdPort.body.id;
  assert.equal((await call(`/api/v1/devices/${switchId}/ports`, { cookie })).body.length, 1);

  const updatedPort = await call(`/api/v1/devices/${switchId}/ports/${portId}`, {
    method: 'PATCH', cookie, body: { name: 'WAN Uplink', vlanId: 40 },
  });
  assert.equal(updatedPort.status, 200);
  assert.equal(updatedPort.body.name, 'WAN Uplink');
  assert.equal(updatedPort.body.vlan_id, 40);

  assert.equal((await call(`/api/v1/devices/${switchId}/ports/${portId}`, {
    method: 'DELETE', cookie,
  })).status, 200);
  assert.equal((await call(`/api/v1/devices/${switchId}/ports`, { cookie })).body.length, 0);

  assert.equal((await call('/api/v1/auth/logout', {
    method: 'POST', cookie, body: {},
  })).status, 201);
  assert.equal((await call('/api/v1/auth/me', { cookie })).status, 401);

  // Login has a dedicated per-IP limit (5 attempts per 15 minutes),
  // independent of the global API throttle.
  assert.equal((await call('/api/v1/auth/login', {
    method: 'POST', body: { username: 'admin', password: 'wrong-password-1' },
  })).status, 401);
  assert.equal((await call('/api/v1/auth/login', {
    method: 'POST', body: { username: 'admin', password: 'wrong-password-2' },
  })).status, 401);
  assert.equal((await call('/api/v1/auth/login', {
    method: 'POST', body: { username: 'admin', password: 'wrong-password-3' },
  })).status, 429);
});

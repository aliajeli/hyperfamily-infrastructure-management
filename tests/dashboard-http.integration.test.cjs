const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Regression cover for the dashboard ThrottlerException: the dashboard now
// reads one batched endpoint per refresh cycle instead of polling `latest`
// plus one history request per router every second. That keeps the page far
// inside the global 60 req/min API budget while the throttler stays enabled.
test('dashboard refresh stays inside the API throttle budget without disabling it', async t => {
  require('reflect-metadata');
  const { NestFactory } = require('@nestjs/core');
  const cookieParser = require('cookie-parser');
  const { AppModule } = require('../backend-dist/app.module');

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperfamily-dashboard-http-'));
  const previousDatabasePath = process.env.HYPERFAMILY_DATABASE_PATH;
  const previousMigrationsDir = process.env.HYPERFAMILY_MIGRATIONS_DIR;
  process.env.HYPERFAMILY_DATABASE_PATH = path.join(directory, 'dashboard.sqlite');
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

  app = await NestFactory.create(AppModule, { logger: ['error', 'warn'], abortOnError: false });
  app.use(cookieParser());
  await app.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${app.getHttpServer().address().port}`;

  async function call(route, options = {}) {
    const headers = { origin: baseUrl, ...(options.headers || {}) };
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
    return { status: response.status, body, headers: response.headers };
  }

  const bootstrapped = await call('/api/v1/auth/bootstrap', {
    method: 'POST', body: { username: 'admin', password: 'correct-horse-battery-42' },
  });
  assert.equal(bootstrapped.status, 201);
  const cookie = bootstrapped.headers.get('set-cookie').split(';')[0];

  assert.equal((await call('/api/v1/calendar/events')).status, 401);
  const createdEvent = await call('/api/v1/calendar/events', {
    method: 'POST',
    cookie,
    body: {
      title: 'Calendar integration test',
      description: 'Persistent event and reminder acknowledgement',
      jalaliDate: '1405-09-01',
      startsAtUtc: new Date(Date.now() + 60 * 60_000).toISOString(),
      isAllDay: false,
      reminderMinutes: 15,
    },
  });
  assert.equal(createdEvent.status, 201);
  assert.equal(createdEvent.body.title, 'Calendar integration test');
  assert.equal(createdEvent.body.jalaliDate, '1405-09-01');
  assert.equal(createdEvent.body.reminderMinutes, 15);
  const eventId = createdEvent.body.id;
  const listedEvents = await call('/api/v1/calendar/events', { cookie });
  assert.equal(listedEvents.status, 200);
  assert.ok(listedEvents.body.some((event) => event.id === eventId));
  assert.equal((await call('/api/v1/calendar/events/' + eventId + '/acknowledge', { method: 'POST', cookie })).body.acknowledged, true);
  assert.equal((await call('/api/v1/calendar/events/' + eventId + '/acknowledge', { method: 'POST', cookie })).body.acknowledged, false);
  assert.equal((await call('/api/v1/calendar/events/' + eventId, { method: 'DELETE', cookie })).status, 200);
  assert.ok(!(await call('/api/v1/calendar/events', { cookie })).body.some((event) => event.id === eventId));
  assert.equal((await call('/api/v1/calendar/events', { method: 'POST', cookie, body: { title: '', jalaliDate: '1405-09-01', startsAtUtc: new Date().toISOString() } })).status, 400);

  const branch = await call('/api/v1/branches', { method: 'POST', cookie, body: { name: 'Dashboard Branch' } });
  assert.equal(branch.status, 201);
  const branchId = branch.body.id;
  const dashboardDeviceTypes = ['router', 'switch', 'switch', 'switch'];
  for (let index = 0; index < dashboardDeviceTypes.length; index += 1) {
    const device = await call('/api/v1/devices', {
      method: 'POST', cookie, body: { branchId, name: `Dashboard Device ${index + 1}`, deviceType: dashboardDeviceTypes[index] },
    });
    assert.equal(device.status, 201);
  }

  assert.equal((await call('/api/v1/monitoring/dashboard')).status, 401);

  const dashboard = await call('/api/v1/monitoring/dashboard', { cookie });
  assert.equal(dashboard.status, 200);
  for (const key of ['serverTime', 'latest', 'schedules', 'retentionDays', 'routerHistory', 'probeMetrics']) {
    assert.ok(key in dashboard.body, `dashboard payload must include ${key}`);
  }
  assert.equal(dashboard.body.latest.length, 0);
  assert.equal(dashboard.body.retentionDays, 30);
  assert.equal(dashboard.body.schedules.router.intervalSeconds, 60);
  // Since 0.8.0 device status is measured, so "other devices" are polled by
  // default (30s). The interval remains operator-editable in Settings.
  assert.equal(dashboard.body.schedules.nonRouter.enabled, true);
  assert.equal(dashboard.body.schedules.nonRouter.intervalSeconds, 30);
  assert.equal(dashboard.body.probeMetrics.activeProbes, 0);
  assert.equal(JSON.stringify(dashboard.body.routerHistory), '{}');

  assert.equal((await call('/api/v1/monitoring/dashboard?days=0', { cookie })).status, 400);
  assert.equal((await call('/api/v1/monitoring/dashboard?days=31', { cookie })).status, 400);
  assert.equal((await call('/api/v1/monitoring/dashboard?after=not-a-date', { cookie })).status, 400);
  assert.equal((await call('/api/v1/monitoring/probe-metrics', { cookie })).status, 200);

  // System status powers the Diagnostics page from real service state.
  assert.equal((await call('/api/v1/system/status')).status, 401);
  const system = await call('/api/v1/system/status', { cookie });
  assert.equal(system.status, 200);
  assert.equal(system.body.database.integrity, 'ok');
  assert.equal(system.body.database.foreignKeysEnabled, true);
  assert.equal(system.body.database.journalMode.toLowerCase(), 'wal');
  assert.ok(system.body.database.appliedMigrations >= 7);
  assert.equal(system.body.records.branches, 1);
  assert.equal(system.body.records.devices, 4);
  assert.equal(system.body.service.platform, process.platform);
  assert.equal(typeof system.body.database.fileSizeBytes, 'number');
  assert.equal(system.body.backup, null, 'no snapshot exists yet');
  assert.equal(JSON.stringify(system.body).includes('/'), false, 'status must not leak filesystem paths');

  // A dashboard cycle is exactly one request no matter how many routers exist:
  // 20 refresh cycles (2.5 minutes of polling at the 8s cadence) all succeed,
  // whereas the previous per-second + per-router polling needed 100+ requests.
  for (let cycle = 0; cycle < 20; cycle += 1) {
    const refresh = await call('/api/v1/monitoring/dashboard?after=' + encodeURIComponent(new Date().toISOString()), { cookie });
    assert.equal(refresh.status, 200, `refresh cycle ${cycle + 1} must not be throttled`);
  }

  // The global throttle must still be active for abuse protection.
  let throttled = null;
  for (let attempt = 0; attempt < 80 && throttled === null; attempt += 1) {
    const response = await call('/api/v1/monitoring/dashboard', { cookie });
    if (response.status === 429) throttled = response;
  }
  assert.ok(throttled, 'the global API throttle must still reject request floods');
  assert.ok(throttled.headers.get('retry-after'), 'a throttled response must expose Retry-After for client backoff');
});

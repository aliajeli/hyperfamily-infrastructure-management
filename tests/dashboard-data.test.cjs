'use strict';
// Unit coverage for the pure dashboard data helpers used by the single
// batched dashboard endpoint. These helpers decide the incremental refresh
// cursor, history merging/deduplication and 429 backoff, so a regression
// here would reintroduce the ThrottlerException request storm.
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DASHBOARD_REFRESH_MS,
  DASHBOARD_HISTORY_CAP,
  DASHBOARD_BACKOFF_BASE_MS,
  DASHBOARD_BACKOFF_MAX_MS,
  computeDashboardAfter,
  mergeRouterHistory,
  mergeDashboardHistories,
  nextBackoffMs,
} = require('../src/services/dashboard-data.ts');

function sample(id, checkedAt, result = 'reachable') {
  return {
    id,
    device_id: 'router-a',
    result,
    latency_ms: result === 'reachable' ? 5 : null,
    checked_at: checkedAt,
    detail: 'test sample',
  };
}

test('dashboard refresh cadence stays well inside the 60 req/min API budget', () => {
  assert.equal(DASHBOARD_REFRESH_MS, 8000);
  // One batched request per cycle regardless of router count.
  const requestsPerMinute = 60000 / DASHBOARD_REFRESH_MS;
  assert.ok(requestsPerMinute <= 8, 'dashboard must issue at most 8 requests per minute');
});

test('computeDashboardAfter requests a full fetch until every router has samples', () => {
  const routerIds = ['router-a', 'router-b'];
  assert.equal(computeDashboardAfter({}, routerIds), undefined);
  assert.equal(computeDashboardAfter({ 'router-a': [sample(1, '2026-01-01T00:00:00.000Z')] }, routerIds), undefined);
  assert.equal(computeDashboardAfter({ 'router-a': [], 'router-b': [sample(2, '2026-01-01T00:00:00.000Z')] }, routerIds), undefined);
  assert.equal(computeDashboardAfter({}, []), undefined);
});

test('computeDashboardAfter returns the earliest last-sample time so no router misses data', () => {
  const histories = {
    'router-a': [sample(1, '2026-01-01T00:00:00.000Z'), sample(2, '2026-01-01T00:00:08.000Z')],
    'router-b': [sample(3, '2026-01-01T00:00:03.000Z')],
  };
  assert.equal(computeDashboardAfter(histories, ['router-a', 'router-b']), '2026-01-01T00:00:03.000Z');
  assert.equal(computeDashboardAfter(histories, ['router-a']), '2026-01-01T00:00:08.000Z');
});

test('mergeRouterHistory de-duplicates by sample id and sorts chronologically', () => {
  const existing = [sample(2, '2026-01-01T00:00:08.000Z'), sample(1, '2026-01-01T00:00:00.000Z')];
  const incoming = [sample(3, '2026-01-01T00:00:16.000Z'), sample(2, '2026-01-01T00:00:08.000Z')];
  const merged = mergeRouterHistory(existing, incoming);
  assert.deepEqual(merged.map((item) => item.id), [1, 2, 3]);
  // Replaying the same delta must be a no-op (overlapping refresh protection).
  assert.deepEqual(mergeRouterHistory(merged, incoming).map((item) => item.id), [1, 2, 3]);
});

test('mergeRouterHistory bounds memory to the most recent samples', () => {
  const existing = Array.from({ length: 5 }, (_, index) => sample(index + 1, `2026-01-01T00:00:0${index}.000Z`));
  const merged = mergeRouterHistory(existing, [sample(6, '2026-01-01T00:00:06.000Z')], 3);
  assert.deepEqual(merged.map((item) => item.id), [4, 5, 6]);
  assert.equal(mergeRouterHistory(existing, []).length, 5, 'an empty delta must not truncate history');
  assert.ok(DASHBOARD_HISTORY_CAP >= 200);
});

test('mergeDashboardHistories merges every router and drops removed routers', () => {
  const current = {
    'router-a': [sample(1, '2026-01-01T00:00:00.000Z')],
    'router-removed': [sample(9, '2026-01-01T00:00:00.000Z')],
  };
  const incoming = {
    'router-a': [sample(2, '2026-01-01T00:00:08.000Z')],
    'router-b': [sample(3, '2026-01-01T00:00:02.000Z')],
  };
  const merged = mergeDashboardHistories(current, incoming);
  assert.deepEqual(Object.keys(merged).sort(), ['router-a', 'router-b']);
  assert.deepEqual(merged['router-a'].map((item) => item.id), [1, 2]);
  assert.deepEqual(merged['router-b'].map((item) => item.id), [3]);
});

test('nextBackoffMs grows exponentially, honours Retry-After and caps out', () => {
  const first = nextBackoffMs(0);
  assert.ok(first >= DASHBOARD_BACKOFF_BASE_MS * 0.8 && first <= DASHBOARD_BACKOFF_BASE_MS * 1.2, 'first retry starts near the base delay');
  assert.equal(nextBackoffMs(0, 7000), 7000);
  assert.equal(nextBackoffMs(5000, 1000), DASHBOARD_BACKOFF_BASE_MS, 'server hint is floored at the base delay');
  assert.equal(nextBackoffMs(0, DASHBOARD_BACKOFF_MAX_MS * 10), DASHBOARD_BACKOFF_MAX_MS);
  for (const previous of [0, 1000, 2000, 5000]) {
    const delay = nextBackoffMs(previous);
    assert.ok(delay >= DASHBOARD_BACKOFF_BASE_MS && delay <= DASHBOARD_BACKOFF_MAX_MS);
  }
  // Exponential growth without a server hint: second retry is longer than the base.
  assert.ok(nextBackoffMs(DASHBOARD_BACKOFF_BASE_MS) > DASHBOARD_BACKOFF_BASE_MS);
  // Jitter keeps retries from synchronising across clients.
  const attempts = new Set(Array.from({ length: 25 }, () => nextBackoffMs(10_000)));
  assert.ok(attempts.size > 1, 'backoff must include jitter');
});

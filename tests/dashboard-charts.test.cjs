'use strict';
// Unit coverage for the ping-latency chart helpers shared by the dashboard
// branch cards and the branch page. Latency is plotted in milliseconds with
// real gaps for no-reply samples, so these helpers must stay exact.
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildLatencySeries,
  latencyDomain,
  sparklinePath,
  summarizeLatency,
} = require('../src/services/dashboard-data.ts');

const sample = (id, latency, checkedAt, result = 'reachable') => ({
  id,
  device_id: 'router-a',
  result,
  latency_ms: result === 'reachable' ? latency : null,
  checked_at: checkedAt,
  detail: 'test',
});

test('latency series plots ping milliseconds and keeps gaps for no-reply samples', () => {
  const series = buildLatencySeries([
    sample(1, 6, '2026-01-01T00:00:00.000Z'),
    sample(2, 0, '2026-01-01T00:00:08.000Z', 'unreachable'),
    sample(3, 42, '2026-01-01T00:00:16.000Z'),
    sample(4, 0, '2026-01-01T00:00:24.000Z', 'error'),
  ]);
  assert.deepEqual(series.map((point) => point.latency), [6, null, 42, null]);
  assert.equal(series.length, 4);
  assert.ok(series.every((point) => typeof point.time === 'number' && !Number.isNaN(point.time)));
  assert.equal(buildLatencySeries(Array.from({ length: 200 }, (_, index) => sample(index + 1, 5, new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString())), 60).length, 60);
});

test('latency summary reports latest, average, minimum and maximum in ms', () => {
  const summary = summarizeLatency([
    sample(1, 10, '2026-01-01T00:00:00.000Z'),
    sample(2, 0, '2026-01-01T00:00:08.000Z', 'unreachable'),
    sample(3, 20, '2026-01-01T00:00:16.000Z'),
    sample(4, 30, '2026-01-01T00:00:24.000Z'),
  ]);
  assert.equal(summary.latest, 30);
  assert.equal(summary.average, 20);
  assert.equal(summary.minimum, 10);
  assert.equal(summary.maximum, 30);
  assert.equal(summary.reachable, 3);
  assert.equal(summary.total, 4);
  assert.deepEqual(summarizeLatency([]), { latest: null, average: null, minimum: null, maximum: null, reachable: 0, total: 0 });
  assert.equal(summarizeLatency([sample(5, 0, '2026-01-01T00:00:00.000Z', 'unreachable')]).latest, null, 'no-reply must not report a latency');
});

test('latency domain is padded for readability and never collapses', () => {
  assert.deepEqual(latencyDomain([]), [0, 100]);
  assert.deepEqual(latencyDomain([sample(1, 4, '2026-01-01T00:00:00.000Z')]), [0, 20]);
  assert.deepEqual(latencyDomain([sample(1, 240, '2026-01-01T00:00:00.000Z')]), [0, 300]);
  const [low, high] = latencyDomain([sample(1, 55, '2026-01-01T00:00:00.000Z')]);
  assert.equal(low, 0);
  assert.ok(high > 55);
});

test('branch sparkline scales with latency instead of a flat reachable line', () => {
  const fast = sparklinePath([sample(1, 2, '2026-01-01T00:00:00.000Z'), sample(2, 40, '2026-01-01T00:00:08.000Z')]);
  const slow = sparklinePath([sample(1, 40, '2026-01-01T00:00:00.000Z'), sample(2, 40, '2026-01-01T00:00:08.000Z')]);
  assert.notEqual(fast, slow, 'a 2 ms and a 40 ms reply must not plot the same line');
  assert.equal(sparklinePath([]), '');
  const gaps = sparklinePath([sample(1, 0, '2026-01-01T00:00:00.000Z', 'unreachable')]);
  assert.match(gaps, /^\d+\.\d,18\.0$/, 'a no-reply sample plots at the bottom of the sparkline');
});

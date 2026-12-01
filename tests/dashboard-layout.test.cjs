'use strict';
// Unit coverage for the draggable dashboard widget layout and the ping
// latency chart helpers. These are pure modules shared by the dashboard and
// the branch page, so a regression here would break saved arrangements or
// bring back the online/offline-only chart.
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DASHBOARD_LAYOUT_STORAGE_KEY,
  DASHBOARD_COLS,
  DASHBOARD_WIDGET_IDS,
  defaultDashboardLayouts,
  layoutSignature,
  loadDashboardLayouts,
  mergeDashboardLayouts,
  saveDashboardLayouts,
  serializeDashboardLayouts,
} = require('../src/services/dashboard-layout.ts');
const {
  buildLatencySeries,
  latencyDomain,
  sparklinePath,
  summarizeLatency,
} = require('../src/services/dashboard-data.ts');

const memoryStorage = (initial = {}) => {
  const data = { ...initial };
  return {
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => { data[key] = value; },
    data,
  };
};

const sample = (id, latency, checkedAt, result = 'reachable') => ({
  id,
  device_id: 'router-a',
  result,
  latency_ms: result === 'reachable' ? latency : null,
  checked_at: checkedAt,
  detail: 'test',
});

test('default layout places every widget exactly once on each breakpoint', () => {
  const layouts = defaultDashboardLayouts();
  for (const breakpoint of Object.keys(layouts)) {
    const ids = layouts[breakpoint].map((item) => item.i).sort();
    assert.deepEqual(ids, [...DASHBOARD_WIDGET_IDS].sort(), 'breakpoint ' + breakpoint + ' is missing a widget');
    for (const item of layouts[breakpoint]) {
      assert.ok(item.w >= 1 && item.w <= DASHBOARD_COLS[breakpoint], 'widget must fit the column count');
      assert.ok(item.x >= 0 && item.x + item.w <= DASHBOARD_COLS[breakpoint], 'widget must fit horizontally');
      assert.ok(item.y >= 0 && item.h >= 1);
    }
  }
});

test('stored arrangements are restored per breakpoint', () => {
  const storage = memoryStorage();
  const custom = defaultDashboardLayouts();
  custom.lg = custom.lg.map((item) => (item.i === 'probe' ? { ...item, x: 0, y: 0, w: 6, h: 6 } : item));
  saveDashboardLayouts(storage, custom);
  assert.ok(storage.data[DASHBOARD_LAYOUT_STORAGE_KEY]);
  const restored = loadDashboardLayouts(storage);
  const probe = restored.lg.find((item) => item.i === 'probe');
  assert.deepEqual({ x: probe.x, y: probe.y, w: probe.w, h: probe.h }, { x: 0, y: 0, w: 6, h: 6 });
});

test('malformed or hostile stored layouts fall back to a complete default', () => {
  for (const stored of [null, undefined, [], 'nope', 42, { lg: 'nope' }, { lg: [{ i: 'unknown', x: 0, y: 0, w: 1, h: 1 }] }]) {
    const merged = mergeDashboardLayouts(stored);
    assert.deepEqual(merged.lg.map((item) => item.i).sort(), [...DASHBOARD_WIDGET_IDS].sort());
  }
  const invalidJsonStorage = { getItem: () => '{not json', setItem: () => {} };
  assert.deepEqual(loadDashboardLayouts(invalidJsonStorage).lg.map((item) => item.i).sort(), [...DASHBOARD_WIDGET_IDS].sort());
});

test('out-of-range and duplicated entries are clamped, dropped or de-duplicated', () => {
  const merged = mergeDashboardLayouts({ sm: [
    { i: 'branches', x: 99, y: -5, w: 99, h: 3 },
    { i: 'branches', x: 0, y: 0, w: 1, h: 1 },
    { i: 'probe', x: 'x', y: 0, w: 1, h: 1 },
  ] });
  const branches = merged.sm.filter((item) => item.i === 'branches');
  assert.equal(branches.length, 1, 'duplicate widget ids are collapsed');
  assert.equal(branches[0].w, DASHBOARD_COLS.sm, 'width is clamped to the column count');
  assert.equal(branches[0].x, 0);
  assert.equal(branches[0].y, 0, 'negative y is clamped');
  assert.equal(merged.sm.some((item) => item.i === 'probe'), true, 'a widget with non-numeric geometry falls back to the default');
  assert.deepEqual(merged.sm.map((item) => item.i).sort(), [...DASHBOARD_WIDGET_IDS].sort());
});

test('serialised layouts keep only geometry and are stable for comparison', () => {
  const layouts = defaultDashboardLayouts();
  const serialized = serializeDashboardLayouts(layouts);
  assert.equal(layoutSignature(serialized), layoutSignature(layouts));
  assert.deepEqual(Object.keys(serialized.lg[0]).sort(), ['h', 'i', 'w', 'x', 'y']);
  const moved = { ...layouts, lg: layouts.lg.map((item) => (item.i === 'stats' ? { ...item, y: 4 } : item)) };
  assert.notEqual(layoutSignature(moved), layoutSignature(layouts));
});

test('saving without storage support never throws', () => {
  assert.doesNotThrow(() => saveDashboardLayouts(undefined, defaultDashboardLayouts()));
  assert.doesNotThrow(() => saveDashboardLayouts({ setItem: () => { throw new Error('quota'); } }, defaultDashboardLayouts()));
  assert.deepEqual(loadDashboardLayouts(undefined).lg.map((item) => item.i).sort(), [...DASHBOARD_WIDGET_IDS].sort());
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

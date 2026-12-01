/**
 * Pure dashboard data helpers: history merging, incremental refresh
 * cursors and rate-limit backoff. Kept free of React and fetch so the
 * behavior can be unit tested directly.
 */
export interface HistorySample {
  id: number;
  device_id: string;
  result: 'reachable' | 'unreachable' | 'error';
  latency_ms: number | null;
  checked_at: string;
  detail: string;
}

/** Display refresh cadence. Independent from the ICMP probe interval. */
export const DASHBOARD_REFRESH_MS = 8000;
/** Maximum history samples kept per router in the browser. */
export const DASHBOARD_HISTORY_CAP = 2000;
/** First backoff delay after a throttled response. */
export const DASHBOARD_BACKOFF_BASE_MS = 2000;
/** Maximum backoff delay between dashboard refresh attempts. */
export const DASHBOARD_BACKOFF_MAX_MS = 60000;

/**
 * Compute the incremental `after` cursor for the batched dashboard endpoint.
 * Returns undefined (full fetch) when any router has no samples yet, so a
 * newly registered router always receives its complete bounded history.
 */
export function computeDashboardAfter(
  histories: Record<string, HistorySample[]>,
  routerIds: string[],
): string | undefined {
  if (routerIds.length === 0) return undefined;
  let earliest: string | undefined;
  for (const id of routerIds) {
    const samples = histories[id];
    if (!samples || samples.length === 0) return undefined;
    const last = samples[samples.length - 1].checked_at;
    if (earliest === undefined || last < earliest) earliest = last;
  }
  return earliest;
}

/**
 * Merge incoming samples into the existing series, de-duplicating by sample
 * id, sorting chronologically and keeping only the most recent `cap` entries.
 */
export function mergeRouterHistory(
  existing: HistorySample[],
  incoming: HistorySample[],
  cap: number = DASHBOARD_HISTORY_CAP,
): HistorySample[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((sample) => sample.id));
  const merged = [...existing];
  for (const sample of incoming) {
    if (!seen.has(sample.id)) {
      seen.add(sample.id);
      merged.push(sample);
    }
  }
  merged.sort((a, b) =>
    a.checked_at === b.checked_at ? a.id - b.id : a.checked_at < b.checked_at ? -1 : 1,
  );
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}

/**
 * Merge a batched dashboard history payload into the current client state.
 * Routers missing from the payload (for example a deleted router) are
 * dropped; every returned router is merged incrementally.
 */
export function mergeDashboardHistories(
  current: Record<string, HistorySample[]>,
  incoming: Record<string, HistorySample[]>,
  cap: number = DASHBOARD_HISTORY_CAP,
): Record<string, HistorySample[]> {
  const next: Record<string, HistorySample[]> = {};
  for (const [deviceId, samples] of Object.entries(incoming)) {
    next[deviceId] = mergeRouterHistory(current[deviceId] ?? [], samples, cap);
  }
  return next;
}

/**
 * Next delay after a failed dashboard refresh. Honors the server
 * `Retry-After` hint when present; otherwise doubles the previous delay
 * with ±20% jitter, capped at DASHBOARD_BACKOFF_MAX_MS.
 */
export function nextBackoffMs(previousMs: number, retryAfterMs?: number): number {
  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.min(DASHBOARD_BACKOFF_MAX_MS, Math.max(retryAfterMs, DASHBOARD_BACKOFF_BASE_MS));
  }
  const doubled = previousMs > 0 ? previousMs * 2 : DASHBOARD_BACKOFF_BASE_MS;
  const jittered = doubled * (0.8 + Math.random() * 0.4);
  // Never retry faster than the base delay even after negative jitter.
  return Math.min(DASHBOARD_BACKOFF_MAX_MS, Math.max(DASHBOARD_BACKOFF_BASE_MS, Math.round(jittered)));
}

/** One chart point: a ping latency measurement (ms) or a no-reply gap. */
export interface LatencyPoint {
  label: string;
  time: number;
  latency: number | null;
  result: HistorySample['result'];
}

/**
 * Build a latency chart series from router history.
 *
 * The router chart shows the *ping latency in milliseconds* for each sample
 * instead of collapsing everything to online/offline. No-reply and probe
 * errors keep a `null` latency so the line shows a real gap; the domain is
 * padded so a 4 ms reply and a 300 ms reply are both readable.
 */
export function buildLatencySeries(samples: HistorySample[], limit = 60): LatencyPoint[] {
  const recent = limit > 0 && samples.length > limit ? samples.slice(samples.length - limit) : samples;
  return recent.map((sample) => ({
    label: new Date(sample.checked_at).toLocaleTimeString(),
    time: Date.parse(sample.checked_at),
    latency: sample.result === 'reachable' && typeof sample.latency_ms === 'number' ? sample.latency_ms : null,
    result: sample.result,
  }));
}

/** Latency summary used by the branch cards and the branch detail page. */
export function summarizeLatency(samples: HistorySample[]): {
  latest: number | null;
  average: number | null;
  minimum: number | null;
  maximum: number | null;
  reachable: number;
  total: number;
} {
  const measured = samples
    .filter((sample) => sample.result === 'reachable' && typeof sample.latency_ms === 'number')
    .map((sample) => sample.latency_ms as number);
  const latestReachable = [...samples].reverse().find((sample) => sample.result === 'reachable');
  return {
    latest: latestReachable && typeof latestReachable.latency_ms === 'number' ? latestReachable.latency_ms : null,
    average: measured.length ? Math.round(measured.reduce((sum, value) => sum + value, 0) / measured.length) : null,
    minimum: measured.length ? Math.min(...measured) : null,
    maximum: measured.length ? Math.max(...measured) : null,
    reachable: samples.filter((sample) => sample.result === 'reachable').length,
    total: samples.length,
  };
}

/**
 * Y-axis domain for the latency chart, padded and never below a readable
 * minimum so a 2 ms plot does not look like a flat line at the top.
 */
export function latencyDomain(samples: HistorySample[]): [number, number] {
  const measured = samples
    .filter((sample) => sample.result === 'reachable' && typeof sample.latency_ms === 'number')
    .map((sample) => sample.latency_ms as number);
  if (measured.length === 0) return [0, 100];
  const highest = Math.max(...measured);
  return [0, Math.max(20, Math.ceil((highest * 1.25) / 10) * 10)];
}

/** Compact sparkline points for a ping-latency trend inside a branch card. */
export function sparklinePath(samples: HistorySample[], limit = 24): string {
  const points = buildLatencySeries(samples, limit);
  if (points.length === 0) return '';
  const values = points.map((point) => (point.latency === null ? null : point.latency));
  const highest = Math.max(20, ...values.filter((value): value is number => value !== null));
  return points
    .map((point, index) => {
      const x = points.length === 1 ? 42 : (index * 84) / (points.length - 1);
      const y = point.latency === null ? 18 : 18 - Math.min(18, (point.latency / highest) * 16);
      return x.toFixed(1) + ',' + y.toFixed(1);
    })
    .join(' ');
}

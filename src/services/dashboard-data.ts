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

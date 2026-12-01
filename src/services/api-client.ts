import type { HistorySample } from './dashboard-data';

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs?: number) {
    super(message);
    this.name = 'ApiError';
  }
}
export interface AuthUser { id: string; username: string; }
export interface ScheduleState { enabled: boolean; intervalSeconds: number; nextRunAt: string | null; lastRunAt: string | null; lastError: string; timeZone: string; }
export interface LatestCheck { device_id: string; device_name: string; management_ip: string; branch_name: string; result: 'reachable' | 'unreachable' | 'error'; latency_ms: number | null; checked_at: string; detail: string; }
export interface ProbeMetrics { activeProbes: number; queuedProbes: number; maxConcurrentProbes: number; maxQueuedProbes: number; totalProbes: number; skippedOverlap: number; skippedBackoff: number; skippedQueueFull: number; probeErrors: number; lastProbeDurationMs: number | null; lastProbeFinishedAt: string | null; }
export interface DashboardPayload {
  serverTime: string;
  latest: LatestCheck[];
  schedules: { router: ScheduleState; nonRouter: ScheduleState };
  retentionDays: number;
  routerHistory: Record<string, HistorySample[]>;
  probeMetrics: ProbeMetrics;
}
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  let response: Response;
  try { response = await fetch(path, { ...init, headers, credentials: 'same-origin', cache: 'no-store' }); }
  catch { throw new ApiError('Backend is unreachable. Confirm that the local service is running.', 0); }
  if (response.status === 204) return undefined as T;
  const type = response.headers.get('content-type') || '';
  const payload: unknown = type.includes('application/json') ? await response.json().catch(() => null) : await response.text().catch(() => '');
  if (!response.ok) {
    if (response.status === 429) {
      const retryAfter = response.headers.get('retry-after');
      const retryAfterMs = retryAfter !== null && Number.isFinite(Number(retryAfter)) ? Number(retryAfter) * 1000 : undefined;
      throw new ApiError('Too many requests. The service is rate-limiting requests; please wait a moment and retry.', 429, retryAfterMs);
    }
    const body = payload as { message?: string | string[]; error?: string } | null;
    const message = Array.isArray(body?.message) ? body.message.join(' ') : body?.message || body?.error || (typeof payload === 'string' ? payload : '');
    throw new ApiError(message || 'Request failed (HTTP ' + response.status + ').', response.status);
  }
  return payload as T;
}
const json = (method: string, body?: unknown): RequestInit => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
export const api = {
  auth: {
    bootstrapStatus: () => request<{ initialized: boolean }>('/api/v1/auth/bootstrap-status'),
    bootstrap: (username: string, password: string) => request<{ user: AuthUser; expiresAt: string }>('/api/v1/auth/bootstrap', json('POST', { username, password })),
    login: (username: string, password: string) => request<{ user: AuthUser; expiresAt: string }>('/api/v1/auth/login', json('POST', { username, password })),
    me: () => request<AuthUser>('/api/v1/auth/me'),
    logout: () => request<{ success: boolean }>('/api/v1/auth/logout', json('POST')),
  },
  branches: {
    list: () => request<Record<string, unknown>[]>('/api/v1/branches'),
    create: (input: Record<string, unknown>) => request<Record<string, unknown>>('/api/v1/branches', json('POST', input)),
    update: (id: string, input: Record<string, unknown>) => request<Record<string, unknown>>('/api/v1/branches/' + encodeURIComponent(id), json('PATCH', input)),
    remove: (id: string) => request<{ success: boolean }>('/api/v1/branches/' + encodeURIComponent(id), json('DELETE')),
  },
  devices: {
    list: (filters: { branchId?: string; type?: string } = {}) => { const query = new URLSearchParams(); if (filters.branchId) query.set('branchId', filters.branchId); if (filters.type) query.set('type', filters.type); const suffix = query.toString(); return request<Record<string, unknown>[]>('/api/v1/devices' + (suffix ? '?' + suffix : '')); },
    create: (input: Record<string, unknown>) => request<Record<string, unknown>>('/api/v1/devices', json('POST', input)),
    update: (id: string, input: Record<string, unknown>) => request<Record<string, unknown>>('/api/v1/devices/' + encodeURIComponent(id), json('PATCH', input)),
    remove: (id: string) => request<{ success: boolean }>('/api/v1/devices/' + encodeURIComponent(id), json('DELETE')),
  },
  monitoring: {
    dashboard: (days?: number, after?: string) => {
      const query = new URLSearchParams();
      if (days !== undefined) query.set('days', String(days));
      if (after) query.set('after', after);
      const suffix = query.toString();
      return request<DashboardPayload>('/api/v1/monitoring/dashboard' + (suffix ? '?' + suffix : ''));
    },
    probeMetrics: () => request<ProbeMetrics>('/api/v1/monitoring/probe-metrics'),
    routerSchedule: () => request<ScheduleState>('/api/v1/monitoring/router-schedule'),
    updateRouterSchedule: (enabled: boolean, intervalSeconds: number) => request<ScheduleState>('/api/v1/monitoring/router-schedule', json('PUT', { enabled, intervalSeconds })),
    schedule: () => request<ScheduleState>('/api/v1/monitoring/schedule'),
    updateSchedule: (enabled: boolean, intervalSeconds: number) => request<ScheduleState>('/api/v1/monitoring/schedule', json('PUT', { enabled, intervalSeconds })),
    latest: () => request<LatestCheck[]>('/api/v1/monitoring/latest'),
    routerHistory: (deviceId: string, days: number, after?: string) => request<HistorySample[]>('/api/v1/monitoring/routers/' + encodeURIComponent(deviceId) + '/history?days=' + days + (after ? '&after=' + encodeURIComponent(after) : '')),
    historyRetention: () => request<{ days: number; allowedDays: number[] }>('/api/v1/monitoring/history-retention'),
    updateHistoryRetention: (days: number) => request<{ days: number; allowedDays: number[] }>('/api/v1/monitoring/history-retention', json('PUT', { days })),
    check: (deviceIds?: string[]) => request<{ checked: number; skipped?: number; message?: string; results: { deviceId: string; deviceName: string; ipAddress: string; result: 'reachable' | 'unreachable' | 'error'; latencyMs: number | null; checkedAt: string; detail: string }[] }>('/api/v1/monitoring/check', json('POST', deviceIds ? { deviceIds } : {})),
  },
  system: {
    status: () => request<{
      serverTime: string;
      applicationVersion: string;
      service: { uptimeSeconds: number; nodeVersion: string; platform: string; architecture: string; pid: number; memoryRssBytes: number };
      database: { ready: boolean; integrity: string; foreignKeysEnabled: boolean; journalMode: string; latencyMs: number; fileSizeBytes: number; usedBytes: number; freeBytes: number; appliedMigrations: number };
      records: { branches: number; devices: number; switchPorts: number; users: number; auditEvents: number; latestChecks: number; routerHistorySamples: number };
      backup: { id: string; createdAt: string; trigger: string; sizeBytes: number; schemaVersion: string; verifiedSha256: boolean } | null;
      monitoring: { latestChecks: number; routerHistorySamples: number };
    }>('/api/v1/system/status'),
  },
  updates: {
    check: (channel: string) => request<{ state: string; channel: string; currentVersion: string; version: string; message: string; size: number; packageType: 'delta' | 'full' | null; baseVersion?: string; releaseUrl: string }>('/api/v1/updates/check?channel=' + encodeURIComponent(channel)),
    status: () => request<{ state: string; channel?: string; version?: string; message?: string; phase?: string; packageType?: 'delta' | 'full'; baseVersion?: string; percent?: number; transferredBytes?: number; totalBytes?: number; bytesPerSecond?: number; releaseUrl?: string }>('/api/v1/updates/status'),
    download: (channel: string) => request<Record<string, unknown>>('/api/v1/updates/download?channel=' + encodeURIComponent(channel), json('POST')),
    install: () => request<Record<string, unknown>>('/api/v1/updates/install', json('POST')),
  },
  backups: {
    list: () => request<{
      items: {
        id: string; createdAt: string; sizeBytes: number; sha256: string;
        schemaVersion: string; trigger: 'automatic' | 'manual';
        recordCounts: { branches: number; devices: number; switchPorts: number };
      }[];
      schedule: { enabled: boolean; frequency: string; localTime: string; retentionCount: number; timeZone: string };
    }>('/api/v1/backups'),
    create: () => request<{ backup: {
      id: string; createdAt: string; sizeBytes: number; sha256: string;
      schemaVersion: string; trigger: 'automatic' | 'manual';
      recordCounts: { branches: number; devices: number; switchPorts: number };
    } }>('/api/v1/backups', json('POST', {})),
    preview: (id: string) => request<{
      id: string; createdAt: string; schemaVersion: string; integrity: 'ok';
      recordCounts: { branches: number; devices: number; switchPorts: number };
      branches: { id: string; name: string; warehouseId: string; manager: string; managerPhone: string; deputy: string; deputyPhone: string; links: [string, string, string] }[];
      devices: { id: string; branchName: string; parentDeviceName: string | null; type: string; name: string; hostname: string; vendor: string; model: string; managementIp: string; macAddress: string; managementVlan: number | null; location: string; status: string; notes: string }[];
      switchPorts: { id: string; deviceName: string; branchName: string; portNumber: number; name: string; status: string; vlanId: number | null; ipAddress: string; details: string; source: string }[];
      truncated: { branches: boolean; devices: boolean; switchPorts: boolean };
    }>('/api/v1/backups/' + encodeURIComponent(id) + '/preview'),
    downloadUrl: (id: string) => '/api/v1/backups/' + encodeURIComponent(id) + '/download',
  },
  ports: {
    list: (deviceId: string) => request<Record<string, unknown>[]>('/api/v1/devices/' + encodeURIComponent(deviceId) + '/ports'),
    create: (deviceId: string, input: Record<string, unknown>) => request<Record<string, unknown>>('/api/v1/devices/' + encodeURIComponent(deviceId) + '/ports', json('POST', input)),
    update: (deviceId: string, portId: string, input: Record<string, unknown>) => request<Record<string, unknown>>('/api/v1/devices/' + encodeURIComponent(deviceId) + '/ports/' + encodeURIComponent(portId), json('PATCH', input)),
    remove: (deviceId: string, portId: string) => request<{ success: boolean }>('/api/v1/devices/' + encodeURIComponent(deviceId) + '/ports/' + encodeURIComponent(portId), json('DELETE')),
  },
};

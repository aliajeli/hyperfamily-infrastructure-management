/**
 * Backend access for the console.
 *
 * The service exposes snake_case rows; every mapping happens here, once, so the
 * components only ever see the camelCase domain types below. Any endpoint that
 * cannot be reached reports it through `ApiError` instead of hiding it.
 */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** True for any 401: missing session, expired token or revoked cookie. */
export const isUnauthorized = (error: unknown): boolean => error instanceof ApiError && error.status === 401;

/**
 * Called whenever the service answers 401 so the shell can send the operator
 * back to the sign-in card. Sign-in and bootstrap requests opt out, otherwise a
 * wrong password would look like an expired session.
 */
let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (handler: (() => void) | null) => {
  onUnauthorized = handler;
};

type RequestInitWithAuth = RequestInit & { skipAuthRedirect?: boolean };

async function request<T>(path: string, options: RequestInitWithAuth = {}): Promise<T> {
  const { skipAuthRedirect, ...init } = options;
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers, credentials: 'same-origin', cache: 'no-store' });
  } catch {
    throw new ApiError('The local service is unreachable. Confirm that it is running.', 0);
  }
  if (response.status === 204) return undefined as T;
  const type = response.headers.get('content-type') ?? '';
  const payload: unknown = type.includes('application/json')
    ? await response.json().catch(() => null)
    : await response.text().catch(() => '');
  if (!response.ok) {
    if (response.status === 401 && !skipAuthRedirect) onUnauthorized?.();
    if (response.status === 429) {
      const header = response.headers.get('retry-after');
      const retryAfterMs = header !== null && Number.isFinite(Number(header)) ? Number(header) * 1000 : undefined;
      throw new ApiError('The service is rate-limiting requests. Wait a moment and retry.', 429, retryAfterMs);
    }
    const body = payload as { message?: string | string[]; error?: string } | null;
    const message = Array.isArray(body?.message)
      ? body.message.join(' ')
      : body?.message ?? body?.error ?? (typeof payload === 'string' ? payload : '');
    throw new ApiError(message || `Request failed (HTTP ${response.status}).`, response.status);
  }
  return payload as T;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

/** True when opened as a local file: no origin, so the API cannot be called. */
export const isFilePreview = typeof window !== 'undefined' && window.location.protocol === 'file:';

/* ------------------------------------------------------------- domain types */

/** 'Unknown' means never measured; it is deliberately not 'Warning' or 'Offline'. */
export type Status = 'Online' | 'Warning' | 'Offline' | 'Maintenance' | 'Unknown';

export type Branch = {
  id: string;
  name: string;
  warehouseId: string;
  manager: string;
  managerPhone: string;
  deputy: string;
  deputyPhone: string;
  links: [string, string, string];
  deviceCount: number;
};

export type Device = {
  id: string;
  name: string;
  type: string;
  branch: string;
  ip: string;
  status: Status;
  /** When the probe last measured this device; empty when never measured. */
  lastChecked: string;
  updated: string;
};

export type SwitchPort = {
  id: string;
  device_id: string;
  port_number: number;
  name: string;
  status: 'unknown' | 'up' | 'down';
  vlan_id: number | null;
  ip_address: string;
  details: string;
  source: 'manual' | 'snmp';
  updated_at: string;
};

export type PortDiscovery = {
  deviceId: string;
  deviceName: string;
  host: string;
  sysName: string;
  sysDescr: string;
  discovered: {
    portNumber: number;
    name: string;
    status: 'up' | 'down';
    vlanId: number | null;
    details: string;
  }[];
  keptManual: number;
  checkedAt: string;
};

export type Schedule = {
  enabled: boolean;
  intervalSeconds: number;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastError: string;
  timeZone: string;
};

export type LatestCheck = {
  device_id: string;
  device_name: string;
  management_ip: string;
  branch_name: string;
  result: 'reachable' | 'unreachable' | 'error';
  latency_ms: number | null;
  checked_at: string;
  detail: string;
};

export type ProbeMetrics = {
  activeProbes: number;
  queuedProbes: number;
  maxConcurrentProbes: number;
  totalProbes: number;
  probeErrors: number;
  lastProbeDurationMs: number | null;
};

export type HistorySample = { checked_at: string; latency_ms: number | null };

export type DashboardPayload = {
  serverTime: string;
  latest: LatestCheck[];
  schedules: { router: Schedule; nonRouter: Schedule };
  retentionDays: number;
  routerHistory: Record<string, HistorySample[]>;
  probeMetrics: ProbeMetrics;
};

export type SystemStatus = {
  serverTime: string;
  applicationVersion: string;
  service: {
    uptimeSeconds: number;
    nodeVersion: string;
    platform: string;
    architecture: string;
    pid: number;
    memoryRssBytes: number;
  };
  database: {
    ready: boolean;
    integrity: string;
    foreignKeysEnabled: boolean;
    journalMode: string;
    latencyMs: number;
    fileSizeBytes: number;
    usedBytes: number;
    appliedMigrations: number;
  };
  records: {
    branches: number;
    devices: number;
    switchPorts: number;
    users: number;
    auditEvents: number;
    latestChecks: number;
    routerHistorySamples: number;
  };
  backup: { id: string; createdAt: string; verifiedSha256: boolean } | null;
};

export type UpdateStatus = {
  state: string;
  channel?: string;
  version?: string;
  message?: string;
  phase?: string;
  percent?: number;
  packageType?: 'delta' | 'full';
  baseVersion?: string;
  releaseUrl?: string;
  transferredBytes?: number;
  totalBytes?: number;
  bytesPerSecond?: number;
  downloadedPath?: string;
  /** Which transfer attempt is running, and why the previous one failed. */
  downloadAttempt?: number;
  downloadMaxAttempts?: number;
  downloadResumed?: boolean;
  downloadResumeFrom?: number;
  /** Why the full package was used instead of the incremental one. */
  deltaFallback?: string;
};

export type UpdateCheck = {
  state: 'current' | 'available';
  channel: string;
  currentVersion: string;
  version: string;
  message: string;
  size: number;
  packageType: 'delta' | 'full' | null;
  baseVersion?: string;
  /** Set when the incremental package could not be used; explains why. */
  deltaFallback?: string;
  releaseUrl: string;
};

export type InstalledRelease = {
  current: string;
  active: { version: string; path: string; activatedAtUtc: string } | null;
};

export type BackupRecord = {
  id: string;
  createdAt: string;
  sizeBytes: number;
  trigger: 'automatic' | 'manual';
  recordCounts: { branches: number; devices: number; switchPorts: number };
};

export type CameraSource = {
  deviceId: string;
  deviceName: string;
  branchName: string;
  host: string;
  secure: boolean;
  hasCredentials: boolean;
};

export type CameraChannel = {
  id: string;
  name: string;
  /** 'unknown' is distinct from 'offline': a missing status row is not a verdict. */
  state: 'online' | 'offline' | 'unknown';
  ip: string;
  managementPort: string;
  detectResult: string;
  streaming: boolean;
  sourceInputPort: string;
};

export type CameraCredentialTest = {
  ok: boolean;
  error: string;
  errorKind: '' | 'auth' | 'network' | 'protocol' | 'unsupported';
  deviceInfo: { model: string; serial: string; firmware: string } | null;
  latencyMs: number | null;
};

export type CameraProbe = {
  source: CameraSource;
  reachable: boolean;
  error: string;
  errorKind: '' | 'auth' | 'network' | 'protocol' | 'unsupported';
  deviceInfo: { model: string; serial: string; firmware: string } | null;
  channels: CameraChannel[];
  checkedAt: string;
  latencyMs: number | null;
  discovery: {
    source: string;
    authoritative: boolean;
    attempted: {
      path: string;
      httpStatus: number;
      contentType: string;
      bytes: number;
      result: string;
      error: string;
      parse: {
        rootElement?: string;
        elements?: number;
        error?: string;
        census?: { name: string; count: number }[];
        excerpt?: string;
      };
    }[];
  };
};

export type CameraDiagnostic = {
  path: string;
  ok: boolean;
  status: number;
  contentType: string;
  bytes: number;
  excerpt: string;
  error?: string;
  parse: { rootElement: string; elements: number; error: string; census: { name: string; count: number }[] };
};

export type CameraDiagnosis = { ok: boolean; error: string; results: CameraDiagnostic[] };

/** A camera remembered from the last successful probe. */
export type StoredCamera = {
  id: string;
  deviceId: string;
  deviceName: string;
  branchName: string;
  channelId: string;
  name: string;
  ip: string;
  managementPort: string;
  state: 'online' | 'offline' | 'unknown';
  detectResult: string;
  sourceInputPort: string;
  listedBy: string;
  firstSeenAt: string;
  lastCheckedAt: string | null;
};

export type BackupList = {
  items: BackupRecord[];
  schedule: { enabled: boolean; frequency: string; localTime: string; retentionCount: number; timeZone: string };
};

/* ------------------------------------------------------------------ mapping */

type Row = Record<string, unknown>;
const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));

const DEVICE_TYPES: Record<string, string> = {
  access_point: 'Access Point',
  router: 'Router',
  switch: 'Switch',
  nvr: 'NVR',
  camera: 'Camera',
  checkout: 'Checkout',
  client: 'Client',
  pos: 'POS',
  server: 'Server',
  printer: 'Printer',
  scale: 'Scale',
  pda: 'PDA',
  other: 'Other',
};

const STATUS: Record<string, Status> = {
  online: 'Online',
  warning: 'Warning',
  offline: 'Offline',
  maintenance: 'Maintenance',
  unknown: 'Unknown',
};

export const deviceTypeOptions = Object.values(DEVICE_TYPES);
export const apiDeviceType = (label: string) => label.toLowerCase().replace(/\s+/g, '_');

const mapBranch = (row: Row): Branch => ({
  id: text(row.id),
  name: text(row.name),
  warehouseId: text(row.warehouse_id),
  manager: text(row.manager_name),
  managerPhone: text(row.manager_phone),
  deputy: text(row.deputy_name),
  deputyPhone: text(row.deputy_phone),
  links: [text(row.link_1), text(row.link_2), text(row.link_3)],
  deviceCount: Number(row.device_count ?? 0),
});

const mapDevice = (row: Row): Device => {
  const rawType = text(row.device_type) || 'other';
  const rawStatus = text(row.status).toLowerCase();
  const updated = text(row.updated_at);
  return {
    id: text(row.id),
    name: text(row.name),
    type: DEVICE_TYPES[rawType] ?? rawType,
    branch: text(row.branch_name),
    ip: text(row.management_ip),
    status: STATUS[rawStatus] ?? 'Unknown',
    lastChecked: text(row.last_checked_at),
    updated: updated ? new Date(updated).toLocaleString() : '—',
  };
};

/* --------------------------------------------------------------------- api */

export const api = {
  auth: {
    bootstrapStatus: () => request<{ initialized: boolean }>('/api/v1/auth/bootstrap-status'),
    bootstrap: (username: string, password: string) =>
      request<{ user: { id: string; username: string } }>('/api/v1/auth/bootstrap', { ...json('POST', { username, password }), skipAuthRedirect: true }),
    login: (username: string, password: string) =>
      request<{ user: { id: string; username: string } }>('/api/v1/auth/login', { ...json('POST', { username, password }), skipAuthRedirect: true }),
    me: () => request<{ id: string; username: string }>('/api/v1/auth/me', { skipAuthRedirect: true }),
    logout: () => request<{ success: boolean }>('/api/v1/auth/logout', json('POST')),
  },
  branches: {
    list: async () => (await request<Row[]>('/api/v1/branches')).map(mapBranch),
    create: async (input: Row) => mapBranch(await request<Row>('/api/v1/branches', json('POST', input))),
    update: async (id: string, input: Row) =>
      mapBranch(await request<Row>(`/api/v1/branches/${encodeURIComponent(id)}`, json('PATCH', input))),
    remove: (id: string) => request<{ success: boolean }>(`/api/v1/branches/${encodeURIComponent(id)}`, json('DELETE')),
  },
  devices: {
    list: async () => (await request<Row[]>('/api/v1/devices')).map(mapDevice),
    create: async (input: Row) => mapDevice(await request<Row>('/api/v1/devices', json('POST', input))),
    update: async (id: string, input: Row) =>
      mapDevice(await request<Row>(`/api/v1/devices/${encodeURIComponent(id)}`, json('PATCH', input))),
    remove: (id: string) => request<{ success: boolean }>(`/api/v1/devices/${encodeURIComponent(id)}`, json('DELETE')),
  },
  /**
   * Switch ports. Two ways to fill a switch: type the ports in, or let the
   * switch answer over SNMP. The community string is sent per request and is
   * never stored, so it cannot leak from the browser's storage.
   */
  ports: {
    list: (deviceId: string) =>
      request<SwitchPort[]>(`/api/v1/devices/${encodeURIComponent(deviceId)}/ports`),
    create: (deviceId: string, input: Record<string, unknown>) =>
      request<SwitchPort>(`/api/v1/devices/${encodeURIComponent(deviceId)}/ports`, json('POST', input)),
    update: (deviceId: string, portId: string, input: Record<string, unknown>) =>
      request<SwitchPort>(
        `/api/v1/devices/${encodeURIComponent(deviceId)}/ports/${encodeURIComponent(portId)}`,
        json('PATCH', input),
      ),
    remove: (deviceId: string, portId: string) =>
      request<{ success: boolean }>(
        `/api/v1/devices/${encodeURIComponent(deviceId)}/ports/${encodeURIComponent(portId)}`,
        json('DELETE'),
      ),
    discover: (deviceId: string, community: string, port?: number) =>
      request<PortDiscovery>(
        `/api/v1/devices/${encodeURIComponent(deviceId)}/ports/discover`,
        json('POST', { community, ...(port ? { port } : {}) }),
      ),
  },
  monitoring: {
    dashboard: (after?: string) =>
      request<DashboardPayload>('/api/v1/monitoring/dashboard' + (after ? `?after=${encodeURIComponent(after)}` : '')),
    latest: () => request<LatestCheck[]>('/api/v1/monitoring/latest'),
    probeMetrics: () => request<ProbeMetrics>('/api/v1/monitoring/probe-metrics'),
    schedule: () => request<Schedule>('/api/v1/monitoring/schedule'),
    routerSchedule: () => request<Schedule>('/api/v1/monitoring/router-schedule'),
    updateSchedule: (enabled: boolean, intervalSeconds: number) =>
      request<Schedule>('/api/v1/monitoring/schedule', json('PUT', { enabled, intervalSeconds })),
    updateRouterSchedule: (enabled: boolean, intervalSeconds: number) =>
      request<Schedule>('/api/v1/monitoring/router-schedule', json('PUT', { enabled, intervalSeconds })),
    retention: () => request<{ days: number; allowedDays: number[] }>('/api/v1/monitoring/history-retention'),
    updateRetention: (days: number) =>
      request<{ days: number; allowedDays: number[] }>('/api/v1/monitoring/history-retention', json('PUT', { days })),
    history: (deviceId: string, days: number) =>
      request<HistorySample[]>(`/api/v1/monitoring/routers/${encodeURIComponent(deviceId)}/history?days=${days}`),
    check: (deviceIds: string[]) =>
      request<{ checked: number; results: { deviceId: string; result: string }[] }>(
        '/api/v1/monitoring/check',
        json('POST', { deviceIds }),
      ),
  },
  system: { status: () => request<SystemStatus>('/api/v1/system/status') },
  cameras: {
    sources: () => request<CameraSource[]>('/api/v1/cameras/sources'),
    probe: (deviceId: string) => request<CameraProbe>(`/api/v1/cameras/sources/${encodeURIComponent(deviceId)}/probe`),
    probeAll: () => request<CameraProbe[]>('/api/v1/cameras/probe', json('POST', {})),
    stored: (deviceId?: string) =>
      request<StoredCamera[]>(`/api/v1/cameras/stored${deviceId ? `?deviceId=${encodeURIComponent(deviceId)}` : ''}`),
    diagnose: (deviceId: string) =>
      request<CameraDiagnosis>(`/api/v1/cameras/sources/${encodeURIComponent(deviceId)}/diagnose`),
    testCredentials: (deviceId: string, username?: string, password?: string) =>
      request<CameraCredentialTest>(
        `/api/v1/cameras/sources/${encodeURIComponent(deviceId)}/test`,
        json('POST', { ...(username ? { username } : {}), ...(password !== undefined ? { password } : {}) }),
      ),
    saveCredentials: (deviceId: string, username: string, password: string) =>
      request<{ deviceId: string; hasCredentials: boolean }>(
        `/api/v1/cameras/sources/${encodeURIComponent(deviceId)}/credentials`,
        json('PUT', { username, password }),
      ),
    clearCredentials: (deviceId: string) =>
      request<{ deviceId: string; hasCredentials: boolean }>(
        `/api/v1/cameras/sources/${encodeURIComponent(deviceId)}/credentials`,
        json('DELETE'),
      ),
  },
  updates: {
    check: (channel: string) => request<UpdateCheck>(`/api/v1/updates/check?channel=${encodeURIComponent(channel)}`),
    status: () => request<UpdateStatus>('/api/v1/updates/status'),
    installed: () => request<InstalledRelease>('/api/v1/updates/installed'),
    download: (channel: string, forceFull = false) =>
      request<UpdateStatus>(
        `/api/v1/updates/download?channel=${encodeURIComponent(channel)}${forceFull ? '&full=1' : ''}`,
        json('POST'),
      ),
    cancel: () => request<UpdateStatus>('/api/v1/updates/cancel', json('POST')),
    /** Clear a finished-install notice so the page stops offering to reload. */
    acknowledge: () => request<UpdateStatus>('/api/v1/updates/acknowledge', json('POST')),
    install: () => request<UpdateStatus>('/api/v1/updates/install', json('POST')),
  },
  backups: {
    list: () => request<BackupList>('/api/v1/backups'),
    create: () => request<{ backup: BackupRecord }>('/api/v1/backups', json('POST', {})),
    downloadUrl: (id: string) => `/api/v1/backups/${encodeURIComponent(id)}/download`,
  },
};

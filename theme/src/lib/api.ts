/**
 * Backend access for the theme.
 *
 * The theme talks to the very same local service as the production UI, so the
 * live app can adopt it without touching a single endpoint. When the preview is
 * opened without a running backend the dashboard falls back to a deterministic
 * demo dataset that is clearly labelled in the UI — never silently presented as
 * real data.
 */

export interface LatestCheck {
  device_id: string;
  device_name: string;
  management_ip: string;
  branch_name: string;
  result: 'reachable' | 'unreachable' | 'error';
  latency_ms: number | null;
  checked_at: string;
  detail: string;
}

export interface ScheduleState {
  enabled: boolean;
  intervalSeconds: number;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastError: string;
  timeZone: string;
}

export interface ProbeMetrics {
  activeProbes: number;
  queuedProbes: number;
  maxConcurrentProbes: number;
  totalProbes: number;
  probeErrors: number;
  lastProbeDurationMs: number | null;
}

export interface DashboardPayload {
  serverTime: string;
  latest: LatestCheck[];
  schedules: { router: ScheduleState; nonRouter: ScheduleState };
  retentionDays: number;
  routerHistory: Record<string, { checked_at: string; latency_ms: number | null }[]>;
  probeMetrics: ProbeMetrics;
}

export type BranchRecord = {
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

export type DeviceRecord = {
  id: string;
  name: string;
  type: string;
  branch: string;
  ip: string;
  status: string;
};

export type LoadResult<T> = { data: T; live: boolean; error?: string; unauthorized?: boolean };

/**
 * True when the single-file preview was opened with file://. Such an origin
 * cannot call the local service (the API rejects cross-origin mutations and the
 * page has no origin at all), so the theme runs on the labelled demo dataset.
 */
export const isFilePreview =
  typeof window !== 'undefined' &&
  (window.location.protocol === 'file:' || Boolean((window as unknown as { __THEME_PREVIEW_FILE__?: boolean }).__THEME_PREVIEW_FILE__));

/** Raised when the local service answers 401; the caller shows the sign-in card. */
export class UnauthorizedError extends Error {
  constructor() {
    super('Sign-in required');
    this.name = 'UnauthorizedError';
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin', cache: 'no-store' });
  if (response.status === 401) throw new UnauthorizedError();
  if (!response.ok) throw new Error('HTTP ' + response.status);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const auth = {
  status: () => request<{ initialized: boolean }>('/api/v1/auth/bootstrap-status'),
  me: () => request<{ id: string; username: string }>('/api/v1/auth/me'),
  login: (username: string, password: string) => request<{ user: { id: string; username: string } }>('/api/v1/auth/login', post({ username, password })),
  logout: () => request<{ success: boolean }>('/api/v1/auth/logout', post({})),
};

const unauth = (error: unknown): LoadResult<never> | null =>
  error instanceof UnauthorizedError ? { data: undefined as never, live: false, unauthorized: true } : null;

export async function loadDashboard(): Promise<LoadResult<DashboardPayload>> {
  if (isFilePreview) {
    return { data: demoDashboard(), live: false, error: 'Single-file preview — demo data. Run the dev server against the local service for live values.' };
  }
  try {
    return { data: await request<DashboardPayload>('/api/v1/monitoring/dashboard'), live: true };
  } catch (error) {
    const blocked = unauth(error);
    if (blocked) return { ...blocked, data: demoDashboard() };
    return { data: demoDashboard(), live: false, error: 'Backend not reachable — showing demo data.' };
  }
}

/** The service exposes snake_case rows; the theme maps once, at the edge. */
type RawBranch = {
  id: string;
  name: string;
  warehouse_id?: string;
  manager_name?: string;
  manager_phone?: string;
  deputy_name?: string;
  deputy_phone?: string;
  link_1?: string;
  link_2?: string;
  link_3?: string;
  device_count?: number;
};

type RawDevice = {
  id: string;
  name?: string;
  device_type?: string;
  branch_name?: string;
  management_ip?: string;
  status?: string;
};

export async function loadBranches(): Promise<LoadResult<BranchRecord[]>> {
  if (isFilePreview) return { data: demoBranches(), live: false };
  try {
    const rows = await request<RawBranch[]>('/api/v1/branches');
    return {
      data: rows.map((row) => ({
        id: row.id,
        name: row.name,
        warehouseId: row.warehouse_id ?? '',
        manager: row.manager_name ?? '',
        managerPhone: row.manager_phone ?? '',
        deputy: row.deputy_name ?? '',
        deputyPhone: row.deputy_phone ?? '',
        links: [row.link_1 ?? '', row.link_2 ?? '', row.link_3 ?? ''],
        deviceCount: row.device_count ?? 0,
      })),
      live: true,
    };
  } catch (error) {
    const blocked = unauth(error);
    if (blocked) return { ...blocked, data: demoBranches() };
    return { data: demoBranches(), live: false };
  }
}

export async function loadDevices(): Promise<LoadResult<DeviceRecord[]>> {
  if (isFilePreview) return { data: demoDevices(), live: false };
  try {
    const rows = await request<RawDevice[]>('/api/v1/devices');
    return {
      data: rows.map((row) => ({
        id: row.id,
        name: row.name ?? '',
        type: row.device_type ?? '',
        branch: row.branch_name ?? '',
        ip: row.management_ip ?? '',
        status: row.status ?? 'unknown',
      })),
      live: true,
    };
  } catch (error) {
    const blocked = unauth(error);
    if (blocked) return { ...blocked, data: demoDevices() };
    return { data: demoDevices(), live: false };
  }
}

/* ---------------------------------------------------------------- demo data */

const BRANCH_NAMES = [
  'Tehran Central',
  'Karaj Warehouse',
  'Isfahan Depot',
  'Shiraz Retail',
  'Tabriz Hub',
  'Mashhad Store',
  'Ahvaz Logistics',
  'Qom Outlet',
  'Rasht Branch',
  'Yazd Facility',
];

function demoBranches(): BranchRecord[] {
  return BRANCH_NAMES.map((name, index) => ({
    id: 'demo-branch-' + (index + 1),
    name,
    warehouseId: 'WH-' + String(index + 1).padStart(3, '0'),
    manager: 'Demo manager ' + (index + 1),
    managerPhone: '0210000' + index,
    deputy: '',
    deputyPhone: '',
    links: ['', '', ''],
    deviceCount: 3,
  }));
}

function demoDevices(): DeviceRecord[] {
  return demoBranches().flatMap((branch, branchIndex) => [
    { id: 'demo-router-' + branchIndex, name: branch.name + ' router', type: 'router', branch: branch.name, ip: '10.0.' + branchIndex + '.1', status: 'online' },
    { id: 'demo-switch-' + branchIndex, name: branch.name + ' switch', type: 'switch', branch: branch.name, ip: '10.0.' + branchIndex + '.2', status: 'online' },
    { id: 'demo-pos-' + branchIndex, name: branch.name + ' POS', type: 'pos', branch: branch.name, ip: '10.0.' + branchIndex + '.20', status: 'online' },
  ]);
}

function demoDashboard(): DashboardPayload {
  const now = new Date();
  const iso = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();
  const latest: LatestCheck[] = demoDevices().map((device, index) => {
    const offline = index % 11 === 4;
    return {
      device_id: device.id,
      device_name: device.name,
      management_ip: device.ip,
      branch_name: device.branch,
      result: offline ? 'unreachable' : 'reachable',
      latency_ms: offline ? null : 3 + ((index * 7) % 45),
      checked_at: iso(2),
      detail: offline ? 'Request timed out' : 'Reply received',
    };
  });
  const routerHistory: DashboardPayload['routerHistory'] = {};
  demoDevices()
    .filter((device) => device.type === 'router')
    .forEach((device, branchIndex) => {
      routerHistory[device.id] = Array.from({ length: 24 }, (_, sample) => ({
        checked_at: iso((23 - sample) * 5),
        latency_ms: sample % 9 === 7 ? null : 4 + ((branchIndex * 3 + sample * 2) % 38),
      }));
    });
  const schedule: ScheduleState = {
    enabled: true,
    intervalSeconds: 30,
    nextRunAt: iso(-1),
    lastRunAt: iso(2),
    lastError: '',
    timeZone: 'UTC',
  };
  return {
    serverTime: now.toISOString(),
    latest,
    schedules: { router: { ...schedule, intervalSeconds: 15 }, nonRouter: schedule },
    retentionDays: 14,
    routerHistory,
    probeMetrics: {
      activeProbes: 0,
      queuedProbes: 0,
      maxConcurrentProbes: 8,
      totalProbes: 4820,
      probeErrors: 6,
      lastProbeDurationMs: 214,
    },
  };
}

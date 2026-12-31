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
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  if (init.body !== undefined && !isFormData && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  let response: Response;
  try {
    /*
     * `include`, not `same-origin`: the theme dev server (5273-5276) proxies `/api`
     * to the backend on another port, so the API origin differs from the page
     * origin in development and `same-origin` sent no cookie at all — every page
     * showed the sign-in card even with a valid session. In production the app is
     * served from the backend's own origin, where the two are identical and no
     * cookie is ever sent cross-site.
     */
    response = await fetch(path, { ...init, headers, credentials: 'include', cache: 'no-store' });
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

export type TopologyDevice = {
  id: string;
  parentDeviceId: string | null;
  deviceType: string;
  name: string;
  hostname: string;
  vendor: string;
  model: string;
  managementIp: string;
  macAddress: string;
  managementVlan: number | null;
  location: string;
  status: string;
  notes: string;
  updatedAt: string;
  monitorResult: string | null;
  latencyMs: number | null;
  lastCheckedAt: string | null;
  monitorDetail: string;
};

export type TopologyInterface = {
  deviceId: string;
  interfaceName: string;
  portIndex: number;
  description: string;
  adminStatus: string;
  operStatus: string;
  vlanId: number | null;
  speedMbps: number | null;
  duplex: string;
  switchportMode: string;
  nativeVlanId: number | null;
  allowedVlans: string;
  voiceVlanId: number | null;
  errDisabled: boolean;
  errDisabledReason: string;
  poeSupported: boolean;
  poeEnabled: boolean;
  poePowerMw: number | null;
  neighborName: string;
  neighborPort: string;
  neighborPlatform: string;
  neighborAddress: string;
  neighborProtocol: string;
  observationSource: string;
  updatedAt: string;
};

export type TopologyAddress = {
  deviceId: string;
  interfaceName: string;
  mac: string;
  ip: string;
  vlanId: number | null;
  method: string;
  source: string;
  label: string;
  lastSeenAt: string;
  capturedAt: string;
};

export type TopologyMacEntry = {
  deviceId: string;
  mac: string;
  vlanId: number | null;
  interfaceName: string;
  entryType: string;
  source: string;
  firstSeenAt: string;
  lastSeenAt: string;
  capturedAt: string;
};

export type TopologyVlan = {
  deviceId: string;
  vlanId: number;
  name: string;
  status: string;
  updatedAt: string;
};

export type TopologyCamera = {
  id: string;
  nvrDeviceId: string;
  channelId: string;
  name: string;
  ip: string;
  managementPort: string;
  state: 'online' | 'offline' | 'unknown' | string;
  detectResult: string;
  sourceInputPort: string;
  listedBy: string;
  firstSeenAt: string;
  lastCheckedAt: string | null;
};

export type TopologyManualLink = {
  id: string;
  branchId: string;
  sourceDeviceId: string;
  targetDeviceId: string;
  sourceInterface: string;
  targetInterface: string;
  linkKind: 'physical' | 'logical';
  medium: 'ethernet' | 'fiber' | 'wireless' | 'logical' | 'unknown';
  notes: string;
  createdAt: string;
  updatedAt: string;
};

export type TopologyBranch = {
  id: string;
  name: string;
  warehouseId: string;
  devices: TopologyDevice[];
  interfaces: TopologyInterface[];
  addresses: TopologyAddress[];
  macEntries: TopologyMacEntry[];
  vlans: TopologyVlan[];
  cameras: TopologyCamera[];
  manualLinks: TopologyManualLink[];
};

export type TopologyMap = {
  generatedAt: string;
  branches: TopologyBranch[];
};

export type CreateTopologyLinkInput = {
  sourceDeviceId: string;
  targetDeviceId: string;
  sourceInterface?: string;
  targetInterface?: string;
  linkKind?: 'physical' | 'logical';
  medium?: 'ethernet' | 'fiber' | 'wireless' | 'logical' | 'unknown';
  notes?: string;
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
  /** `manual` was typed in the console; `device` (or an older `snmp` row) came from the switch. */
  source: 'manual' | 'device' | 'snmp';
  updated_at: string;
};

/** One address observed on a port, with the method that observed it. */
/**
 * Who answered for an address.
 *
 * `method` says how the run looked; `source` says who actually replied, and the UI
 * needs the second one: an address the NVR reported for a camera must not be shown as
 * if the switch had learned it.
 *
 *   arp    - the switch's own ARP table, read over the console with the ports
 *   snmp   - a row written by an older version, when SNMP was still used
 *   sweep  - this machine pinged the subnet and read its own ARP cache
 *   camera - the camera/NVR inventory (the address is certain, the port is inferred)
 *   name   - matched to a port by the name on the patch panel
 */
export type IpAddressSource = 'arp' | 'snmp' | 'sweep' | 'camera' | 'name';

/** One step of a connection test, with the device's own words. */
export type ConnectionTest = {
  deviceId: string;
  protocol: string;
  host: string;
  port: number;
  ok: boolean;
  message: string;
  steps: { step: string; ok: boolean; detail: string; durationMs: number }[];
};

export type IpBinding = {
  mac: string;
  ipAddress: string;
  vlanId: number | null;
  interfaceName: string;
  method: 'arp' | 'snmp';
  source: IpAddressSource;
  /** The camera or NVR name, when the inventory supplied the address. */
  label: string;
  lastSeenAt: string;
};

/**
 * The stored address settings for a switch.
 *
 * `method` is always `arp` now: the console reads the switch's own ARP table, and the sweep is
 * the fallback for a switch that has none. A stored `snmp` is a leftover from a removed feature.
 */
export type IpBindingSettings = {
  deviceId: string;
  method: 'arp' | 'snmp';
  subnet: string;
  lastRunAt: string;
  lastMethod: string;
  lastMessage: string;
  /** Always false: SNMP was removed, so there is no community to report. */
  hasSnmpCommunity: boolean;
  localSubnets: string[];
};

export type IpResolution = {
  deviceId: string;
  method: 'arp' | 'snmp';
  subnets: string[];
  observed: number;
  matched: number;
  byInterface: Record<string, IpBinding[]>;
  byMac: Record<string, IpBinding>;
  message: string;
  checkedAt: string;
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
  updatedAt?: string;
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

/** A registered router with a read-only RouterOS API account, if one is stored. */
export type RouterSource = {
  deviceId: string;
  deviceName: string;
  branchName: string;
  host: string;
  port: number;
  secure: boolean;
  hasCredentials: boolean;
  lastCheckedAt: string | null;
};

export type RouterCredentialTest = {
  ok: boolean;
  error: string;
  errorKind: '' | 'auth' | 'network' | 'timeout' | 'protocol';
  latencyMs: number | null;
  identity: string | null;
  version: string | null;
};

/** Identity, resources and addresses as the router reported them, read-only. */
export type RouterInfo = {
  deviceId: string;
  host: string;
  identity: string;
  boardName: string;
  version: string;
  architecture: string;
  serialNumber: string;
  uptime: string;
  uptimeSeconds: number | null;
  cpuLoadPercent: number | null;
  freeMemoryBytes: number | null;
  totalMemoryBytes: number | null;
  addresses: { address: string; interface: string; network: string; disabled: boolean }[];
  readAt: string;
};

export type RouterInterfaceRow = {
  name: string;
  type: string;
  macAddress: string;
  mtu: string;
  status: 'up' | 'down' | 'unknown';
  comment: string;
};

/** An enrolled Windows endpoint agent, as the central application sees it. */
export type AgentRow = {
  id: string;
  hostname: string;
  agentVersion: string;
  osVersion: string;
  domain: string;
  environment: string;
  lastSeenAt: string | null;
  online: boolean;
  updateAvailable: boolean;
  createdAt: string;
  pendingRequests: number;
  lastResult: { kind: string; completedAt: string; result: unknown } | null;
};

export type AgentEnrollToken = {
  id: string;
  label: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  active: boolean;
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


/* ------------------------------------------------- switch manager & terminal */

export type SwitchPortCounts = { total: number; connected: number; disconnected: number; disabled: number; poe: number };

export type ManagedSwitch = {
  deviceId: string;
  branchId: string;
  branchName: string;
  name: string;
  vendor: string;
  vendorLabel: string;
  declaredVendor: string;
  model: string;
  ipAddress: string;
  status: string;
  protocol: string;
  sshPort: number;
  hasCredentials: boolean;
  /** Whether a privileged-mode ("enable") secret is stored. Never the secret itself. */
  hasEnableSecret: boolean;
  hostKeyPinned: boolean;
  adapter: string;
  capabilitiesAvailable: boolean;
  portSource: 'device' | 'manual' | 'none';
  portCounts: SwitchPortCounts;
  lastProbeAt: string;
};

export type SwitchCapabilities = {
  adapter: string;
  adapterLabel: string;
  detected: Record<string, boolean>;
  detectedAt: string;
  detectedVersion: string;
  /** False when the read worked but the banner matched no known adapter. */
  vendorDetected: boolean;
  /** The text detection ran on; empty when the vendor was chosen explicitly. */
  detectionBanner: string;
  supportedActions: string[];
};

export type ManagedInterface = {
  id: string;
  interfaceName: string;
  portIndex: number;
  description: string;
  interfaceType: string;
  adminStatus: 'up' | 'down' | 'unknown';
  operStatus: 'up' | 'down' | 'unknown';
  vlanId: number | null;
  speedMbps: number | null;
  duplex: string;
  poeSupported: boolean;
  poeEnabled: boolean;
  poePowerMw: number | null;
  lastStatusChange: string;
  switchportMode: 'access' | 'trunk' | 'dynamic' | 'routed' | 'unknown';
  nativeVlanId: number | null;
  allowedVlans: string;
  voiceVlanId: number | null;
  errDisabled: boolean;
  errDisabledReason: string;
  portChannel: string;
  stpState: string;
  portSecurityEnabled: boolean;
  portSecurityViolation: string;
  stpRole: string;
  poeDevice: string;
  poeClass: string;
  poeMaxPowerMw: number | null;
  neighborName: string;
  neighborPort: string;
  neighborPlatform: string;
  neighborAddress: string;
  neighborProtocol: string;
  observationSource: 'unknown' | 'cli' | 'snmp';
  updatedAt: string;
  manual: {
    port_number: number;
    name: string;
    status: 'unknown' | 'up' | 'down';
    vlan_id: number | null;
    ip_address: string;
    details: string;
  } | null;
  /**
   * Addresses the last read resolved for this port, newest first.
   *
   * A switch only reports `port -> MAC`; these come from the ARP sweep or the switch's
   * own ARP table, tied to the port through its MAC. Empty means nothing answered — it
   * does not mean the port is unused.
   */
  addresses?: {
    ip: string;
    mac: string;
    vlanId: number | null;
    method: 'arp' | 'snmp';
    source: IpAddressSource;
    /** The camera/NVR name, when the address came from the inventory. */
    label: string;
    lastSeenAt: string;
  }[];
};

export type PortComparisonItem = {
  portNumber: number;
  interfaceName: string;
  manual: { name: string; status: string; vlanId: number | null; ipAddress: string; details: string } | null;
  observed: { adminStatus: string; operStatus: string; vlanId: number | null; source: 'snmp'; updatedAt: string } | null;
  differences: ('status' | 'vlan' | 'missing-snmp' | 'missing-manual' | 'ambiguous')[];
};

export type PortComparison = {
  deviceId: string;
  ready: boolean;
  message: string;
  manualCount: number;
  observedCount: number;
  matchedCount: number;
  discrepancyCount: number;
  checkedAt: string;
  items: PortComparisonItem[];
};

export type ManagedVlan = {
  id: string;
  vlanId: number;
  name: string;
  status: 'active' | 'suspended' | 'unknown';
  updatedAt: string;
  interfaces: string[];
};

export type VlanChangeResult = {
  vlanId: number;
  kind: 'create' | 'rename' | 'delete';
  name: string;
  result: 'succeeded' | 'failed' | 'partial';
  message: string;
  commands: string[];
  output: string;
  vlans: ManagedVlan[];
};

export type SwitchSnapshot = {
  /** False when the session never reached privileged mode, so commands are refused. */
  privileged?: boolean;
  enableOutput?: string;
  id: string;
  interfaceName: string;
  capturedAt: string;
  rxBytes: number | null;
  txBytes: number | null;
  rxPackets: number | null;
  txPackets: number | null;
  rxErrors: number | null;
  txErrors: number | null;
  rxDiscards: number | null;
  txDiscards: number | null;
  operStatus: string;
};

export type SwitchServices = {
  snmp: {
    supported: true;
    configured: boolean;
    version: '3' | '2c';
    port: number;
    username: string;
    securityLevel: 'authPriv' | 'authNoPriv';
    authProtocol: 'sha';
    hasAuthPassword: boolean;
    privacyProtocol: 'aes';
    hasPrivacyPassword: boolean;
    hasCommunity: boolean;
    context: string;
    timeoutMs: number;
    pollEnabled: boolean;
    pollIntervalSeconds: number;
    lastPollAt: string;
    lastPollError: string;
  };
  updatedAt: string;
};

export type SwitchSnmpRead = {
  deviceId: string;
  deviceName: string;
  protocol: '3' | '2c';
  capturedAt: string;
  system: { description: string; objectId: string; uptime: string; name: string; location: string };
  interfaces: {
    ifIndex: number;
    interfaceName: string;
    description: string;
    vlanId: number | null;
    speedMbps: number | null;
    adminStatus: 'up' | 'down' | 'unknown';
    operStatus: string;
    rxBytes: number | string | null;
    txBytes: number | string | null;
    rxPackets: number | null;
    txPackets: number | null;
    rxErrors: number | null;
    txErrors: number | null;
    rxDiscards: number | null;
    txDiscards: number | null;
  }[];
};

export type SwitchConnection = {
  protocol: string;
  sshPort: number;
  username: string;
  hasPassword: boolean;
  /** Whether a privileged-mode ("enable") secret is stored. Never the secret itself. */
  hasEnableSecret: boolean;
  /** auto = try exec then fall back to an interactive shell; exec / shell force one. */
  execMode: string;
  vendorChoice: string;
  hostKeyPinned: boolean;
  hostKeyAlgorithm: string;
  hostKeyFingerprint: string;
  credentialsUpdatedAt: string;
};

export type SwitchDetail = {
  device: {
    id: string;
    name: string;
    hostname: string;
    vendor: string;
    model: string;
    ipAddress: string;
    location: string;
    status: string;
    branchId: string;
    branchName: string;
  };
  connection: SwitchConnection;
  capabilities: SwitchCapabilities;
  portCounts: SwitchPortCounts;
  portSource: 'device' | 'manual';
  /**
   * How the last read of this switch went, kept with the device. An empty result
   * means it has never been read; 'incomplete' means it answered but the ports
   * could not be collected, and `message` says why.
   */
  lastRead: {
    result: '' | 'ok' | 'incomplete' | 'failed';
    message: string;
    detail: string;
    output: string;
    at: string;
  };
};

/** One row of the switch's forwarding table. */
export type MacEntry = {
  id: string;
  /** Lowercase, colon-separated. */
  mac: string;
  vlanId: number | null;
  /** The interface the address is learned on, as the device prints it. */
  interfaceName: string;
  entryType: 'static' | 'dynamic' | 'secure' | 'self' | 'other';
  source: 'device' | 'manual';
  capturedAt: string;
};

export type MacSummary = {
  total: number;
  /** When the table was read; empty when it never has been. */
  capturedAt: string;
  /** Addresses learned per interface name. */
  byInterface: Record<string, number>;
  /**
   * The addresses themselves, per interface name.
   *
   * Reported requirement: the port map needs a MAC column, and a port with more than one address
   * has to show the others on hover — which the count alone cannot do. `byInterface` stays, so a
   * caller that only needs "how many" does not have to count an array, and this list is the same
   * rows the MAC table tab shows (newest first, capped per port).
   */
  macsByInterface?: Record<string, { mac: string; vlanId: number | null; entryType: string }[]>;
};

export type SwitchProbeResult = {
  deviceId: string;
  /** False when the switch refused privileged mode, so commands were not read. */
  privileged?: boolean;
  /** What the switch printed while trying to enter privileged mode. Never includes the secret. */
  enableOutput?: string;
  /** The transport this read actually used, as measured on the device. */
  mode?: 'exec' | 'shell';
  /** The one sentence that says what went wrong; empty when the read worked. */
  problem?: string;
  adapter: string;
  adapterLabel: string;
  model: string;
  version: string;
  capabilities: Record<string, boolean>;
  interfaces: number | null;
  vlans: number | null;
  /** Rows in the forwarding table; null when the vendor offers none. */
  macEntries?: number | null;
  /** The command that produced the forwarding table, e.g. `show mac-address-table`. */
  macSourceCommand?: string;
  /** Why the forwarding table is empty, when every command name was refused. */
  macNote?: string;
  /** Which command produced the port list, and what the other one said. */
  portSourceCommand?: string;
  portNote?: string;
  statisticsCollected: number;
  durationMs: number;
  /**
   * What the address pass of the read found.
   *
   * Collected with the read itself: a switch only reports `port -> MAC`, so the
   * address is resolved from the second source the operator chose. `method` is empty
   * when the pass could not run, and `message` says why in that case.
   */
  addresses?: {
    method: 'arp' | 'snmp' | '';
    observed: number;
    matched: number;
    message: string;
  };
  previouslyDetected: boolean;
  hostKey: { pinned: boolean; fingerprint: string };
};

export type OperationPreview = {
  previewId: string;
  operationId: string;
  deviceId: string;
  action: string;
  adapter: string;
  interfaces: string[];
  commands: string[];
  previous: Record<string, string>;
  warnings: string[];
  blocked: string[];
  expiresAt: string;
};

export type OperationDetail = {
  interfaceName: string;
  status: 'succeeded' | 'failed' | 'skipped';
  message: string;
  output: string;
  verified: string;
};

export type OperationResult = {
  operationId: string;
  deviceId: string;
  action: string;
  result: 'succeeded' | 'failed' | 'partial';
  details: OperationDetail[];
  configBackupId: string;
  finishedAt: string;
};

export type ActivityEntry = {
  id: string;
  deviceId: string;
  deviceName: string;
  action: string;
  interfaces: string[];
  previousValue: string;
  newValue: string;
  commands: string[];
  result: string;
  message: string;
  details: OperationDetail[];
  createdAt: string;
  finishedAt: string;
};

export type CommandLibraryGroup = {
  category: string;
  commands: { id: string; title: string; command: string; description: string; mutating: boolean; vendor: string; source: string }[];
};

export type CommandSnippet = {
  id: string;
  name: string;
  vendor: string;
  commands: string;
  description: string;
  createdAt: string;
  applyToAll: boolean;
  deviceIds: string[];
};

export type IloRecord = {
  branch_id:string; branch_name:string; name:string; management_ip:string; port:number; secure:number|boolean;
  esxi_version:string; server_model:string; override_credential_id:string|null; credential_id:string|null; credential_name:string|null;
};
export type DeviceAccessRecord = {
  id:string; target_id:string; assignment_type:'device'|'ilo'; branch_id:string; branch_name:string;
  name:string; device_type:string; management_ip:string; port:number; secure:number|boolean;
  override_credential_id:string|null; credential_id:string|null; default_credential_id:string|null; credential_name:string|null;
};
export type CredentialTypeAssignment = {device_type:string;credential_id:string;credential_name:string|null};
export type RemoteSession = {url:string;deviceName:string;expiresAt:string;diagnosticId:string};
export type RemoteDiagnosticEventInput = {
  source?: 'browser'|'ui'; event: string; severity?: 'info'|'warning'|'error';
  method?: string; url?: string; targetUrl?: string; statusCode?: number;
  code?: string; message?: string; details?: Record<string,string|number|boolean|null>;
};
export type RemoteDiagnosticReport = {
  reportVersion:number; generatedAt:string; diagnosticId:string;
  target:{type:string;id:string;ip:string;configuredPort:number;preferredProtocol:string};
  sessionCreatedAt:string;
  events:Array<{
    timestamp:string;source:string;event:string;severity:string;method:string|null;
    requestedUrl:string|null;targetUrl:string|null;protocol:string|null;hostname:string|null;
    port:number|null;statusCode:number|null;errorCode:string|null;errorMessage:string|null;
    details:Record<string,string|number|boolean|null>;
  }>;
};
export type RdpConnectionSession = {deviceName:string;host:string;port:number;username:string;domain:string;password:string;authToken:string;proxyPath:string;expiresAt:string};

/** What a read taken from an open terminal session collected. */
export type TerminalRead = {
  deviceId: string;
  deviceName: string;
  adapter: string;
  adapterLabel: string;
  model: string;
  version: string;
  interfaces: number | null;
  vlans: number | null;
  macEntries: number | null;
  macSourceCommand: string;
  macNote: string;
  portSourceCommand: string;
  portNote: string;
  problem: string;
  privileged: boolean;
  durationMs: number;
  addresses: { method: string; observed: number; matched: number; message: string };
};

export type TerminalSession = {
  id: string;
  kind: 'local' | 'ssh';
  title: string;
  protocol: string;
  host: string;
  port: number | null;
  shell: string;
  status: 'starting' | 'open' | 'closed' | 'failed';
  closeReason: string;
  deviceId: string | null;
  deviceName: string;
  branchName: string;
  ipAddress: string;
  openedAt: string;
  attached: boolean;
  createdAtMs: number;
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
/** Readable label for a stored type key: 'switch' -> 'Switch', unknown keys pass through. */
export const deviceTypeLabel = (type: string): string => DEVICE_TYPES[type] ?? type;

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

export type CalendarEvent = {
  id: string;
  title: string;
  description: string;
  jalaliDate: string;
  startsAtUtc: string;
  isAllDay: number | boolean;
  reminderMinutes: number;
  notificationSentAt: string | null;
  createdAt: string;
};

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
  deviceAccess: {
    settings: () => request<{launcherReady:boolean;winboxPath:string;configured:boolean;teamviewerPath:string;teamviewerConfigured:boolean}>('/api/v1/device-access/settings'),
    configure: (app:'winbox'|'teamviewer'|'teamviewer-password') => request<{uri:string}>('/api/v1/device-access/configure/'+app),
    devices: () => request<DeviceAccessRecord[]>('/api/v1/device-access/devices'),
    saveDevice: (id:string,input:{port:number;credentialId:string|null;secure?:boolean}) => request('/api/v1/device-access/devices/'+encodeURIComponent(id),json('PUT',input)),
    credentialTypes: () => request<CredentialTypeAssignment[]>('/api/v1/device-access/credential-types'),
    saveCredentialType: (type:string,credentialId:string|null) => request<CredentialTypeAssignment[]>('/api/v1/device-access/credential-types/'+encodeURIComponent(type),json('PUT',{credentialId})),
    startRemoteSession: (targetType:'ilo'|'device',targetId:string) => request<RemoteSession>('/api/v1/device-access/remote/session',json('POST',{targetType,targetId})),
    recordRemoteDiagnostic: (id:string,event:RemoteDiagnosticEventInput) => request<{recorded:boolean;rateLimited?:boolean}>('/api/v1/device-access/remote/diagnostics/'+encodeURIComponent(id),json('POST',event)),
    remoteDiagnosticReport: (id:string) => request<RemoteDiagnosticReport>('/api/v1/device-access/remote/diagnostics/'+encodeURIComponent(id)),
    startRdpSession: (deviceId:string) => request<RdpConnectionSession>('/api/v1/device-access/rdp/session',json('POST',{deviceId})),

    launch: (id:string) => request<{uri:string;deviceName:string;ip:string;port:number}>('/api/v1/device-access/devices/'+encodeURIComponent(id)+'/launch'),
    launchTeamViewer: (id:string) => request<{uri:string;deviceName:string;teamviewerIp:string}>('/api/v1/device-access/devices/'+encodeURIComponent(id)+'/teamviewer/launch'),
    launchRemoteDesktop: (id:string) => request<{uri:string;deviceName:string;ip:string;port:number}>('/api/v1/device-access/devices/'+encodeURIComponent(id)+'/remote/launch'),
    ilos: () => request<IloRecord[]>('/api/v1/device-access/ilos'),
    saveIlo: (branchId:string,input:{name:string;managementIp:string;esxiVersion:string;serverModel:string;credentialId:string|null}) =>
      request<IloRecord>('/api/v1/device-access/branches/'+encodeURIComponent(branchId)+'/ilo',json('PUT',input)),
    iloCredentials: (branchId:string) => request<{username:string;domain:string;password:string}>('/api/v1/device-access/branches/'+encodeURIComponent(branchId)+'/ilo/credentials'),
    credentials: () => request<{id:string;name:string;username:string;domain:string;assigned_count:number}[]>('/api/v1/device-access/credentials'),
    createCredential: (input:{name:string;username:string;password:string;domain:string}) => request('/api/v1/device-access/credentials',json('POST',input)),
    updateCredential: (id:string,input:Record<string,string>) => request('/api/v1/device-access/credentials/'+encodeURIComponent(id),json('PUT',input)),
    deleteCredential: (id:string) => request('/api/v1/device-access/credentials/'+encodeURIComponent(id),json('DELETE')),
  },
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
    /**
     * Removed with SNMP.
     *
     * The port table is read from the switch's own CLI by a read, so this route only answers
     * with where the ports come from now; it is kept typed so nothing else breaks on it.
     */
    discover: (deviceId: string) =>
      request<PortDiscovery>(
        `/api/v1/devices/${encodeURIComponent(deviceId)}/ports/discover`,
        json('POST', {}),
      ),
  },
  /**
   * IP per port. A switch only knows `port -> MAC`, so the address has to come from
   * somewhere else: sweeping the subnet (arp) or the switch's own ARP table (snmp).
   * The operator picks, and the choice is stored per switch.
   */
  ipBindings: {
    list: (deviceId: string) =>
      request<{ byInterface: Record<string, IpBinding[]>; byMac: Record<string, IpBinding>; lastRunAt: string }>(
        `/api/v1/devices/${encodeURIComponent(deviceId)}/ip-bindings`,
      ),
    settings: (deviceId: string) =>
      request<IpBindingSettings>(`/api/v1/devices/${encodeURIComponent(deviceId)}/ip-bindings/settings`),
    saveSettings: (deviceId: string, input: { method?: 'arp' | 'snmp'; subnet?: string }) =>
      request<IpBindingSettings>(
        `/api/v1/devices/${encodeURIComponent(deviceId)}/ip-bindings/settings`,
        json('PUT', input),
      ),
    resolve: (deviceId: string, input: { method?: 'arp' | 'snmp'; subnet?: string } = {}) =>
      request<IpResolution>(
        `/api/v1/devices/${encodeURIComponent(deviceId)}/ip-bindings/resolve`,
        json('POST', input),
      ),
  },
  calendar: {
    events: () => request<CalendarEvent[]>('/api/v1/calendar/events'),
    createEvent: (input: { title: string; description: string; jalaliDate: string; startsAtUtc: string; isAllDay: boolean; reminderMinutes: number }) => request<CalendarEvent>('/api/v1/calendar/events', json('POST', input)),
    deleteEvent: (id: string) => request<{ success: boolean }>('/api/v1/calendar/events/' + encodeURIComponent(id), json('DELETE')),
    acknowledge: (id: string) => request<{ acknowledged: boolean }>('/api/v1/calendar/events/' + encodeURIComponent(id) + '/acknowledge', json('POST', {})),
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
  topology: {
    /** Read the latest persisted topology observations; no network discovery is started. */
    get: () => request<TopologyMap>('/api/v1/topology'),
    /** Record an operator-confirmed connection in inventory metadata only. */
    createLink: (input: CreateTopologyLinkInput) =>
      request<TopologyManualLink>('/api/v1/topology/links', json('POST', input)),
    deleteLink: (id: string) =>
      request<{ success: boolean }>(`/api/v1/topology/links/${encodeURIComponent(id)}`, json('DELETE')),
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
  /**
   * MikroTik RouterOS, read-only: identity, resources, addresses and
   * interfaces. The only mutations here touch the central credential store;
   * nothing in this namespace can change router configuration.
   */
  routers: {
    sources: () => request<RouterSource[]>('/api/v1/routers/sources'),
    info: (deviceId: string) => request<RouterInfo>(`/api/v1/routers/${encodeURIComponent(deviceId)}/info`),
    interfaces: (deviceId: string) =>
      request<{ deviceId: string; interfaces: RouterInterfaceRow[]; readAt: string }>(
        `/api/v1/routers/${encodeURIComponent(deviceId)}/interfaces`,
      ),
    testCredentials: (deviceId: string, username?: string, password?: string) =>
      request<RouterCredentialTest>(
        `/api/v1/routers/${encodeURIComponent(deviceId)}/test`,
        json('POST', { ...(username ? { username } : {}), ...(password !== undefined ? { password } : {}) }),
      ),
    saveCredentials: (deviceId: string, username: string, password: string, port: number, secure: boolean) =>
      request<{ deviceId: string; hasCredentials: boolean; port: number; secure: boolean }>(`/api/v1/routers/${encodeURIComponent(deviceId)}/credentials`, json('PUT', { username, password, port, secure })),
    updateConnection: (deviceId: string, port: number, secure: boolean) =>
      request<{ deviceId: string; port: number; secure: boolean }>(`/api/v1/routers/${encodeURIComponent(deviceId)}/connection`, json('PUT', { port, secure })),
    clearCredentials: (deviceId: string) =>
      request<{ deviceId: string; hasCredentials: boolean }>(
        `/api/v1/routers/${encodeURIComponent(deviceId)}/credentials`,
        json('DELETE'),
      ),
  },
  /**
   * Windows endpoint agents: enrollment tokens, the enrolled fleet and
   * centrally requested work. The agent talks to the same routes with its own
   * bearer token; these calls are the operator side, session-authenticated.
   */
  agents: {
    createToken: (label: string) =>
      request<{ token: string; expiresAt: string; label: string }>('/api/v1/agents/tokens', json('POST', { label })),
    tokens: () => request<AgentEnrollToken[]>('/api/v1/agents/tokens'),
    revokeToken: (id: string) => request<{ success: boolean }>(`/api/v1/agents/tokens/${encodeURIComponent(id)}`, json('DELETE')),
    list: () => request<AgentRow[]>('/api/v1/agents/list'),
    request: (agentId: string, kind: 'collect-diagnostics' | 'check-update') =>
      request<{ id: string; kind: string; requestedAt: string }>(
        `/api/v1/agents/${encodeURIComponent(agentId)}/requests`,
        json('POST', { kind }),
      ),
    revoke: (agentId: string) => request<{ success: boolean }>(`/api/v1/agents/${encodeURIComponent(agentId)}`, json('DELETE')),
  },
  /**
   * Switch Manager. Every mutating call is a two-step flow on purpose: the preview
   * is what an operator approves, and only the previewed command list can run.
   */
  switchManager: {
    /**
     * The vendor this product speaks.
     *
     * There is exactly one — Cisco IOS-XE — and it is reported here rather than written into the
     * theme, so the label on a chip, the value a form saves and what the backend accepts cannot
     * drift apart.
     */
    vendor: () => request<{ id: string; label: string }>('/api/v1/switch-manager/vendor'),
    list: () =>
      request<{ branches: { branchId: string; branchName: string; switches: ManagedSwitch[] }[]; total: number }>(
        '/api/v1/switch-manager/switches',
      ),
    detail: (deviceId: string) =>
      request<SwitchDetail>(`/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}`),
    /**
     * Test the connection step by step: log in, privileged mode, one command, the port
     * table. Read-only; nothing is written to the device and nothing needs SNMP.
     */
    testConnection: (deviceId: string) =>
      request<ConnectionTest>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/test`,
        json('POST', {}),
      ),
    interfaces: (deviceId: string) =>
      request<ManagedInterface[]>(`/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/interfaces`),
    portComparison: (deviceId: string) =>
      request<PortComparison>(`/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/port-comparison`),
    vlans: (deviceId: string) =>
      request<ManagedVlan[]>(`/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/vlans`),
    /**
     * Create, rename or delete a VLAN on the device.
     *
     * The answer is the device's own report after the commands were sent, not an
     * acknowledgement: a VLAN the switch ignored comes back as a failure.
     */
    createVlan: (deviceId: string, input: { vlanId: number; name: string }) =>
      request<VlanChangeResult>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/vlans`,
        json('POST', { ...input, kind: 'create' }),
      ),
    renameVlan: (deviceId: string, vlanId: number, name: string) =>
      request<VlanChangeResult>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/vlans/${vlanId}`,
        json('PATCH', { name }),
      ),
    deleteVlan: (deviceId: string, vlanId: number) =>
      request<VlanChangeResult>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/vlans/${vlanId}`,
        { method: 'DELETE' },
      ),
    statistics: (deviceId: string, interfaceName?: string, limit?: number) => {
      const query = new URLSearchParams();
      if (interfaceName) query.set('interfaceName', interfaceName);
      if (limit) query.set('limit', String(limit));
      const suffix = query.toString();
      return request<SwitchSnapshot[]>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/statistics${suffix ? `?${suffix}` : ''}`,
      );
    },
    liveStatistics: (deviceId: string, interfaceName: string) =>
      request<{ interfaceName: string; capturedAt: string; counters: Record<string, number | null> | null; raw: string }>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/interfaces/${encodeURIComponent(interfaceName)}/statistics`,
      ),
    credentials: (deviceId: string) =>
      request<SwitchConnection | null>(`/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/credentials`),
    saveCredentials: (deviceId: string, input: Record<string, unknown>) =>
      request<SwitchConnection | null>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/credentials`,
        json('PATCH', input),
      ),
    services: (deviceId: string) =>
      request<SwitchServices>(`/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/services`),
    saveServices: (deviceId: string, input: Record<string, unknown>) =>
      request<SwitchServices>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/services`,
        json('PATCH', input),
      ),
    snmpRead: (deviceId: string) =>
      request<SwitchSnmpRead>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/snmp/read`,
        json('POST', {}),
      ),
    /**
     * `terminalSessionId` runs the read over that terminal instead of a new connection.
     *
     * The switch page opens one session for the switch — a right-hand terminal sidebar — and every
     * command sent to the switch goes through it, counters collection included. Over a session the
     * commands are announced onto its screen first, so the sidebar shows the read as it happens.
     */
    probe: (deviceId: string, refreshStats = false, terminalSessionId?: string) =>
      request<SwitchProbeResult | TerminalRead>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/probe`,
        json('POST', { refreshStats, ...(terminalSessionId ? { terminalSessionId } : {}) }),
      ),
    /**
     * `terminalSessionId` runs the change over that terminal instead of a new connection.
     *
     * Reported requirement: a change on a port happens in the mini terminal, after the login, `en`
     * and the enable password — so the preview names the session that is already on screen.
     */
    preview: (deviceId: string, input: { action: string; interfaces: string[]; value?: string | number; terminalSessionId?: string }) =>
      request<OperationPreview>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/operations/preview`,
        json('POST', input),
      ),
    execute: (previewId: string) =>
      request<OperationResult>(
        `/api/v1/switch-manager/operations/${encodeURIComponent(previewId)}/execute`,
        json('POST', {}),
      ),
    runCommand: (deviceId: string, command: string, confirmed = false) =>
      request<{ output: string; rejected: boolean; mutating: boolean; adapter: string }>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/commands`,
        json('POST', { command, confirmed }),
      ),
    activity: (deviceId?: string, limit?: number) => {
      const query = new URLSearchParams();
      if (deviceId) query.set('deviceId', deviceId);
      if (limit) query.set('limit', String(limit));
      const suffix = query.toString();
      return request<ActivityEntry[]>(`/api/v1/switch-manager/activity${suffix ? `?${suffix}` : ''}`);
    },
    macTable: (deviceId: string, filter: { interfaceName?: string; mac?: string; vlanId?: number; limit?: number } = {}) => {
      const query = new URLSearchParams();
      if (filter.interfaceName) query.set('interface', filter.interfaceName);
      if (filter.mac) query.set('mac', filter.mac);
      if (filter.vlanId !== undefined) query.set('vlan', String(filter.vlanId));
      if (filter.limit) query.set('limit', String(filter.limit));
      const suffix = query.toString();
      return request<MacEntry[]>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/mac-table${suffix ? `?${suffix}` : ''}`,
      );
    },
    macSummary: (deviceId: string) =>
      request<MacSummary>(`/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/mac-summary`),
    library: (vendor?: string) =>
      request<CommandLibraryGroup[]>(
        `/api/v1/switch-manager/command-library${vendor ? `?vendor=${encodeURIComponent(vendor)}` : ''}`,
      ),
    complete: (vendor: string, prefix: string) =>
      request<{ command: string; title: string }[]>(
        `/api/v1/switch-manager/command-library/complete?vendor=${encodeURIComponent(vendor)}&prefix=${encodeURIComponent(prefix)}`,
      ),
    snippets: () => request<CommandSnippet[]>('/api/v1/switch-manager/snippets'),
    createSnippet: (input: { name: string; vendor?: string; commands: string; description?: string; applyToAll?:boolean; deviceIds?:string[] }) =>
      request<CommandSnippet>('/api/v1/switch-manager/snippets', json('POST', input)),
    /** Change a saved snippet; the list offers edit as well as delete. */
    updateSnippet: (id: string, input: { name: string; commands: string; description?: string; vendor?: string; applyToAll?:boolean; deviceIds?:string[] }) =>
      request<CommandSnippet>(`/api/v1/switch-manager/snippets/${encodeURIComponent(id)}`, json('PATCH', input)),
    deleteSnippet: (id: string) =>
      request<{ success: boolean }>(`/api/v1/switch-manager/snippets/${encodeURIComponent(id)}`, json('DELETE')),
    backups: (deviceId: string) =>
      request<{ id: string; trigger: string; bytes: number; createdAt: string }[]>(
        `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/backups`,
      ),
    backupUrl: (deviceId: string, backupId: string) =>
      `/api/v1/switch-manager/switches/${encodeURIComponent(deviceId)}/backups/${encodeURIComponent(backupId)}`,
  },
  terminal: {
    sessions: () => request<TerminalSession[]>('/api/v1/terminal/sessions'),
    /**
     * `manual` opens a telnet switch without the console logging in: the operator types the
     * username, the password and `enable` on the screen, and every keystroke goes to the device.
     */
    /**
     * `credentials` is a login typed in the switch's settings pop-up, used for this session only;
     * `closeAfterRead` closes the session once a read over it reports no problem.
     */
    create: (input: {
      kind: 'local' | 'ssh';
      deviceId?: string;
      shell?: string;
      columns?: number;
      rows?: number;
      manual?: boolean;
      closeAfterRead?: boolean;
      /**
       * The console drives, the screen watches.
       *
       * The login and `enable` are done by the console and printed into the transcript before the
       * screen attaches, so the mini terminal shows every line that was sent — and keystrokes from
       * the screen are refused rather than typed into a command the read is waiting on.
       */
      watch?: boolean;
      protocol?: 'ssh' | 'telnet';
      username?: string;
      password?: string;
      enableSecret?: string;
    }) => request<TerminalSession>('/api/v1/terminal/sessions', json('POST', input)),
    close: (id: string) => request<{ success: boolean }>(`/api/v1/terminal/sessions/${encodeURIComponent(id)}`, json('DELETE')),
    /** The websocket URL for a session; the session cookie travels with it. */
    /**
     * Read the switch over this terminal session.
     *
     * The session is the operator's own — already logged in, already in `enable` — so this is
     * the path that works when the console cannot log in by itself. The commands and the
     * storage are identical to a normal read.
     */
    readSession: (id: string) =>
      request<TerminalRead>(`/api/v1/terminal/sessions/${encodeURIComponent(id)}/read`, json('POST', {})),
    /**
     * Save the account this terminal logged in with.
     *
     * A telnet vty may ask for an account the switch was never configured with; the operator
     * types it in the terminal, and this stores it so the ordinary read works from then on.
     */
    saveLoginAccount: (id: string) =>
      request<{ username: string; protocol: string }>(
        `/api/v1/terminal/sessions/${encodeURIComponent(id)}/login-account`,
        json('POST', {}),
      ),
    /**
     * Send one line to the device on the operator's behalf.
     *
     * The mini terminal is a watching screen: ordinary keystrokes are refused because the console
     * may be mid-read. A deliberate button — `en` above a port change, then **Send** — goes through
     * here instead, one whole line at a time, and the line is echoed onto the transcript.
     */
    typeLine: (id: string, line: string) =>
      request<{ sent: string }>(`/api/v1/terminal/sessions/${encodeURIComponent(id)}/type`, json('POST', { line })),
    socketUrl: (id: string) => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${protocol}//${window.location.host}/api/v1/terminal/socket?sessionId=${encodeURIComponent(id)}`;
    },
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

/** Obtain an authenticated launch ticket and dispatch the custom protocol directly. */
async function dispatchNativeRequest(
  request: Promise<{uri:string}>,
  failureTitle: string
) {
  try {
    const result = await request;
    window.location.assign(result.uri);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The native application request failed.';
    window.alert(failureTitle + '\n\n' + message);
    return null;
  }
}

export function launchWinboxDevice(deviceId: string) {
  return dispatchNativeRequest(api.deviceAccess.launch(deviceId), 'Could not open Winbox');
}

export function launchTeamViewerDevice(deviceId: string) {
  return dispatchNativeRequest(api.deviceAccess.launchTeamViewer(deviceId), 'Could not open TeamViewer');
}

export function launchRemoteDesktopDevice(deviceId: string) {
  return dispatchNativeRequest(api.deviceAccess.launchRemoteDesktop(deviceId), 'Could not open Windows Remote Desktop');
}

export function configureNativeApplication(app: 'winbox' | 'teamviewer' | 'teamviewer-password') {
  return dispatchNativeRequest(api.deviceAccess.configure(app), 'Could not configure the application');
}

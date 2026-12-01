/**
 * Shared types for the browser workspace. Kept in a UI-free module so page
 * components, drag-and-drop helpers and tests can all share one definition.
 */
export type Status = 'Online' | 'Warning' | 'Offline' | 'Maintenance';

export type Device = {
  id: string;
  name: string;
  type: string;
  branch: string;
  ip: string;
  status: Status;
  updated: string;
};

export type SwitchPort = {
  id: string;
  deviceId: string;
  deviceName: string;
  branch: string;
  portNumber: number;
  name: string;
  status: 'Up' | 'Down' | 'Unknown';
  vlanId: number | null;
  ipAddress: string;
  details: string;
  source: 'manual' | 'snmp';
  updated: string;
};

export type BranchRecord = {
  id: string;
  name: string;
  warehouseId: string;
  manager: string;
  managerPhone: string;
  deputy: string;
  deputyPhone: string;
  links: [string, string, string];
};

export type DemoJob = {
  id: string;
  name: string;
  target: string;
  status: 'Completed' | 'Running' | 'Queued';
  created: string;
};

export type BackupItem = {
  id: string;
  createdAt: string;
  sizeBytes: number;
  sha256: string;
  schemaVersion: string;
  trigger: 'automatic' | 'manual';
  recordCounts: { branches: number; devices: number; switchPorts: number };
};

export type ProbeResult = 'reachable' | 'unreachable' | 'error';

/** One stored ICMP sample for a router (from monitoring_router_history). */
export type RouterSample = {
  id: number;
  device_id: string;
  result: ProbeResult;
  latency_ms: number | null;
  checked_at: string;
  detail: string;
};

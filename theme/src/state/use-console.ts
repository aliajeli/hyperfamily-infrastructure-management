import { createContext, useContext } from 'react';
import { api, type Branch, type Device, type Schedule } from '@/lib/api';

export type Route =
  | { page: 'Dashboard' }
  | { page: 'Branches' }
  | { page: 'Branch'; branchId: string; tab?: string; from?: 'Branches' | 'Monitoring' | 'Dashboard' }
  | { page: 'BranchEditor'; branchId?: string }
  | { page: 'Devices' }
  | { page: 'DeviceEditor'; deviceId?: string }
  | { page: 'SwitchManager' }
  | { page: 'SwitchDetails'; deviceId: string; tab?: string }
  | { page: 'Monitoring' }
  | { page: 'Cameras' }
  | { page: 'Topology' }
  | { page: 'Diagnostics' }
  | { page: 'Reports' }
  | { page: 'Notifications' }
  | { page: 'Settings'; tab?: string }
  | { page: 'Terminal' }
  | { page: 'RemoteDesktop'; targetType?: 'ilo' | 'device'; targetId?: string }
  | { page: 'Credentials' }
  | { page: 'HelpCenter' };

export type ConsoleState = {
  route: Route;
  navigate: (route: Route) => void;
  branches: Branch[];
  devices: Device[];
  loading: boolean;
  error: string;
  notice: string;
  notify: (message: string) => void;
  reload: () => Promise<void>;
  schedule: Schedule | null;
  routerSchedule: Schedule | null;
  retentionDays: number;
  saveBranch: (draft: { id?: string; values: Omit<Branch, 'id' | 'deviceCount'> }) => Promise<boolean>;
  deleteBranch: (branch: Branch) => Promise<boolean>;
  saveDevice: (draft: { id?: string; name: string; type: string; ip: string; branchId: string }) => Promise<boolean>;
  deleteDevice: (device: Device) => Promise<boolean>;
  runCheck: (deviceIds?: string[]) => Promise<number>;
  user: string;
  signOut: () => void;
};

export const ConsoleContext = createContext<ConsoleState | null>(null);

export function useConsole(): ConsoleState {
  const value = useContext(ConsoleContext);
  if (!value) throw new Error('useConsole must be used inside the console provider');
  return value;
}

/** Shared validation rules used by the branch and device editors. */
export function validateBranch(
  values: Pick<Branch, 'name' | 'warehouseId' | 'manager' | 'managerPhone'>,
  branches: Branch[],
  currentId?: string,
): string | null {
  if (!values.name.trim()) return 'Branch name is required.';
  if (branches.some((branch) => branch.name.trim().toLowerCase() === values.name.trim().toLowerCase() && branch.id !== currentId)) {
    return 'Another branch already uses this name.';
  }
  if (!values.warehouseId.trim()) return 'Warehouse identifier is required.';
  if (!values.manager.trim()) return 'Manager name is required.';
  if (!values.managerPhone.trim()) return 'Manager phone is required.';
  return null;
}

export function validateDevice(
  name: string,
  ip: string,
  branchName: string,
  devices: Device[],
  currentId?: string,
): string | null {
  if (!name.trim()) return 'Device name is required.';
  if (!ip.trim()) return 'Management IP address is required.';
  const parts = ip.trim().split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) {
    return 'Management IP must be a valid IPv4 address.';
  }
  if (devices.some((device) => device.ip === ip.trim() && device.id !== currentId)) {
    return 'Another device already uses this management IP.';
  }
  if (!branchName) return 'Select a registered branch.';
  return null;
}

export const isIpv4 = (value: string) => {
  const parts = value.trim().split('.');
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
};

export { api };

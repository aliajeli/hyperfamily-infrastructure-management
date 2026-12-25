import {
  IconLayoutDashboard,
  IconBuildingWarehouse,
  IconDevicesPc,
  IconActivity,
  IconServerBolt,
  IconTerminal2,
  IconSwitch2,
  IconDeviceCctv,
  IconBroadcast,
  IconKey,
} from '@tabler/icons-react';
import type { ComponentType } from 'react';

export type NavItem = {
  id: string;
  label: string;
  icon: ComponentType<{ className?: string; stroke?: number }>;
  badge?: string;
};

export type NavGroup = { title: string; items: NavItem[] };

/** Mirrors the pages that already exist in the application. */
export const navGroups: NavGroup[] = [
  {
    title: 'Workspace',
    items: [
      { id: 'Dashboard', label: 'Dashboard', icon: IconLayoutDashboard },
      { id: 'Branches', label: 'Branches', icon: IconBuildingWarehouse },
      { id: 'Devices', label: 'Devices', icon: IconDevicesPc },
    ],
  },
  {
    title: 'Operations',
    items: [
      { id: 'Monitoring', label: 'Monitoring', icon: IconActivity },
      { id: 'Topology', label: 'Topology', icon: IconServerBolt, badge: 'demo' },
    ],
  },
  {
    title: 'System',
    items: [
      { id: 'Cameras', label: 'Cameras', icon: IconDeviceCctv },
      { id: 'SwitchManager', label: 'Switch Manager', icon: IconSwitch2 },
      { id: 'Terminal', label: 'Terminal', icon: IconTerminal2 },
      { id: 'RemoteDesktop', label: 'Remote desktop', icon: IconBroadcast },
      { id: 'Credentials', label: 'Credential Manager', icon: IconKey },
    ],
  },
];

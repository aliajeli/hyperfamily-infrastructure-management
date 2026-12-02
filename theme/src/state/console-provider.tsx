import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type Branch, type Device, type Schedule } from '@/lib/api';
import { ConsoleContext, validateBranch, validateDevice, type ConsoleState, type Route } from './use-console';

export function ConsoleProvider({ user, onSignOut, children }: { user: string; onSignOut: () => void; children: React.ReactNode }) {
  const [route, setRoute] = useState<Route>({ page: 'Dashboard' });
  const [branches, setBranches] = useState<Branch[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [routerSchedule, setRouterSchedule] = useState<Schedule | null>(null);
  const [retentionDays, setRetentionDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [noticeTimer, setNoticeTimer] = useState<number | undefined>();

  const notify = useCallback((message: string) => {
    setNotice(message);
    setNoticeTimer((current) => {
      if (current) window.clearTimeout(current);
      return window.setTimeout(() => setNotice(''), 5000);
    });
  }, []);

  const reload = useCallback(async () => {
    setError('');
    try {
      const [branchRows, deviceRows, dashboard] = await Promise.all([
        api.branches.list(),
        api.devices.list(),
        api.monitoring.dashboard(),
      ]);
      setBranches(branchRows);
      setDevices(deviceRows);
      setSchedule(dashboard.schedules.nonRouter);
      setRouterSchedule(dashboard.schedules.router);
      setRetentionDays(dashboard.retentionDays);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Inventory could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const value = useMemo<ConsoleState>(() => ({
    route,
    navigate: setRoute,
    branches,
    devices,
    loading,
    error,
    notice,
    notify,
    reload,
    schedule,
    routerSchedule,
    retentionDays,
    user,
    signOut: onSignOut,

    async saveBranch(draft) {
      const problem = validateBranch(draft.values, branches, draft.id);
      if (problem) {
        notify(problem);
        return false;
      }
      try {
        const payload = {
          name: draft.values.name.trim(),
          warehouseId: draft.values.warehouseId.trim(),
          managerName: draft.values.manager.trim(),
          managerPhone: draft.values.managerPhone.trim(),
          deputyName: draft.values.deputy.trim(),
          deputyPhone: draft.values.deputyPhone.trim(),
          link1: draft.values.links[0].trim(),
          link2: draft.values.links[1].trim(),
          link3: draft.values.links[2].trim(),
        };
        const saved = draft.id ? await api.branches.update(draft.id, payload) : await api.branches.create(payload);
        setBranches((current) =>
          draft.id ? current.map((branch) => (branch.id === saved.id ? saved : branch)) : [...current, saved],
        );
        await reload();
        notify(draft.id ? 'Branch updated.' : 'Branch added to the central inventory.');
        setRoute({ page: 'Branch', branchId: saved.id });
        return true;
      } catch (cause) {
        notify('Branch could not be saved: ' + (cause instanceof Error ? cause.message : String(cause)));
        return false;
      }
    },

    async deleteBranch(branch) {
      if (devices.some((device) => device.branch === branch.name)) {
        notify('Move or remove this branch’s devices before deleting it.');
        return false;
      }
      if (!window.confirm(`Delete ${branch.name} from the central branch registry?`)) return false;
      try {
        await api.branches.remove(branch.id);
        setBranches((current) => current.filter((item) => item.id !== branch.id));
        notify('Branch deleted.');
        setRoute({ page: 'Branches' });
        return true;
      } catch (cause) {
        notify('Branch could not be deleted: ' + (cause instanceof Error ? cause.message : String(cause)));
        return false;
      }
    },

    async saveDevice(draft) {
      const branch = branches.find((item) => item.id === draft.branchId);
      if (!branch) {
        notify('Select a registered branch.');
        return false;
      }
      const problem = validateDevice(draft.name, draft.ip, branch.name, devices, draft.id);
      if (problem) {
        notify(problem);
        return false;
      }
      try {
        const payload = {
          name: draft.name.trim(),
          deviceType: draft.type.toLowerCase().replace(/\s+/g, '_'),
          branchId: branch.id,
          managementIp: draft.ip.trim(),
          status: draft.status.toLowerCase(),
        };
        const saved = draft.id ? await api.devices.update(draft.id, payload) : await api.devices.create(payload);
        setDevices((current) => (draft.id ? current.map((device) => (device.id === saved.id ? saved : device)) : [saved, ...current]));
        await reload();
        notify(draft.id ? 'Device updated.' : 'Device added to the central inventory.');
        setRoute({ page: 'Devices' });
        return true;
      } catch (cause) {
        notify('Device could not be saved: ' + (cause instanceof Error ? cause.message : String(cause)));
        return false;
      }
    },

    async deleteDevice(device) {
      if (!window.confirm(`Delete ${device.name} from the inventory?`)) return false;
      try {
        await api.devices.remove(device.id);
        setDevices((current) => current.filter((item) => item.id !== device.id));
        notify('Device deleted.');
        return true;
      } catch (cause) {
        notify('Device could not be deleted: ' + (cause instanceof Error ? cause.message : String(cause)));
        return false;
      }
    },

    async runCheck(deviceIds) {
      const targets = (deviceIds ?? devices.filter((device) => device.ip.trim()).map((device) => device.id));
      if (targets.length === 0) {
        notify('No registered management IP targets.');
        return 0;
      }
      let checked = 0;
      for (let index = 0; index < targets.length; index += 25) {
        const result = await api.monitoring.check(targets.slice(index, index + 25));
        checked += result.checked;
      }
      return checked;
    },
  }), [route, branches, devices, loading, error, notice, notify, reload, schedule, routerSchedule, retentionDays, user, onSignOut]);

  useEffect(() => () => {
    if (noticeTimer) window.clearTimeout(noticeTimer);
  }, [noticeTimer]);

  return <ConsoleContext.Provider value={value}>{children}</ConsoleContext.Provider>;
}

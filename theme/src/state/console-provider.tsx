import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type Branch, type Device, type Schedule } from '@/lib/api';
import { ConsoleContext, validateBranch, validateDevice, type ConsoleState, type Route } from './use-console';

/**
 * How often the open console re-reads measured device status. The probe cadence
 * itself is configured in Settings -> Monitoring policy (1-60 seconds); this is
 * only how fast the browser notices a change, and it costs one small request.
 */
const STATUS_POLL_MS = 10_000;

/**
 * The page the URL asks for, so a screen can be opened and shared directly.
 *
 * Only `?device=<id>` is understood: it is what the Switch Manager's detail view
 * needs, and the rest of the console navigates by its own state. An unknown or
 * missing value falls back to the Dashboard rather than to an empty screen.
 */
function initialRoute(): Route {
  if (typeof window === 'undefined') return { page: 'Dashboard' };
  const params = new URLSearchParams(window.location.search);
  const device = params.get('device');
  if (device) return { page: 'SwitchDetails', deviceId: device };
  const page = params.get('page');
  if (page === 'SwitchManager') return { page: 'SwitchManager' };
  if (page === 'Terminal') return { page: 'Terminal' };
  return { page: 'Dashboard' };
}

export function ConsoleProvider({ user, onSignOut, children }: { user: string; onSignOut: () => void; children: React.ReactNode }) {
  const [route, setRoute] = useState<Route>(initialRoute);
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

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const current = await api.updates.status();
        if (cancelled || ['downloading', 'installing', 'completed'].includes(current.state)) return;
        let channel = 'develop';
        try {
          const saved = localStorage.getItem('hf-update-channel');
          if (saved === 'main') channel = 'stable';
          else if (saved === 'develop' || saved === 'beta' || saved === 'stable') channel = saved;
        } catch { /* use develop when browser storage is unavailable */ }
        const result = await api.updates.check(channel);
        if (cancelled || result.state !== 'available') return;
        const notificationKey = 'hf-update-notified:' + channel;
        let previous = '';
        try { previous = localStorage.getItem(notificationKey) ?? ''; } catch { /* non-fatal */ }
        if (previous === result.version) return;
        try { localStorage.setItem(notificationKey, result.version); } catch { /* non-fatal */ }
        const size = result.size >= 1073741824
          ? (result.size / 1073741824).toFixed(2) + ' GB'
          : result.size >= 1048576
            ? (result.size / 1048576).toFixed(1) + ' MB'
            : Math.round(result.size / 1024) + ' KB';
        const message = 'HyperFamily update ' + result.version + ' is available (' +
          (result.packageType === 'delta' ? 'incremental' : 'full') + ', ' + size +
          '). Open Settings → Software updates to download it.';
        notify(message);
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          const notification = new Notification('HyperFamily update available', {
            body: result.version + ' · ' + size,
            tag: 'hyperfamily-update-' + result.version,
          });
          notification.onclick = () => {
            window.focus();
            setRoute({ page: 'Settings', tab: 'updates' });
            notification.close();
          };
        }
      } catch {
        // Offline startup is normal; the hourly service check will try again.
      }
    }, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [notify]);



  /**
   * Device status is measured by the backend probe, so the console keeps the
   * inventory in step with it instead of showing whatever was true when the
   * page was opened. Only the device list is refetched here: branches and the
   * monitoring schedules change only when an operator changes them.
   *
   * Polling pauses while the tab is hidden and resumes with an immediate
   * refresh, so a background tab costs nothing and a returning operator sees
   * current data at once.
   */
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const refreshDevices = async () => {
      try {
        const rows = await api.devices.list();
        if (!cancelled) setDevices(rows);
      } catch {
        // A transient failure must not clear the inventory or show an error
        // banner; the next tick or the next reload recovers.
      }
    };

    const start = () => {
      window.clearInterval(timer);
      timer = window.setInterval(() => void refreshDevices(), STATUS_POLL_MS);
    };

    const onVisibility = () => {
      if (document.hidden) {
        window.clearInterval(timer);
        timer = undefined;
      } else {
        void refreshDevices();
        start();
      }
    };

    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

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
        // Status is not part of the payload: the backend measures it from the
        // monitoring probe. Sending a typed status is rejected by design.
        const payload = {
          name: draft.name.trim(),
          deviceType: draft.type.toLowerCase().replace(/\s+/g, '_'),
          branchId: branch.id,
          managementIp: draft.ip.trim(),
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

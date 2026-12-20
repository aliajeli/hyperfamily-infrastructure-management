import { useCallback, useEffect, useState } from 'react';
import {
  IconAlertTriangle,
  IconCheck,
  IconCpu,
  IconLoader2,
  IconRefresh,
  IconRouter,
  IconTrash,
} from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type RouterInfo, type RouterInterfaceRow } from '@/lib/api';

type Props = {
  open: boolean;
  deviceId: string;
  deviceName: string;
  onClose: () => void;
};

const formatUptime = (seconds: number | null): string => {
  if (seconds === null || seconds < 0) return '—';
  const weeks = Math.floor(seconds / 604800);
  const days = Math.floor((seconds % 604800) / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const parts: string[] = [];
  if (weeks) parts.push(`${weeks}w`);
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes || !parts.length) parts.push(`${minutes}m`);
  return parts.join(' ');
};

const formatBytes = (bytes: number | null): string => {
  if (bytes === null) return '—';
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GB`;
  return `${Math.round(bytes / 1048576)} MB`;
};

const statusBadge = (status: RouterInterfaceRow['status']) =>
  status === 'up' ? 'success' : status === 'down' ? 'error' : 'secondary';

/**
 * Read-only MikroTik RouterOS detail for one registered router.
 *
 * Everything shown here comes from `print`-class commands the service issued
 * on demand: identity, resources, addresses and interfaces. The dialog can
 * store and test an API account for the central database, but it has no
 * control that writes to the router — configuration stays where it belongs,
 * in the operator's own hands at the terminal.
 */
export function RouterDetailsDialog({ open, deviceId, deviceName, onClose }: Props) {
  const [hasCredentials, setHasCredentials] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [port, setPort] = useState('8728');
  const [secure, setSecure] = useState(false);
  const [connectionDirty, setConnectionDirty] = useState(false);
  const [info, setInfo] = useState<RouterInfo | null>(null);
  const [interfaces, setInterfaces] = useState<RouterInterfaceRow[]>([]);
  const [busy, setBusy] = useState<'load' | 'save' | 'test' | 'clear' | ''>('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setBusy('load');
    setError('');
    try {
      const sources = await api.routers.sources();
      const source = sources.find((item) => item.deviceId === deviceId);
      setHasCredentials(Boolean(source?.hasCredentials));
      setPort(String(source?.port ?? (source?.secure ? 8729 : 8728)));
      setSecure(Boolean(source?.secure));
      setConnectionDirty(false);
      if (!source?.hasCredentials) {
        setInfo(null);
        setInterfaces([]);
        return;
      }
      const [routerInfo, interfaceList] = await Promise.all([
        api.routers.info(deviceId),
        api.routers.interfaces(deviceId),
      ]);
      setInfo(routerInfo);
      setInterfaces(interfaceList.interfaces);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The router could not be read.');
    } finally {
      setBusy('');
    }
  }, [deviceId]);

  useEffect(() => {
    if (!open) {
      setUsername('');
      setPassword(''); setPort('8728'); setSecure(false); setConnectionDirty(false);
      setInfo(null);
      setInterfaces([]);
      setError('');
      setNotice('');
      setBusy('');
      return;
    }
    void load();
  }, [open, load]);

  const saveAndConnect = async () => {
    if (!username.trim() || !password) {
      setError('Enter the RouterOS username and password.');
      return;
    }
    setBusy('save');
    setError('');
    setNotice('');
    try {
      const apiPort = Number(port);
      if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535) { setError('API port must be an integer from 1 to 65535.'); setBusy(''); return; }
      await api.routers.saveCredentials(deviceId, username.trim(), password, apiPort, secure);
      setPassword('');
      setNotice('Credentials stored encrypted. Reading the router…');
      const [routerInfo, interfaceList] = await Promise.all([
        api.routers.info(deviceId),
        api.routers.interfaces(deviceId),
      ]);
      setHasCredentials(true);
      setConnectionDirty(false);
      setInfo(routerInfo);
      setInterfaces(interfaceList.interfaces);
      setNotice('');
    } catch (cause) {
      setNotice('');
      setError(cause instanceof Error ? cause.message : 'The credentials could not be saved.');
    } finally {
      setBusy('');
    }
  };

  const saveConnection = async () => {
    const apiPort = Number(port);
    if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535) { setError('API port must be an integer from 1 to 65535.'); return; }
    setBusy('save'); setError(''); setNotice('');
    try {
      await api.routers.updateConnection(deviceId, apiPort, secure);
      setConnectionDirty(false);
      const [routerInfo, interfaceList] = await Promise.all([api.routers.info(deviceId), api.routers.interfaces(deviceId)]);
      setInfo(routerInfo); setInterfaces(interfaceList.interfaces); setNotice('Connection settings saved and router read successfully.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Connection settings could not be saved.'); }
    finally { setBusy(''); }
  };

  const test = async () => {
    setBusy('test');
    setError('');
    setNotice('');
    try {
      const result = await api.routers.testCredentials(deviceId);
      if (result.ok) {
        setNotice(`Connected in ${result.latencyMs ?? 0} ms · ${result.identity ?? 'identity unread'} · RouterOS ${result.version ?? 'version unread'}`);
      } else {
        setError(result.error);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The connection test failed.');
    } finally {
      setBusy('');
    }
  };

  const clear = async () => {
    if (!window.confirm('Remove the stored RouterOS API account for this router? Reads will stop working until a new account is saved.')) return;
    setBusy('clear');
    setError('');
    setNotice('');
    try {
      await api.routers.clearCredentials(deviceId);
      setHasCredentials(false);
      setInfo(null);
      setInterfaces([]);
      setNotice('Stored credentials removed.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The credentials could not be removed.');
    } finally {
      setBusy('');
    }
  };

  const cpu = info?.cpuLoadPercent ?? null;
  const memoryUsed =
    info && info.freeMemoryBytes !== null && info.totalMemoryBytes !== null
      ? info.totalMemoryBytes - info.freeMemoryBytes
      : null;

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="w-[min(94vw,860px)]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm">
            <IconRouter className="size-4 text-primary" />
            Router details · {deviceName}
          </DialogTitle>
          <DialogDescription className="text-[11px]">
            Read-only MikroTik RouterOS API. Identity, resources, addresses and interfaces are fetched on demand and
            nothing here changes the router's configuration.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {notice && (
            <div className="flex items-center gap-2 rounded-md border border-success/40 bg-success/10 px-2.5 py-1.5 text-[11px] text-success">
              <IconCheck className="size-3.5 shrink-0" /> {notice}
            </div>
          )}
          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-md border border-error/40 bg-error/10 px-2.5 py-1.5 text-[11px] text-error">
              <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {error}
            </div>
          )}

          {!hasCredentials && (
            <div className="rounded-lg border border-border bg-secondary/30 p-3">
              <p className="text-xs font-semibold">RouterOS API account</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Stored encrypted in the central database and used only for read-only queries. Enter the API port and connection type enabled on the MikroTik.
              </p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="router-username" className="text-[11px]">Username</Label>
                  <Input id="router-username" value={username} autoComplete="off" onChange={(event) => setUsername(event.target.value)} placeholder="admin" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="router-password" className="text-[11px]">Password</Label>
                  <Input id="router-password" type="password" value={password} autoComplete="new-password" onChange={(event) => setPassword(event.target.value)} placeholder="RouterOS password" />
                </div>
                <div className="space-y-1"><Label htmlFor="router-api-port" className="text-[11px]">API port</Label><Input id="router-api-port" type="number" min={1} max={65535} value={port} onChange={(event) => setPort(event.target.value)} placeholder="8728" /></div>
                <div className="space-y-1"><Label htmlFor="router-api-mode" className="text-[11px]">Connection type</Label><select id="router-api-mode" value={secure ? 'tls' : 'plain'} onChange={(event) => { const next = event.target.value === 'tls'; setPort((current) => current === (secure ? '8729' : '8728') ? (next ? '8729' : '8728') : current); setSecure(next); }} className="h-9 w-full rounded-md border border-input bg-background px-3 text-xs"><option value="plain">API (TCP)</option><option value="tls">API-SSL (TLS)</option></select></div>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <Button size="sm" onClick={() => void saveAndConnect()} disabled={busy !== ''}>
                  {busy === 'save' ? <IconLoader2 className="size-4 animate-spin" /> : <IconCheck className="size-4" />}
                  Save and read the router
                </Button>
              </div>
            </div>
          )}

          {hasCredentials && (
            <>
            <div className="rounded-lg border border-border bg-secondary/30 p-3"><p className="text-xs font-semibold">RouterOS API connection</p><div className="mt-2 grid gap-2 sm:grid-cols-2"><div className="space-y-1"><Label htmlFor="router-api-port-existing" className="text-[11px]">API port</Label><Input id="router-api-port-existing" type="number" min={1} max={65535} value={port} onChange={(event) => { setPort(event.target.value); setConnectionDirty(true); }} /></div><div className="space-y-1"><Label htmlFor="router-api-mode-existing" className="text-[11px]">Connection type</Label><select id="router-api-mode-existing" value={secure ? 'tls' : 'plain'} onChange={(event) => { const next = event.target.value === 'tls'; setPort((current) => current === (secure ? '8729' : '8728') ? (next ? '8729' : '8728') : current); setSecure(next); setConnectionDirty(true); }} className="h-9 w-full rounded-md border border-input bg-background px-3 text-xs"><option value="plain">API (TCP)</option><option value="tls">API-SSL (TLS)</option></select></div></div><div className="mt-2"><Button size="sm" variant="outline" onClick={() => void saveConnection()} disabled={busy !== '' || !connectionDirty}>Save connection settings</Button></div></div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => void load()} disabled={busy !== ''}>
                {busy === 'load' ? <IconLoader2 className="size-4 animate-spin" /> : <IconRefresh className="size-4" />} Refresh
              </Button>
              <Button size="sm" variant="outline" onClick={() => void test()} disabled={busy !== ''}>
                {busy === 'test' ? <IconLoader2 className="size-4 animate-spin" /> : <IconCheck className="size-4" />} Test connection
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void clear()} disabled={busy !== ''}>
                <IconTrash className="size-4" /> Clear credentials
              </Button>
              {busy === 'load' && !info && <span className="text-[11px] text-muted-foreground">Reading the router…</span>}
            </div>
            </>
          )}

          {info && (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { label: 'Identity', value: info.identity || '—' },
                  { label: 'RouterOS', value: info.version || '—' },
                  { label: 'Uptime', value: formatUptime(info.uptimeSeconds) },
                  { label: 'CPU load', value: cpu === null ? '—' : `${cpu}%` },
                  { label: 'Memory used', value: memoryUsed === null ? '—' : `${formatBytes(memoryUsed)} / ${formatBytes(info.totalMemoryBytes)}` },
                  { label: 'Board', value: info.boardName || '—' },
                  { label: 'Serial', value: info.serialNumber || '—' },
                  { label: 'Architecture', value: info.architecture || '—' },
                ].map((cell) => (
                  <div key={cell.label} className="rounded-md border border-border/70 bg-secondary/40 px-2 py-1.5">
                    <p className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{cell.label}</p>
                    <p className="truncate text-xs font-semibold" title={cell.value}>{cell.value}</p>
                  </div>
                ))}
              </div>
              {cpu !== null && memoryUsed !== null && info.totalMemoryBytes ? (
                <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                  <IconCpu className="size-3.5" />
                  Read {new Date(info.readAt).toLocaleString()} · source {info.host}
                </div>
              ) : null}

              <div className="rounded-lg border border-border">
                <div className="flex items-center justify-between border-b border-border bg-secondary/40 px-2.5 py-1.5">
                  <p className="text-[11px] font-semibold">IP addresses</p>
                  <Badge variant="secondary">{info.addresses.length}</Badge>
                </div>
                <div className="max-h-40 overflow-y-auto">
                  <table className="w-full text-[11px]">
                    <thead className="text-[9px] uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-2.5 py-1 text-left">Address</th>
                        <th className="px-2.5 py-1 text-left">Interface</th>
                        <th className="px-2.5 py-1 text-left">Network</th>
                      </tr>
                    </thead>
                    <tbody>
                      {info.addresses.map((row, index) => (
                        <tr key={`${row.address}-${index}`} className="border-t border-border/60">
                          <td className="px-2.5 py-1 font-mono">{row.address}{row.disabled ? ' · disabled' : ''}</td>
                          <td className="px-2.5 py-1">{row.interface}</td>
                          <td className="px-2.5 py-1 font-mono text-muted-foreground">{row.network}</td>
                        </tr>
                      ))}
                      {info.addresses.length === 0 && (
                        <tr><td colSpan={3} className="px-2.5 py-3 text-center text-muted-foreground">The router reported no addresses.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-lg border border-border">
                <div className="flex items-center justify-between border-b border-border bg-secondary/40 px-2.5 py-1.5">
                  <p className="text-[11px] font-semibold">Interfaces</p>
                  <Badge variant="secondary">{interfaces.length}</Badge>
                </div>
                <div className="max-h-56 overflow-y-auto">
                  <table className="w-full text-[11px]">
                    <thead className="text-[9px] uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-2.5 py-1 text-left">Name</th>
                        <th className="px-2.5 py-1 text-left">Type</th>
                        <th className="px-2.5 py-1 text-left">State</th>
                        <th className="px-2.5 py-1 text-left">MAC address</th>
                        <th className="px-2.5 py-1 text-left">MTU</th>
                      </tr>
                    </thead>
                    <tbody>
                      {interfaces.map((row) => (
                        <tr key={row.name} className="border-t border-border/60">
                          <td className="px-2.5 py-1 font-mono">{row.name}</td>
                          <td className="px-2.5 py-1 text-muted-foreground">{row.type}</td>
                          <td className="px-2.5 py-1">
                            <Badge variant={statusBadge(row.status)}>{row.status}</Badge>
                          </td>
                          <td className="px-2.5 py-1 font-mono text-muted-foreground">{row.macAddress || '—'}</td>
                          <td className="px-2.5 py-1 text-muted-foreground">{row.mtu || '—'}</td>
                        </tr>
                      ))}
                      {interfaces.length === 0 && (
                        <tr><td colSpan={5} className="px-2.5 py-3 text-center text-muted-foreground">The router reported no interfaces.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {hasCredentials && !info && busy === '' && !error && (
            <p className="py-4 text-center text-xs text-muted-foreground">Press Refresh to read the router.</p>
          )}
        </div>

        <div className="mt-2 flex justify-end">
          <Button size="sm" variant="outline" onClick={onClose} disabled={busy !== ''}>Close</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

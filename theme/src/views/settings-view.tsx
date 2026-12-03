import { useEffect, useState } from 'react';
import {
  IconCloudDownload,
  IconDatabase,
  IconDeviceCctv,
  IconDownload,
  IconDeviceFloppy,
  IconRefresh,
  IconServer,
  IconSettings,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, isUnauthorized, type BackupList, type SystemStatus, type UpdateStatus } from '@/lib/api';
import { useConsole } from '@/state/use-console';
import { MonitoringSettings } from '@/views/settings/monitoring-settings';
import { CameraCredentials } from '@/views/settings/camera-credentials';

const fmtBytes = (value: number) =>
  value >= 1073741824 ? `${(value / 1073741824).toFixed(2)} GB` : value >= 1048576 ? `${(value / 1048576).toFixed(1)} MB` : `${Math.round(value / 1024)} KB`;

/**
 * Settings is split into sub-pages: monitoring policy, camera accounts,
 * software updates, backups and service runtime.
 */
export function SettingsView() {
  const { notify } = useConsole();
  const [tab, setTab] = useState('monitoring');
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [channel, setChannel] = useState('develop');
  const [backups, setBackups] = useState<BackupList | null>(null);
  const [busy, setBusy] = useState('');

  useEffect(() => {
    void (async () => {
      const [system, updateState, backupList] = await Promise.allSettled([
        api.system.status(),
        api.updates.status(),
        api.backups.list(),
      ]);
      if (system.status === 'fulfilled') setStatus(system.value);
      if (updateState.status === 'fulfilled') setUpdate(updateState.value);
      if (backupList.status === 'fulfilled') setBackups(backupList.value);
    })();
  }, []);

  const guard = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (cause) {
      if (!isUnauthorized(cause)) notify(cause instanceof Error ? cause.message : 'The operation failed.');
    }
  };

  const checkUpdate = () => guard(async () => {
    setBusy('check');
    try {
      const result = await api.updates.check(channel);
      setUpdate({ state: result.state, channel, version: result.version, message: result.message, packageType: result.packageType ?? undefined, releaseUrl: result.releaseUrl });
      notify(result.message || 'Update check completed.');
    } finally {
      setBusy('');
    }
  });

  const createBackup = () => guard(async () => {
    setBusy('backup');
    try {
      const result = await api.backups.create();
      notify(`Backup created and verified: ${result.backup.id}`);
      setBackups(await api.backups.list());
    } finally {
      setBusy('');
    }
  });

  return (
    <div className="flex flex-col gap-3">
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="monitoring"><IconSettings className="size-3.5" /> Monitoring</TabsTrigger>
          <TabsTrigger value="cameras"><IconDeviceCctv className="size-3.5" /> Camera accounts</TabsTrigger>
          <TabsTrigger value="updates"><IconCloudDownload className="size-3.5" /> Updates</TabsTrigger>
          <TabsTrigger value="backups"><IconDatabase className="size-3.5" /> Backups</TabsTrigger>
          <TabsTrigger value="service"><IconServer className="size-3.5" /> Service</TabsTrigger>
        </TabsList>

        <TabsContent value="monitoring" className="mt-3">
          <MonitoringSettings />
        </TabsContent>

        <TabsContent value="cameras" className="mt-3">
          <CameraCredentials />
        </TabsContent>

        <TabsContent value="updates" className="mt-3">
          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-1.5"><IconCloudDownload className="size-4 text-cyan-300" /> Software updates</CardTitle>
                <CardDescription>Release channel and the signed installer flow</CardDescription>
              </div>
              <Badge variant={update?.state === 'error' ? 'error' : 'secondary'}>{update?.state ?? 'unknown'}</Badge>
            </CardHeader>
            <CardContent className="space-y-3 pt-3">
              <div className="space-y-1.5">
                <Label>Channel</Label>
                <Select value={channel} onValueChange={setChannel}>
                  <SelectTrigger className="w-64"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="develop">develop (prerelease)</SelectItem>
                    <SelectItem value="beta">beta</SelectItem>
                    <SelectItem value="stable">stable</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {update && (
                <div className="rounded-md border border-border/70 bg-secondary/40 p-2 text-[11px]">
                  <p className="text-muted-foreground">Version: <span className="font-semibold text-foreground">{update.version ?? '—'}</span></p>
                  <p className="text-muted-foreground">Package: {update.packageType ?? '—'}{update.percent !== undefined ? ` · ${update.percent}%` : ''}</p>
                  {update.message && <p className="mt-1">{update.message}</p>}
                  {update.releaseUrl && (
                    <a className="mt-1 block truncate text-primary underline" href={update.releaseUrl} target="_blank" rel="noreferrer">{update.releaseUrl}</a>
                  )}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => void checkUpdate()} disabled={!!busy}>
                  <IconRefresh className="size-4" /> {busy === 'check' ? 'Checking…' : 'Check for updates'}
                </Button>
                <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void guard(async () => {
                  setBusy('download');
                  try {
                    setUpdate(await api.updates.download(channel));
                    notify('Update download started.');
                  } finally {
                    setBusy('');
                  }
                })}>
                  <IconDownload className="size-4" /> Download
                </Button>
                <Button size="sm" disabled={!!busy} onClick={() => void guard(async () => {
                  setBusy('install');
                  try {
                    setUpdate(await api.updates.install());
                    notify('Installer started. The service restarts and this page reconnects.');
                  } finally {
                    setBusy('');
                  }
                })}>
                  Install
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="backups" className="mt-3">
          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-1.5"><IconDatabase className="size-4 text-teal-300" /> Backups</CardTitle>
                <CardDescription>Verified SQLite snapshots kept on this machine</CardDescription>
              </div>
              <Button size="sm" onClick={() => void createBackup()} disabled={!!busy}>
                <IconDeviceFloppy className="size-4" /> {busy === 'backup' ? 'Creating…' : 'Create backup'}
              </Button>
            </CardHeader>
            <CardContent className="px-2 pb-2 pt-3">
              {backups?.schedule && (
                <p className="px-3 pb-2 text-[11px] text-muted-foreground">
                  Automatic backups {backups.schedule.enabled ? 'enabled' : 'disabled'} · {backups.schedule.frequency} at {backups.schedule.localTime} · keeping {backups.schedule.retentionCount} snapshots ({backups.schedule.timeZone})
                </p>
              )}
              <Table>
                <THead><TR><TH>Created</TH><TH>Trigger</TH><TH>Size</TH><TH>Records</TH><TH className="text-right">Download</TH></TR></THead>
                <TBody>
                  {(backups?.items ?? []).map((item) => (
                    <TR key={item.id}>
                      <TD className="text-xs">{new Date(item.createdAt).toLocaleString()}</TD>
                      <TD><Badge variant={item.trigger === 'manual' ? 'info' : 'secondary'}>{item.trigger}</Badge></TD>
                      <TD className="text-xs">{fmtBytes(item.sizeBytes)}</TD>
                      <TD className="text-[11px] text-muted-foreground">{item.recordCounts.branches} branches · {item.recordCounts.devices} devices</TD>
                      <TD className="text-right"><a className="text-[11px] font-semibold text-primary underline" href={api.backups.downloadUrl(item.id)}>Download</a></TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              {(backups?.items ?? []).length === 0 && <p className="p-6 text-center text-xs text-muted-foreground">No backups stored yet.</p>}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="service" className="mt-3">
          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-1.5"><IconServer className="size-4 text-indigo-300" /> Service runtime</CardTitle>
                <CardDescription>Local Windows Service and database state</CardDescription>
              </div>
              <Badge variant="success">{status?.database.integrity.toUpperCase() ?? '—'}</Badge>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-2 pt-3 text-[11px] lg:grid-cols-4">
              {[
                { label: 'Version', value: status?.applicationVersion ?? '—' },
                { label: 'Node', value: status?.service.nodeVersion ?? '—' },
                { label: 'Platform', value: status ? `${status.service.platform}/${status.service.architecture}` : '—' },
                { label: 'PID', value: status?.service.pid ?? '—' },
                { label: 'Memory', value: status ? fmtBytes(status.service.memoryRssBytes) : '—' },
                { label: 'Database', value: status ? fmtBytes(status.database.fileSizeBytes) : '—' },
                { label: 'Journal', value: status?.database.journalMode.toUpperCase() ?? '—' },
                { label: 'Migrations', value: status?.database.appliedMigrations ?? '—' },
              ].map((row) => (
                <div key={row.label} className="rounded-md border border-border/70 bg-secondary/40 px-2 py-1.5">
                  <p className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{row.label}</p>
                  <p className="truncate font-semibold">{row.value}</p>
                </div>
              ))}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

import { useEffect, useState } from 'react';
import {
  IconCloudDownload,
  IconDatabase,
  IconDeviceCctv,
  IconDeviceFloppy,
  IconRobot,
  IconServer,
  IconSettings,
  IconLayoutGrid,
  IconNetwork,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, isUnauthorized, type BackupList, type SystemStatus } from '@/lib/api';
import { useConsole } from '@/state/use-console';
import { MonitoringSettings } from '@/views/settings/monitoring-settings';
import { UpdatesSettings } from '@/views/settings/updates';
import { CameraCredentials } from '@/views/settings/camera-credentials';
import { AgentsSettings } from '@/views/settings/agents';
import { DeviceAccessSettings } from '@/views/settings/device-access';
import { Switch } from '@/components/ui/switch';
import { PageTabs } from '@/components/layout/page-frame';

type Theme =
  | 'hyperfamily-dark'
  | 'hyperfamily-light'
  | 'midnight-blue'
  | 'graphite'
  | 'ocean'
  | 'emerald'
  | 'sandstone';

const fmtBytes = (value: number) =>
  value >= 1073741824 ? `${(value / 1073741824).toFixed(2)} GB` : value >= 1048576 ? `${(value / 1048576).toFixed(1)} MB` : `${Math.round(value / 1024)} KB`;

/**
 * Settings is split into sub-pages: monitoring policy, camera accounts,
 * software updates, backups and service runtime.
 */
export function SettingsView({ showSidebarLabels, onSidebarLabelsChange, theme, onThemeChange }: {
  showSidebarLabels: boolean;
  onSidebarLabelsChange: (show: boolean) => void;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
}) {
  const { notify, route } = useConsole();
  const [tab, setTab] = useState(() => route.page === 'Settings' ? route.tab ?? 'monitoring' : 'monitoring');

  useEffect(() => {
    if (route.page === 'Settings' && route.tab) setTab(route.tab);
  }, [route]);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [backups, setBackups] = useState<BackupList | null>(null);
  const [busy, setBusy] = useState('');
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    void (async () => {
      const [system, backupList] = await Promise.allSettled([api.system.status(), api.backups.list()]);
      const failures: string[] = [];
      if (system.status === 'fulfilled') setStatus(system.value);
      else failures.push(system.reason instanceof Error ? system.reason.message : 'Service status could not be loaded.');
      if (backupList.status === 'fulfilled') setBackups(backupList.value);
      else failures.push(backupList.reason instanceof Error ? backupList.reason.message : 'Backup inventory could not be loaded.');
      setLoadError(failures.join(' '));
    })();
  }, []);

  const guard = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (cause) {
      if (!isUnauthorized(cause)) notify(cause instanceof Error ? cause.message : 'The operation failed.');
    }
  };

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
      {loadError && (
        <div role="alert" className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
          Some settings data could not be loaded: {loadError}
        </div>
      )}
      <Tabs value={tab} onValueChange={setTab}>
        <PageTabs><TabsList className="h-auto max-w-full flex-wrap rounded-lg border border-border bg-secondary/50 p-1">
          <TabsTrigger value="interface"><IconLayoutGrid className="size-3.5" /> Interface</TabsTrigger>
          <TabsTrigger value="monitoring"><IconSettings className="size-3.5" /> Monitoring</TabsTrigger>
          <TabsTrigger value="cameras"><IconDeviceCctv className="size-3.5" /> Camera accounts</TabsTrigger>
          <TabsTrigger value="device-access"><IconNetwork className="size-3.5" /> Device Access</TabsTrigger>
          <TabsTrigger value="updates"><IconCloudDownload className="size-3.5" /> Updates</TabsTrigger>
          <TabsTrigger value="agents"><IconRobot className="size-3.5" /> Agents</TabsTrigger>
          <TabsTrigger value="backups"><IconDatabase className="size-3.5" /> Backups</TabsTrigger>
          <TabsTrigger value="service"><IconServer className="size-3.5" /> Service</TabsTrigger>
        </TabsList></PageTabs>

        <TabsContent value="interface" className="mt-3">
          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-1.5"><IconLayoutGrid className="size-4 text-primary" /> Navigation layout</CardTitle>
                <CardDescription>Choose how navigation buttons appear in the sidebar.</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="pt-3">
              <div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 bg-secondary/30 p-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold">Show button labels</p>
                  <p className="mt-1 text-[11px] text-muted-foreground">Show or hide the text underneath each sidebar icon. Icons remain visible either way.</p>
                </div>
                <Switch id="sidebar-button-labels" checked={showSidebarLabels} onCheckedChange={onSidebarLabelsChange} aria-label="Show sidebar button labels" />
              </div>
            </CardContent>
          </Card>
          <Card className="mt-3">
            <CardHeader>
              <div>
                <CardTitle>Application theme</CardTitle>
                <CardDescription>Choose the colour palette used across the entire console.</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="pt-3">
              <label className="flex max-w-md flex-col gap-1.5 text-xs font-medium">
                Theme
                <select
                  value={theme}
                  onChange={(event) => onThemeChange(event.target.value as Theme)}
                  aria-label="Application theme"
                  className="h-10 rounded-md border border-border bg-input px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="hyperfamily-dark">HyperFamily Dark</option>
                  <option value="hyperfamily-light">HyperFamily Light</option>
                  <option value="midnight-blue">Midnight Blue</option>
                  <option value="graphite">Graphite</option>
                  <option value="ocean">Ocean</option>
                  <option value="emerald">Emerald</option>
                  <option value="sandstone">Sandstone</option>
                </select>
              </label>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="monitoring" className="mt-3">
          <MonitoringSettings />
        </TabsContent>

        <TabsContent value="cameras" className="mt-3">
          <CameraCredentials />
        </TabsContent>

        <TabsContent value="device-access" className="mt-3">
          <DeviceAccessSettings />
        </TabsContent>

        <TabsContent value="agents" className="mt-3">
          <AgentsSettings />
        </TabsContent>

        <TabsContent value="updates" className="mt-3">
          <UpdatesSettings />
        </TabsContent>

        <TabsContent value="backups" className="mt-3">
          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-1.5"><IconDatabase className="size-4 text-primary" /> Backups</CardTitle>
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
              <div className="w-full overflow-x-auto">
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
              </div>
              {backups === null && !loadError && <p role="status" className="p-6 text-center text-xs text-muted-foreground">Loading backups…</p>}
              {backups !== null && backups.items.length === 0 && <p className="p-6 text-center text-xs text-muted-foreground">No backups stored yet.</p>}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="service" className="mt-3">
          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-1.5"><IconServer className="size-4 text-info" /> Service runtime</CardTitle>
                <CardDescription>Local Windows Service and database state</CardDescription>
              </div>
              <Badge variant={!status ? 'secondary' : status.database.ready ? 'success' : 'error'}>
                {status ? status.database.integrity.toUpperCase() : 'UNAVAILABLE'}
              </Badge>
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

import { useEffect, useMemo, useState } from 'react';
import {
  IconActivity,
  IconAlertTriangle,
  IconBuildingWarehouse,
  IconCircleCheck,
  IconDevicesPc,
  IconRefresh,
  IconRouter,
  IconServerBolt,
  IconArrowUpRight,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { Chart } from '@/components/chart';
import { api, type DashboardPayload } from '@/lib/api';
import { useConsole } from '@/state/use-console';
import { cn } from '@/lib/utils';
import { CalendarWidget } from '@/views/calendar-widget';

type BranchRow = {
  id: string;
  name: string;
  deviceCount: number;
  reachable: number;
  latestLatency: number | null;
  averageLatency: number | null;
  latency: number[];
};

/**
 * Fixed three-row board: four statistics at 25% each, probe engine and
 * monitoring policy side by side, then branch connectivity which always fits
 * eight cards without scrolling the page.
 */
export function DashboardView() {
  const { branches, devices, navigate, notify } = useConsole();
  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const [clock, setClock] = useState(() => new Date());

  const load = async (initial = false) => {
    if (initial) setLoading(true);
    else setRefreshing(true);
    try {
      setDashboard(await api.monitoring.dashboard());
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Monitoring data could not be refreshed.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    const clockTimer = window.setInterval(() => setClock(new Date()), 1000);
    void load(true);
    const timer = window.setInterval(() => void load(), 15_000);
    return () => { window.clearInterval(timer); window.clearInterval(clockTimer); };
  }, []);

  const checks = dashboard?.latest ?? [];
  const reachable = checks.filter((check) => check.result === 'reachable').length;
  const unreachable = checks.filter((check) => check.result === 'unreachable').length;
  const probeErrors = checks.filter((check) => check.result === 'error').length;

  const branchRows = useMemo<BranchRow[]>(() => branches.map((branch) => {
    const branchDevices = devices.filter((device) => device.branch === branch.name);
    const router = branchDevices.find((device) => device.type.toLowerCase() === 'router');
    const history = router ? dashboard?.routerHistory[router.id] ?? [] : [];
    const latency = history.map((sample) => sample.latency_ms).filter((value): value is number => value !== null);
    return {
      id: branch.id,
      name: branch.name,
      deviceCount: branchDevices.length,
      reachable: branchDevices.filter((device) => checks.some((check) => check.device_id === device.id && check.result === 'reachable')).length,
      latestLatency: history.length ? history[history.length - 1]?.latency_ms ?? null : null,
      averageLatency: latency.length ? Math.round(latency.reduce((sum, value) => sum + value, 0) / latency.length) : null,
      latency,
    };
  }), [branches, devices, checks, dashboard]);

  const runCheck = async () => {
    if (running) return;
    setRunning(true);
    try {
      const ids = devices.filter((device) => device.ip.trim()).map((device) => device.id);
      let checked = 0;
      for (let index = 0; index < ids.length; index += 25) {
        checked += (await api.monitoring.check(ids.slice(index, index + 25))).checked;
      }
      notify(`ICMP check completed for ${checked} device(s).`);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The ICMP check could not be completed.');
    } finally {
      setRunning(false);
    }
  };

  const stats = [
    { label: 'Branches', value: branches.length, detail: 'Registered locations', icon: IconBuildingWarehouse, tone: 'text-primary', ring: 'bg-primary/10', target: 'Branches' as const },
    { label: 'Devices', value: devices.length, detail: `${devices.filter((device) => device.ip).length} with management IP`, icon: IconDevicesPc, tone: 'text-info', ring: 'bg-info/10', target: 'Devices' as const },
    { label: 'Reachable', value: reachable, detail: `${Math.max(0, checks.length - reachable - unreachable - probeErrors)} not checked`, icon: IconCircleCheck, tone: 'text-success', ring: 'bg-success/10', target: 'Monitoring' as const },
    { label: 'Needs review', value: unreachable + probeErrors, detail: `${unreachable} no reply · ${probeErrors} error`, icon: IconAlertTriangle, tone: 'text-warning', ring: 'bg-warning/10', target: 'Monitoring' as const },
  ];

  const metrics = dashboard?.probeMetrics;
  const routerPolicy = dashboard?.schedules.router;
  const devicePolicy = dashboard?.schedules.nonRouter;

  return (
    <div className="dashboard-layout flex flex-col gap-3">
      <div className="dashboard-toolbar flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground" role="status" aria-live="polite">
          <span
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              dashboard && !error ? 'bg-success' : error ? 'bg-warning' : loading ? 'animate-pulse bg-info' : 'bg-error',
            )}
          />
          <span className="font-medium text-foreground">
            {dashboard ? (error ? 'Data delayed' : 'Live') : loading ? 'Connecting' : 'Unavailable'}
          </span>
          <span className="ml-2 border-l border-border pl-2 text-foreground" dir="rtl">
            <strong className="font-semibold tabular-nums">{new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(clock)}</strong>
            <span className="ml-2 text-muted-foreground">{new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: 'Asia/Tehran', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(clock)}</span>
          </span>
          {dashboard && (
            <span className="hidden truncate sm:inline">
              · updated {new Date(dashboard.serverTime).toLocaleTimeString()} · auto-refresh 15s
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={refreshing || loading}>
            <IconRefresh className={cn('size-4', refreshing && 'animate-spin')} /> Refresh
          </Button>
          <Button size="sm" onClick={() => void runCheck()} disabled={running || loading}>
            <IconActivity className="size-4" /> {running ? 'Checking…' : 'Run ICMP check'}
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning" role="alert">
          <IconAlertTriangle className="size-4 shrink-0" /> {error}
          <button className="ml-auto font-semibold underline" onClick={() => void load()}>Retry</button>
        </div>
      )}

      <div className="dashboard-stats grid grid-cols-2 gap-3 xl:grid-cols-4">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <Card
              key={stat.label}
              className="dashboard-stat min-h-[104px] cursor-pointer transition-colors hover:border-primary/40 focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => navigate({ page: stat.target })}
              role="button"
              tabIndex={0}
              aria-label={`${stat.label}: ${stat.detail}`}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  navigate({ page: stat.target });
                }
              }}
            >
              <CardContent className="dashboard-stat-content flex h-full flex-col justify-between gap-2 p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{stat.label}</span>
                  <span className={cn('grid size-7 place-items-center rounded-md', stat.ring, stat.tone)}><Icon className="size-4" /></span>
                </div>
                <div>
                  <p className="text-2xl font-bold leading-none tracking-tight">{loading && !dashboard ? <Skeleton className="h-6 w-12" /> : stat.value}</p>
                  <p className="mt-1 truncate text-[11px] text-muted-foreground">{stat.detail}</p>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <CalendarWidget />

      <div className="dashboard-panels grid gap-3 lg:grid-cols-2">
        <Card className="dashboard-panel">
          <CardHeader className="dashboard-panel-header">
            <div>
              <CardTitle className="flex items-center gap-1.5"><IconServerBolt className="size-4 text-primary" /> Probe engine</CardTitle>
              <CardDescription>Shared ICMP queue for scheduled and manual runs</CardDescription>
            </div>
            <Badge variant={!dashboard ? 'secondary' : probeErrors ? 'warning' : 'success'}>
              {!dashboard ? 'Unavailable' : probeErrors ? 'Errors' : 'Healthy'}
            </Badge>
          </CardHeader>
          <CardContent className="dashboard-panel-content space-y-3 pt-3">
            <div className="grid grid-cols-3 gap-2">
              {[
                { label: 'Active', value: metrics?.activeProbes ?? 0 },
                { label: 'Queued', value: metrics?.queuedProbes ?? 0 },
                { label: 'Concurrent', value: metrics?.maxConcurrentProbes ?? 0 },
                { label: 'Probes run', value: metrics?.totalProbes ?? 0 },
                { label: 'Errors', value: metrics?.probeErrors ?? 0 },
                { label: 'Last run', value: metrics?.lastProbeDurationMs != null ? `${metrics.lastProbeDurationMs} ms` : '—' },
              ].map((kpi) => (
                <div key={kpi.label} className="rounded-md border border-border/70 bg-secondary/40 px-2 py-1.5">
                  <p className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{kpi.label}</p>
                  <p className="truncate text-xs font-bold">{kpi.value}</p>
                </div>
              ))}
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>Queue utilisation</span>
                <span>{(metrics?.activeProbes ?? 0) + (metrics?.queuedProbes ?? 0)} / {metrics?.maxConcurrentProbes ?? 1}</span>
              </div>
              <Progress value={Math.min(100, (((metrics?.activeProbes ?? 0) + (metrics?.queuedProbes ?? 0)) / Math.max(1, metrics?.maxConcurrentProbes ?? 1)) * 100)} />
            </div>
          </CardContent>
        </Card>

        <Card className="dashboard-panel">
          <CardHeader className="dashboard-panel-header">
            <div>
              <CardTitle className="flex items-center gap-1.5"><IconActivity className="size-4 text-info" /> Monitoring policy</CardTitle>
              <CardDescription>Probe cadence and router history retention</CardDescription>
            </div>
            <Button variant="ghost" size="xs" onClick={() => navigate({ page: 'Monitoring' })}>Settings <IconArrowUpRight className="size-3.5" /></Button>
          </CardHeader>
          <CardContent className="space-y-3 pt-3">
            <div className="grid grid-cols-2 gap-2">
              {[
                { label: 'Router checks', value: routerPolicy?.enabled ? `Every ${routerPolicy.intervalSeconds}s` : 'Disabled' },
                { label: 'Other devices', value: devicePolicy?.enabled ? `Every ${devicePolicy.intervalSeconds}s` : 'Disabled' },
                { label: 'Retention', value: `${dashboard?.retentionDays ?? 0} days` },
                { label: 'Last router run', value: routerPolicy?.lastRunAt ? new Date(routerPolicy.lastRunAt).toLocaleTimeString() : '—' },
              ].map((kpi) => (
                <div key={kpi.label} className="rounded-md border border-border/70 bg-secondary/40 px-2 py-1.5">
                  <p className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{kpi.label}</p>
                  <p className="truncate text-xs font-bold">{kpi.value}</p>
                </div>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {routerPolicy?.lastError ? <span className="text-warning">{routerPolicy.lastError}</span> : 'Last probe completed without errors.'}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card className="dashboard-panel">
        <CardHeader className="dashboard-panel-header">
          <div>
            <CardTitle className="flex items-center gap-1.5"><IconRouter className="size-4 text-primary" /> Branch connectivity</CardTitle>
            <CardDescription>Ping latency and router status · select a branch for details</CardDescription>
          </div>
          <Badge variant="secondary">{branches.length} branches</Badge>
        </CardHeader>
        <CardContent className="dashboard-panel-content pt-3">
          <div className="dashboard-branch-grid grid max-h-[calc(100vh-30rem)] grid-cols-1 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2 xl:grid-cols-4">
            {loading && branches.length === 0
              ? Array.from({ length: 8 }).map((_, index) => <Skeleton key={index} className="h-[104px]" />)
              : branchRows.map((row) => (
                  <button
                    key={row.id}
                    onClick={() => navigate({ page: 'Branch', branchId: row.id })}
                    className="dashboard-branch-card flex flex-col gap-2 rounded-lg border border-border bg-gradient-to-br from-secondary/60 to-card p-3 text-left transition-all hover:border-primary/50 hover:shadow-md"
                  >
                    <div className="flex items-center gap-2">
                      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary/15 text-primary"><IconBuildingWarehouse className="size-4" /></span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold leading-tight">{row.name}</p>
                        <p className="text-[10px] text-muted-foreground">{row.deviceCount} devices · {row.reachable} up</p>
                      </div>
                      <Badge variant={row.latestLatency === null ? 'secondary' : 'success'} className="shrink-0 px-1.5 text-[9px]">
                        {row.latestLatency === null ? 'no data' : 'online'}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[10px]">
                      <div><p className="text-muted-foreground">Ping</p><p className="font-semibold">{row.latestLatency === null ? '—' : `${row.latestLatency} ms`}</p></div>
                      <div><p className="text-muted-foreground">Avg</p><p className="font-semibold">{row.averageLatency === null ? '—' : `${row.averageLatency} ms`}</p></div>
                    </div>
                    <div className="mt-auto h-6">
                      {row.latency.length > 1 ? <Chart data={row.latency} /> : <span className="text-[10px] text-muted-foreground">Awaiting samples</span>}
                    </div>
                  </button>
                ))}
            {!loading && branchRows.length === 0 && (
              <div className="col-span-full flex flex-col items-center gap-2 rounded-lg border border-dashed border-border p-8 text-center">
                <IconBuildingWarehouse className="size-6 text-muted-foreground" />
                <p className="text-sm font-semibold">No branches registered</p>
                <Button size="sm" onClick={() => navigate({ page: 'BranchEditor' })}>Add branch</Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

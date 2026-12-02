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
import { loadBranches, loadDashboard, loadDevices, type BranchRecord, type DashboardPayload, type DeviceRecord } from '@/lib/api';
import { cn } from '@/lib/utils';

const CARD_MIN_HEIGHT = 'min-h-[104px]';

type BranchRow = {
  branch: BranchRecord;
  devices: DeviceRecord[];
  router?: DeviceRecord;
  latency: number[];
  latestLatency: number | null;
  averageLatency: number | null;
  reachable: number;
};

export function DashboardView() {
  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);
  const [branches, setBranches] = useState<BranchRecord[]>([]);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [live, setLive] = useState(true);
  const [unauthorized, setUnauthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = async (initial = false) => {
    if (initial) setLoading(true);
    else setRefreshing(true);
    const [dashboardResult, branchResult, deviceResult] = await Promise.all([loadDashboard(), loadBranches(), loadDevices()]);
    setDashboard(dashboardResult.data);
    setBranches(branchResult.data);
    setDevices(deviceResult.data);
    setLive(dashboardResult.live && branchResult.live && deviceResult.live);
    setUnauthorized(Boolean(dashboardResult.unauthorized));
    setError(dashboardResult.error ?? '');
    setLoading(false);
    setRefreshing(false);
  };

  useEffect(() => {
    void load(true);
    const timer = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const checks = useMemo(() => dashboard?.latest ?? [], [dashboard]);
  const reachable = checks.filter((check) => check.result === 'reachable').length;
  const unreachable = checks.filter((check) => check.result === 'unreachable').length;
  const probeErrors = checks.filter((check) => check.result === 'error').length;

  const branchRows = useMemo<BranchRow[]>(() => {
    return branches.map((branch) => {
      const branchDevices = devices.filter((device) => device.branch === branch.name);
      const router = branchDevices.find((device) => device.type.toLowerCase() === 'router');
      const history = router ? dashboard?.routerHistory[router.id] ?? [] : [];
      const latency = history.map((sample) => sample.latency_ms).filter((value): value is number => value !== null);
      const latest = history.length ? history[history.length - 1]?.latency_ms ?? null : null;
      return {
        branch,
        devices: branchDevices,
        router,
        latency,
        latestLatency: latest,
        averageLatency: latency.length ? Math.round(latency.reduce((sum, value) => sum + value, 0) / latency.length) : null,
        reachable: branchDevices.filter((device) => checks.some((check) => check.device_id === device.id && check.result === 'reachable')).length,
      };
    });
  }, [branches, devices, checks, dashboard]);

  const stats = [
    { label: 'Branches', value: branches.length, detail: 'Registered locations', icon: IconBuildingWarehouse, tone: 'text-cyan-300', ring: 'bg-cyan-400/10' },
    { label: 'Devices', value: devices.length, detail: `${devices.filter((device) => device.ip).length} with management IP`, icon: IconDevicesPc, tone: 'text-indigo-300', ring: 'bg-indigo-400/10' },
    { label: 'Reachable', value: reachable, detail: `${Math.max(0, checks.length - reachable - unreachable - probeErrors)} not checked`, icon: IconCircleCheck, tone: 'text-emerald-300', ring: 'bg-emerald-400/10' },
    { label: 'Needs review', value: unreachable + probeErrors, detail: `${unreachable} no reply · ${probeErrors} error`, icon: IconAlertTriangle, tone: 'text-amber-300', ring: 'bg-amber-400/10' },
  ];

  const routerPolicy = dashboard?.schedules.router;
  const devicePolicy = dashboard?.schedules.nonRouter;
  const metrics = dashboard?.probeMetrics;

  if (unauthorized) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
        <IconAlertTriangle className="size-4 shrink-0" />
        This preview is not signed in, so branch cards show demo values. Sign in from the gate to load live data.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Toolbar ------------------------------------------------------- */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className={cn('size-1.5 rounded-full', live ? 'bg-emerald-400' : 'bg-amber-400')} />
          <span className="font-medium text-foreground">{live ? 'Live data' : 'Demo data'}</span>
          {!loading && dashboard && (
            <span className="hidden sm:inline">· updated {new Date(dashboard.serverTime).toLocaleTimeString()} · refresh 15s</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={refreshing || loading}>
            <IconRefresh className={cn('size-4', refreshing && 'animate-spin')} /> Refresh
          </Button>
          <Button size="sm">
            <IconActivity className="size-4" /> Run ICMP check
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
          <IconAlertTriangle className="size-4 shrink-0" /> {error}
        </div>
      )}

      {/* Row 1: four equal statistic cards ------------------------------ */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <Card key={stat.label} className={cn('transition-colors hover:border-primary/40', CARD_MIN_HEIGHT)}>
              <CardContent className="flex h-full flex-col justify-between gap-2 p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{stat.label}</span>
                  <span className={cn('grid size-7 place-items-center rounded-md', stat.ring, stat.tone)}>
                    <Icon className="size-4" />
                  </span>
                </div>
                <div>
                  <p className="text-2xl font-bold leading-none tracking-tight">
                    {loading ? <Skeleton className="h-6 w-12" /> : stat.value}
                  </p>
                  <p className="mt-1 truncate text-[11px] text-muted-foreground">{stat.detail}</p>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Row 2: probe engine and monitoring policy, side by side -------- */}
      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-1.5">
                <IconServerBolt className="size-4 text-cyan-300" /> Probe engine
              </CardTitle>
              <CardDescription>Shared ICMP queue for scheduled and manual runs</CardDescription>
            </div>
            <Badge variant="success">Healthy</Badge>
          </CardHeader>
          <CardContent className="space-y-3 pt-3">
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
                <span>
                  {(metrics?.activeProbes ?? 0) + (metrics?.queuedProbes ?? 0)} / {metrics?.maxConcurrentProbes ?? 1}
                </span>
              </div>
              <Progress value={Math.min(100, (((metrics?.activeProbes ?? 0) + (metrics?.queuedProbes ?? 0)) / Math.max(1, metrics?.maxConcurrentProbes ?? 1)) * 100)} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-1.5">
                <IconActivity className="size-4 text-indigo-300" /> Monitoring policy
              </CardTitle>
              <CardDescription>Probe cadence and router history retention</CardDescription>
            </div>
            <Button variant="ghost" size="xs">
              Settings <IconArrowUpRight className="size-3.5" />
            </Button>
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
              {routerPolicy?.lastError ? (
                <span className="text-amber-300">{routerPolicy.lastError}</span>
              ) : (
                'Last probe completed without errors.'
              )}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Row 3: branch connectivity — always shows 8 without scrolling -- */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5">
              <IconRouter className="size-4 text-teal-300" /> Branch connectivity
            </CardTitle>
            <CardDescription>Ping latency and router status · select a branch for details</CardDescription>
          </div>
          <Badge variant="secondary">{branches.length} branches</Badge>
        </CardHeader>
        <CardContent className="pt-3">
          <div className="grid max-h-[calc(100vh-30rem)] grid-cols-1 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2 xl:grid-cols-4">
            {loading && branches.length === 0
              ? Array.from({ length: 8 }).map((_, index) => <Skeleton key={index} className="h-[104px]" />)
              : branchRows.map((row) => (
                  <button
                    key={row.branch.id}
                    className="group flex flex-col gap-2 rounded-lg border border-border bg-gradient-to-br from-secondary/60 to-card p-3 text-left transition-all hover:border-primary/50 hover:shadow-md"
                  >
                    <div className="flex items-center gap-2">
                      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary/15 text-primary">
                        <IconBuildingWarehouse className="size-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold leading-tight">{row.branch.name}</p>
                        <p className="text-[10px] text-muted-foreground">
                          {row.devices.length} devices · {row.reachable} up
                        </p>
                      </div>
                      <Badge variant={row.latestLatency === null ? 'warning' : 'success'} className="shrink-0 px-1.5 text-[9px]">
                        {row.latestLatency === null ? 'no reply' : 'online'}
                      </Badge>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[10px]">
                      <div>
                        <p className="text-muted-foreground">Ping</p>
                        <p className="font-semibold">{row.latestLatency === null ? '—' : `${row.latestLatency} ms`}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">Avg</p>
                        <p className="font-semibold">{row.averageLatency === null ? '—' : `${row.averageLatency} ms`}</p>
                      </div>
                    </div>

                    <div className="mt-auto h-6">
                      {row.latency.length > 1 ? (
                        <Chart data={row.latency} />
                      ) : (
                        <span className="text-[10px] text-muted-foreground">Awaiting samples</span>
                      )}
                    </div>
                  </button>
                ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

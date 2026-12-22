import { useEffect, useMemo, useState } from 'react';
import { IconActivity, IconAlertTriangle, IconBuildingWarehouse, IconCircleCheck, IconRefresh } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { api, type DashboardPayload } from '@/lib/api';
import { useConsole } from '@/state/use-console';
import { cn } from '@/lib/utils';
import { CalendarWidget } from '@/views/calendar-widget';

type BranchStatus = {
  id: string;
  name: string;
  routerIp: string;
  result: 'reachable' | 'unreachable' | 'error' | 'unknown';
  latency: number | null;
};

const tehranClock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const tehranDate = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
  timeZone: 'Asia/Tehran', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
});

function AnalogClock({ now }: { now: Date }) {
  const values = Object.fromEntries(tehranClock.formatToParts(now).filter((part) => part.type !== 'literal').map((part) => [part.type, Number(part.value)]));
  const hour = values.hour ?? 0;
  const minute = values.minute ?? 0;
  const second = values.second ?? 0;
  const hourAngle = ((hour % 12) * 30) + (minute * 0.5);
  const minuteAngle = (minute * 6) + (second * 0.1);
  const secondAngle = second * 6;

  return (
    <Card className="dashboard-clock-card h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Tehran time</CardTitle>
        <CardDescription>Live local time · Asia/Tehran</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-center gap-3 pb-4">
        <div className="analog-clock relative aspect-square w-[min(100%,13rem)] rounded-full border border-primary/30 bg-gradient-to-br from-card to-secondary/70 shadow-inner">
          {Array.from({ length: 12 }, (_, index) => (
            <span key={index} className="absolute left-1/2 top-1/2 h-1 w-px rounded-full bg-muted-foreground/70"
              style={{ transform: `translate(-50%, -50%) rotate(${index * 30}deg) translateY(-5.5rem)` }} />
          ))}
          <span className="absolute inset-[13%] rounded-full border border-border/60" />
          <span className="absolute bottom-1/2 left-1/2 h-[25%] w-[4px] rounded-full bg-foreground"
            style={{ transform: `translateX(-50%) rotate(${hourAngle}deg)`, transformOrigin: 'bottom center' }} />
          <span className="absolute bottom-1/2 left-1/2 h-[37%] w-[3px] rounded-full bg-primary"
            style={{ transform: `translateX(-50%) rotate(${minuteAngle}deg)`, transformOrigin: 'bottom center' }} />
          <span className="absolute bottom-1/2 left-1/2 h-[40%] w-px rounded-full bg-destructive"
            style={{ transform: `translateX(-50%) rotate(${secondAngle}deg)`, transformOrigin: 'bottom center' }} />
          <span className="absolute left-1/2 top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-primary shadow" />
        </div>
        <div className="text-center">
          <p className="font-mono text-2xl font-bold tracking-[0.12em] tabular-nums">
            {tehranClock.format(now)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground" dir="rtl">{tehranDate.format(now)}</p>
        </div>
      </CardContent>
    </Card>
  );
}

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
      setError(cause instanceof Error ? cause.message : 'Branch connectivity could not be refreshed.');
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

  const branchRows = useMemo<BranchStatus[]>(() => branches.map((branch) => {
    const router = devices.find((device) => device.branch === branch.name && device.type.toLowerCase() === 'router');
    const check = router ? dashboard?.latest.find((item) => item.device_id === router.id) : undefined;
    const history = router ? dashboard?.routerHistory[router.id] ?? [] : [];
    const latestSample = history.length ? history[history.length - 1] : undefined;
    const result = check?.result ?? (latestSample?.latency_ms != null ? 'reachable' : 'unknown');
    return {
      id: branch.id,
      name: branch.name,
      routerIp: router?.ip ?? '',
      result,
      latency: check?.latency_ms ?? latestSample?.latency_ms ?? null,
    };
  }), [branches, devices, dashboard]);

  const counts = {
    online: branchRows.filter((branch) => branch.result === 'reachable').length,
    offline: branchRows.filter((branch) => branch.result === 'unreachable').length,
    unknown: branchRows.filter((branch) => branch.result === 'unknown' || branch.result === 'error').length,
  };

  const runCheck = async () => {
    if (running) return;
    setRunning(true);
    try {
      const routerIds = devices
        .filter((device) => device.type.toLowerCase() === 'router' && device.ip.trim())
        .map((device) => device.id);
      let checked = 0;
      for (let index = 0; index < routerIds.length; index += 25) {
        checked += (await api.monitoring.check(routerIds.slice(index, index + 25))).checked;
      }
      notify(`Branch router check completed for ${checked} router(s).`);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Branch connectivity check failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="dashboard-layout flex flex-col gap-3">
      <div className="dashboard-toolbar flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3 text-xs" role="status" aria-live="polite">
          <span className={cn('size-2 shrink-0 rounded-full', dashboard && !error ? 'bg-success' : error ? 'bg-warning' : 'animate-pulse bg-info')} />
          <span className="font-semibold text-foreground">{dashboard ? (error ? 'Data delayed' : 'Live') : loading ? 'Connecting' : 'Unavailable'}</span>
          <span className="text-muted-foreground">Branch connectivity · router ICMP only</span>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={refreshing || loading}>
            <IconRefresh className={cn('size-4', refreshing && 'animate-spin')} /> Refresh
          </Button>
          <Button size="sm" onClick={() => void runCheck()} disabled={running || loading}>
            <IconActivity className="size-4" /> {running ? 'Checking…' : 'Check branches'}
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning" role="alert">
          <IconAlertTriangle className="size-4 shrink-0" /> {error}
          <button className="ml-auto font-semibold underline" onClick={() => void load()}>Retry</button>
        </div>
      )}

      <div className="grid grid-cols-3 gap-2">
        <Card><CardContent className="flex items-center gap-2 p-2.5">
          <IconCircleCheck className="size-4 text-success" />
          <div><p className="text-lg font-bold leading-none tabular-nums">{counts.online}</p><p className="mt-1 text-[10px] text-muted-foreground">Online branches</p></div>
        </CardContent></Card>
        <Card><CardContent className="flex items-center gap-2 p-2.5">
          <IconAlertTriangle className="size-4 text-destructive" />
          <div><p className="text-lg font-bold leading-none tabular-nums">{counts.offline}</p><p className="mt-1 text-[10px] text-muted-foreground">Offline branches</p></div>
        </CardContent></Card>
        <Card><CardContent className="flex items-center gap-2 p-2.5">
          <IconBuildingWarehouse className="size-4 text-muted-foreground" />
          <div><p className="text-lg font-bold leading-none tabular-nums">{counts.unknown}</p><p className="mt-1 text-[10px] text-muted-foreground">Not checked / error</p></div>
        </CardContent></Card>
      </div>

      <div className="dashboard-overview-grid grid gap-3 lg:grid-cols-[minmax(0,1.8fr)_minmax(230px,0.8fr)]">
        <CalendarWidget />
        <AnalogClock now={clock} />
      </div>

      <Card className="dashboard-panel">
        <CardHeader className="dashboard-panel-header">
          <div>
            <CardTitle className="flex items-center gap-1.5"><IconBuildingWarehouse className="size-4 text-primary" /> Branch connectivity</CardTitle>
            <CardDescription>Only branch routers are checked from the dashboard. Device-level monitoring is available in Monitoring.</CardDescription>
          </div>
          <Badge variant="secondary">{branches.length} branches</Badge>
        </CardHeader>
        <CardContent className="pt-2">
          <div className="dashboard-branch-grid grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {loading && branches.length === 0
              ? Array.from({ length: 8 }).map((_, index) => <Skeleton key={index} className="h-20" />)
              : branchRows.map((branch) => (
                <button key={branch.id} onClick={() => navigate({ page: 'Branch', branchId: branch.id })}
                  className="dashboard-branch-card flex min-w-0 items-center gap-2 rounded-lg border border-border bg-gradient-to-br from-secondary/60 to-card p-3 text-left transition-all hover:border-primary/50 hover:shadow-md">
                  <span className={cn('size-2.5 shrink-0 rounded-full', branch.result === 'reachable' ? 'bg-success' : branch.result === 'unreachable' ? 'bg-destructive' : 'bg-muted-foreground')} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold">{branch.name}</span>
                    <span className="mt-1 block truncate text-[10px] text-muted-foreground">{branch.routerIp || 'Router not configured'}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <Badge variant={branch.result === 'reachable' ? 'success' : branch.result === 'unreachable' ? 'error' : 'secondary'}>
                      {branch.result === 'reachable' ? 'Online' : branch.result === 'unreachable' ? 'Offline' : 'Unknown'}
                    </Badge>
                    <span className="mt-1 block text-[10px] text-muted-foreground">{branch.latency == null ? '—' : `${branch.latency} ms`}</span>
                  </span>
                </button>
              ))}
            {!loading && branchRows.length === 0 && (
              <div className="col-span-full rounded-lg border border-dashed border-border p-6 text-center">
                <p className="text-sm font-semibold">No branches registered</p>
                <Button size="sm" className="mt-2" onClick={() => navigate({ page: 'BranchEditor' })}>Add branch</Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

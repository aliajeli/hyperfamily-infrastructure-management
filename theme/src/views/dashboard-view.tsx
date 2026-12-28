import { useEffect, useMemo, useState } from 'react';
import { IconActivity, IconAlertTriangle, IconBuildingWarehouse, IconCircleCheck, IconRefresh } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { api, type DashboardPayload } from '@/lib/api';
import { useConsole } from '@/state/use-console';
import { cn } from '@/lib/utils';
import { PageActions } from '@/components/layout/page-frame';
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
        <div className="dashboard-analog-shell">
          <svg viewBox="0 0 240 240" className="h-full w-full overflow-visible" role="img" aria-label="Analog clock showing Tehran local time">
            <defs>
              <linearGradient id="hf-clock-face" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="var(--card)" />
                <stop offset="100%" stopColor="var(--secondary)" />
              </linearGradient>
              <linearGradient id="hf-clock-bezel" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.8" />
                <stop offset="55%" stopColor="var(--border)" />
                <stop offset="100%" stopColor="var(--primary)" stopOpacity="0.35" />
              </linearGradient>
              <filter id="hf-clock-shadow" x="-30%" y="-30%" width="160%" height="160%">
                <feDropShadow dx="0" dy="7" stdDeviation="7" floodColor="#000000" floodOpacity="0.22" />
              </filter>
            </defs>
            <circle cx="120" cy="120" r="115" fill="url(#hf-clock-face)" stroke="url(#hf-clock-bezel)" strokeWidth="3" filter="url(#hf-clock-shadow)" />
            <circle cx="120" cy="120" r="104" fill="none" stroke="currentColor" strokeOpacity="0.12" strokeWidth="1" />
            {Array.from({ length: 60 }, (_, index) => {
              const major = index % 5 === 0;
              return (
                <line key={index} x1="120" y1={major ? 19 : 23} x2="120" y2={major ? 34 : 28}
                  transform={`rotate(${index * 6} 120 120)`}
                  stroke={major ? 'var(--primary)' : 'currentColor'}
                  strokeOpacity={major ? 0.95 : 0.35}
                  strokeWidth={major ? 2.8 : 1.15}
                  strokeLinecap="round" />
              );
            })}
            <g fill="currentColor" fontFamily="DM Sans, sans-serif" fontSize="13" fontWeight="700" textAnchor="middle" dominantBaseline="middle">
              <text x="120" y="52">12</text>
              <text x="188" y="121">3</text>
              <text x="120" y="190">6</text>
              <text x="52" y="121">9</text>
            </g>
            <circle cx="120" cy="120" r="72" fill="none" stroke="currentColor" strokeOpacity="0.07" strokeWidth="1" />
            <line x1="120" y1="126" x2="120" y2="77" transform={`rotate(${hourAngle} 120 120)`} stroke="currentColor" strokeWidth="7" strokeLinecap="round" />
            <line x1="120" y1="132" x2="120" y2="53" transform={`rotate(${minuteAngle} 120 120)`} stroke="var(--primary)" strokeWidth="4.5" strokeLinecap="round" />
            <line x1="120" y1="145" x2="120" y2="42" transform={`rotate(${secondAngle} 120 120)`} stroke="var(--destructive)" strokeWidth="1.7" strokeLinecap="round" />
            <circle cx="120" cy="120" r="8" fill="var(--card)" stroke="var(--primary)" strokeWidth="3" />
            <circle cx="120" cy="120" r="2.5" fill="var(--primary)" />
          </svg>
        </div>
        <div className="dashboard-digital-time w-full max-w-[19rem] rounded-xl border border-primary/20 px-3 py-3 text-center">
          <div className="mb-1 flex items-center justify-center gap-2 text-[9px] font-semibold uppercase tracking-[0.24em] text-muted-foreground">
            <span className="size-1.5 rounded-full bg-success shadow-[0_0_8px_var(--success)]" />
            Tehran · Iran
          </div>
          <p className="dashboard-digital-time-value font-mono font-bold tabular-nums text-foreground">
            {tehranClock.format(now)}
          </p>
          <p className="dashboard-digital-date mt-2 text-muted-foreground" lang="fa" dir="rtl">
            {tehranDate.format(now)}
          </p>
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
    error: branchRows.filter((branch) => branch.result === 'unknown' || branch.result === 'error').length,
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
      <PageActions>
        <div className="dashboard-header-actions flex w-full min-w-0 flex-wrap items-center justify-end gap-2">
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5" role="status" aria-live="polite">
            <span className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border/80 bg-background/45 px-2.5 text-[10px] font-semibold text-muted-foreground">
              <span className={cn('size-1.5 rounded-full', dashboard && !error ? 'bg-success' : error ? 'bg-warning' : 'animate-pulse bg-info')} />
              {dashboard ? (error ? 'Delayed' : 'Live') : loading ? 'Connecting' : 'Unavailable'}
            </span>
            <span title="Reachable branch routers" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-success/25 bg-success/5 px-2.5 text-[10px]">
              <IconCircleCheck className="size-3.5 text-success" />
              <strong className="font-semibold tabular-nums text-foreground">{counts.online}</strong>
              <span className="text-muted-foreground">Online</span>
            </span>
            <span title="Unreachable branch routers" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-destructive/25 bg-destructive/5 px-2.5 text-[10px]">
              <IconAlertTriangle className="size-3.5 text-destructive" />
              <strong className="font-semibold tabular-nums text-foreground">{counts.offline}</strong>
              <span className="text-muted-foreground">Offline</span>
            </span>
            <span title="Branches not checked yet or with a probe error" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-warning/25 bg-warning/5 px-2.5 text-[10px]">
              <IconAlertTriangle className="size-3.5 text-warning" />
              <strong className="font-semibold tabular-nums text-foreground">{counts.error}</strong>
              <span className="text-muted-foreground">Error</span>
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button variant="outline" size="sm" onClick={() => void load()} disabled={refreshing || loading}>
              <IconRefresh className={cn('size-4', refreshing && 'animate-spin')} /> Refresh
            </Button>
            <Button size="sm" onClick={() => void runCheck()} disabled={running || loading}>
              <IconActivity className="size-4" /> {running ? 'Checking…' : 'Check branches'}
            </Button>
          </div>
        </div>
      </PageActions>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning" role="alert">
          <IconAlertTriangle className="size-4 shrink-0" /> {error}
          <button className="ml-auto font-semibold underline" onClick={() => void load()}>Retry</button>
        </div>
      )}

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
                <button key={branch.id} onClick={() => navigate({ page: 'Branch', branchId: branch.id, from: 'Dashboard' })}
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

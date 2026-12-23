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
      <CardHeader className="dashboard-clock-header shrink-0">
        <div><CardTitle className="text-sm">Tehran time</CardTitle><CardDescription>Live local time · Asia/Tehran</CardDescription></div>
      </CardHeader>
      <CardContent className="dashboard-clock-content flex min-h-0 flex-1 items-center justify-around gap-3 p-3">
        <div className="dashboard-analog-shell shrink-0">
          <svg viewBox="0 0 240 240" className="h-full w-full overflow-visible" role="img" aria-label="Analog clock showing Tehran local time">
            <defs>
              <linearGradient id="hf-clock-face" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="var(--card)" /><stop offset="100%" stopColor="var(--secondary)" />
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
              return <line key={index} x1="120" y1={major ? 19 : 23} x2="120" y2={major ? 34 : 28} transform={`rotate(${index * 6} 120 120)`} stroke={major ? 'var(--primary)' : 'currentColor'} strokeOpacity={major ? 0.95 : 0.35} strokeWidth={major ? 2.8 : 1.15} strokeLinecap="round" />;
            })}
            <g fill="currentColor" fontFamily="DM Sans, sans-serif" fontSize="13" fontWeight="700" textAnchor="middle" dominantBaseline="middle">
              <text x="120" y="52">12</text><text x="188" y="121">3</text><text x="120" y="190">6</text><text x="52" y="121">9</text>
            </g>
            <circle cx="120" cy="120" r="72" fill="none" stroke="currentColor" strokeOpacity="0.07" strokeWidth="1" />
            <line x1="120" y1="126" x2="120" y2="77" transform={`rotate(${hourAngle} 120 120)`} stroke="currentColor" strokeWidth="7" strokeLinecap="round" />
            <line x1="120" y1="132" x2="120" y2="53" transform={`rotate(${minuteAngle} 120 120)`} stroke="var(--primary)" strokeWidth="4.5" strokeLinecap="round" />
            <line x1="120" y1="145" x2="120" y2="42" transform={`rotate(${secondAngle} 120 120)`} stroke="var(--destructive)" strokeWidth="1.7" strokeLinecap="round" />
            <circle cx="120" cy="120" r="8" fill="var(--card)" stroke="var(--primary)" strokeWidth="3" /><circle cx="120" cy="120" r="2.5" fill="var(--primary)" />
          </svg>
        </div>
        <div className="dashboard-digital-time dashboard-clock-digital min-w-0 flex-1 rounded-xl border border-primary/20 px-2 py-2 text-center">
          <div className="mb-1 flex items-center justify-center gap-1.5 text-[9px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            <span className="size-1.5 rounded-full bg-success shadow-[0_0_8px_var(--success)]" /> Tehran · Iran
          </div>
          <p className="dashboard-digital-time-value font-mono font-bold tabular-nums text-foreground">{tehranClock.format(now)}</p>
          <p className="dashboard-digital-date mt-1 text-muted-foreground" lang="fa" dir="rtl">{tehranDate.format(now)}</p>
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
    <div className="dashboard-layout flex min-h-0 flex-col gap-2">
      <div className="dashboard-toolbar flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[11px]" role="status" aria-live="polite">
          <span className={cn('size-2 shrink-0 rounded-full', dashboard && !error ? 'bg-success' : error ? 'bg-warning' : 'animate-pulse bg-info')} />
          <span className="font-semibold text-foreground">{dashboard ? (error ? 'Data delayed' : 'Live') : loading ? 'Connecting' : 'Unavailable'}</span>
          <span className="text-muted-foreground">Branch routers · ICMP monitoring</span>
          <Badge variant="success">{counts.online} online</Badge><Badge variant="error">{counts.offline} offline</Badge><Badge variant="secondary">{counts.unknown} not checked</Badge>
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

      {error && (
        <div className="flex shrink-0 items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-1.5 text-[11px] text-warning" role="alert">
          <IconAlertTriangle className="size-4 shrink-0" /><span className="min-w-0 flex-1 truncate">{error}</span>
          <button className="font-semibold underline" onClick={() => void load()}>Retry</button>
        </div>
      )}

      <div className="dashboard-main grid min-h-0 flex-1 gap-2">
        <Card className="dashboard-panel dashboard-branches-panel flex min-h-0 flex-col">
          <CardHeader className="dashboard-panel-header shrink-0 items-center">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-1.5"><IconBuildingWarehouse className="size-4 text-primary" /> Branch connectivity</CardTitle>
              <CardDescription>Branch router status and latest ping. Select a branch to open its details.</CardDescription>
            </div>
            <Badge variant="secondary" className="shrink-0">{branches.length} branches</Badge>
          </CardHeader>
          <CardContent className="dashboard-branches-content min-h-0 flex-1 overflow-hidden p-2">
            <div className="dashboard-branch-grid grid h-full gap-1.5">
              {loading && branches.length === 0
                ? Array.from({ length: 12 }).map((_, index) => <Skeleton key={index} className="h-full min-h-6" />)
                : branchRows.map((branch) => (
                  <button
                    key={branch.id}
                    onClick={() => navigate({ page: 'Branch', branchId: branch.id, from: 'Dashboard' })}
                    className="dashboard-branch-card flex min-w-0 flex-col justify-center rounded-md border border-border bg-gradient-to-br from-secondary/60 to-card px-2 py-1 text-left transition-all hover:border-primary/50 hover:shadow-sm"
                  >
                    <span className="flex min-w-0 items-center justify-between gap-1">
                      <span className="min-w-0 truncate text-[10px] font-semibold">{branch.name}</span>
                      <span
                        title={branch.result === 'reachable' ? 'Online' : branch.result === 'unreachable' ? 'Offline' : 'Unknown'}
                        aria-label={branch.result === 'reachable' ? 'Online' : branch.result === 'unreachable' ? 'Offline' : 'Unknown'}
                        className={cn('size-1.5 shrink-0 rounded-full', branch.result === 'reachable' ? 'bg-success' : branch.result === 'unreachable' ? 'bg-destructive' : 'bg-muted-foreground')}
                      />
                    </span>
                    <span className="flex min-w-0 items-center justify-between gap-1 text-[9px] leading-tight text-muted-foreground">
                      <span className="min-w-0 truncate">{branch.routerIp || 'No router'}</span>
                      <span className="shrink-0 tabular-nums">{branch.latency == null ? '—' : `${branch.latency} ms`}</span>
                    </span>
                  </button>
                ))}
              {!loading && branchRows.length === 0 && (
                <div className="col-span-full flex flex-col items-center justify-center rounded-lg border border-dashed border-border p-4 text-center">
                  <p className="text-xs font-semibold">No branches registered</p>
                  <Button size="sm" className="mt-2" onClick={() => navigate({ page: 'BranchEditor' })}>Add branch</Button>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
        <div className="dashboard-bottom-grid grid min-h-0 gap-2">
          <div className="dashboard-bottom-calendar min-h-0 min-w-0"><CalendarWidget /></div>
          <div className="dashboard-bottom-clock min-h-0 min-w-0"><AnalogClock now={clock} /></div>
        </div>
      </div>
    </div>
  );
}

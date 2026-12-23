import { useEffect, useMemo, useState } from 'react';
import { IconActivity, IconBuildingWarehouse, IconRefresh } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Chart } from '@/components/chart';
import { api, type DashboardPayload, type LatestCheck } from '@/lib/api';
import { useConsole } from '@/state/use-console';

/**
 * Device-level probe results and per-branch router history. Dashboard is
 * intentionally limited to branch-router reachability; detailed ping history
 * and device drill-down live here.
 */
export function MonitoringView() {
  const { branches, devices, notify, navigate } = useConsole();
  const [checks, setChecks] = useState<LatestCheck[]>([]);
  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const loadChecks = async () => {
    setRefreshing(true);
    setError('');
    try {
      const [latest, summary] = await Promise.all([api.monitoring.latest(), api.monitoring.dashboard()]);
      setChecks(latest);
      setDashboard(summary);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Monitoring data could not be loaded.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => { void loadChecks(); }, []);

  const branchRows = useMemo(() => branches.map((branch) => {
    const router = devices.find((device) => device.branch === branch.name && device.type.toLowerCase() === 'router');
    const history = router ? dashboard?.routerHistory[router.id] ?? [] : [];
    const latency = history.map((sample) => sample.latency_ms).filter((value): value is number => value !== null);
    const latest = router ? checks.find((check) => check.device_id === router.id) : undefined;
    return {
      id: branch.id,
      name: branch.name,
      routerIp: router?.ip ?? '',
      latest: latest?.latency_ms ?? (latency.length ? latency[latency.length - 1] : null),
      result: latest?.result ?? (latency.length ? 'reachable' : 'unknown'),
      latency,
    };
  }), [branches, devices, checks, dashboard]);

  const runCheck = async () => {
    setBusy(true);
    setError('');
    try {
      const ids = devices.filter((device) => device.ip.trim()).map((device) => device.id);
      let checked = 0;
      for (let index = 0; index < ids.length; index += 25) checked += (await api.monitoring.check(ids.slice(index, index + 25))).checked;
      await loadChecks();
      notify(`ICMP check completed for ${checked} device(s).`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The ICMP check failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Device-level ICMP monitoring, router latency history and branch drill-down. Probe cadence and retention are configured in{' '}
          <button className="font-semibold text-primary underline" onClick={() => navigate({ page: 'Settings' })}>Settings → Monitoring</button>.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadChecks()} disabled={refreshing || loading} aria-busy={refreshing}>
            <IconRefresh className={cn('size-4', refreshing && 'animate-spin')} /> {refreshing ? 'Reloading…' : 'Reload'}
          </Button>
          <Button size="sm" onClick={() => void runCheck()} disabled={busy}><IconActivity className="size-4" /> {busy ? 'Working…' : 'Run all-device check'}</Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
          <span className="min-w-0 flex-1">{error}</span>
          <Button size="xs" variant="outline" onClick={() => void loadChecks()} disabled={refreshing}>Retry</Button>
        </div>
      )}

      <Card>
        <CardHeader className="dashboard-panel-header">
          <div><CardTitle className="flex items-center gap-1.5"><IconBuildingWarehouse className="size-4 text-primary" /> Branch ping history</CardTitle>
            <CardDescription>Router latency samples. Select a branch to open its devices and details.</CardDescription></div>
          <Badge variant="secondary">{branchRows.length} branches</Badge>
        </CardHeader>
        <CardContent className="pt-2">
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {branchRows.map((branch) => (
              <button key={branch.id} onClick={() => navigate({ page: 'Branch', branchId: branch.id, from: 'Monitoring' })}
                className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-secondary/30 p-3 text-left transition-colors hover:border-primary/50 hover:bg-accent/50">
                <span className="flex min-w-0 items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold">{branch.name}</span>
                  <Badge variant={branch.result === 'reachable' ? 'success' : branch.result === 'unreachable' ? 'error' : 'secondary'}>
                    {branch.result === 'reachable' ? 'Online' : branch.result === 'unreachable' ? 'Offline' : 'No data'}
                  </Badge>
                </span>
                <span className="text-[10px] text-muted-foreground">{branch.routerIp || 'Router not configured'} · {branch.latest == null ? '—' : `${branch.latest} ms`}</span>
                <span className="h-12 w-full">{branch.latency.length > 1 ? <Chart data={branch.latency} /> : <span className="text-[10px] text-muted-foreground">Awaiting ping samples</span>}</span>
                <span className="text-[10px] font-semibold text-primary">Open branch devices →</span>
              </button>
            ))}
            {!loading && branchRows.length === 0 && <p className="col-span-full rounded-lg border border-dashed border-border p-5 text-center text-xs text-muted-foreground">No branches registered.</p>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><div><CardTitle>Latest probe results</CardTitle><CardDescription>{checks.length} devices with a stored result</CardDescription></div></CardHeader>
        <CardContent className="px-2 pb-2 pt-3" aria-busy={loading || refreshing}>
          <div className="max-h-[60vh] w-full overflow-auto">
            <Table>
              <THead><TR><TH>Device</TH><TH>Branch</TH><TH>IP</TH><TH>Result</TH><TH>Latency</TH><TH>Checked</TH></TR></THead>
              <TBody>
                {checks.map((check) => (
                  <TR key={check.device_id}>
                    <TD className="text-xs font-semibold">{check.device_name}</TD>
                    <TD className="text-xs text-muted-foreground">{check.branch_name}</TD>
                    <TD><code className="rounded bg-secondary px-1.5 py-0.5 text-[10px]">{check.management_ip}</code></TD>
                    <TD><Badge variant={check.result === 'reachable' ? 'success' : check.result === 'error' ? 'error' : 'warning'}>{check.result}</Badge></TD>
                    <TD className="text-xs">{check.latency_ms === null ? '—' : `${check.latency_ms} ms`}</TD>
                    <TD className="text-[10px] text-muted-foreground">{new Date(check.checked_at).toLocaleString()}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            {loading && <p role="status" className="p-6 text-center text-xs text-muted-foreground">Loading probe results…</p>}
            {!loading && !error && checks.length === 0 && <p className="p-6 text-center text-xs text-muted-foreground">No probe results stored yet.</p>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

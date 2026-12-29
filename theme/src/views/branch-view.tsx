import { useEffect, useMemo, useState } from 'react';
import {
  IconActivity,
  IconArrowLeft,
  IconDeviceDesktop,
  IconNetwork,
  IconPencil,
  IconPhone,
  IconTrash,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Chart } from '@/components/chart';
import { api, deviceTypeLabel, launchWinboxDevice, type HistorySample } from '@/lib/api';
import { statusVariant } from '@/lib/status';
import { useConsole } from '@/state/use-console';
import { cn } from '@/lib/utils';
import { PageActions } from '@/components/layout/page-frame';

const LATENCY_DAYS = 1;

function branchLinkHref(value: string): string {
  const raw = value.trim();
  if (!raw) return '';
  let candidate = raw;
  if (!candidate.startsWith('http://') && !candidate.startsWith('https://')) {
    while (candidate.startsWith('/')) candidate = candidate.slice(1);
    candidate = 'http://' + candidate;
  }
  try {
    const url = new URL(candidate);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname ? url.href : '';
  } catch {
    return '';
  }
}

export function BranchView({ branchId, tab, returnTo = 'Branches' }: { branchId: string; tab?: string; returnTo?: 'Branches' | 'Monitoring' | 'Dashboard' }) {
  const { branches, devices, navigate, deleteBranch } = useConsole();
  const [history, setHistory] = useState<HistorySample[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [checking, setChecking] = useState(false);
  const [activeTab, setActiveTab] = useState(tab ?? 'overview');

  const branch = branches.find((item) => item.id === branchId);
  const branchDevices = useMemo(() => devices.filter((device) => device.branch === branch?.name), [devices, branch]);
  const router = branchDevices.find((device) => device.type.toLowerCase() === 'router');
  const contacts = branchDevices.filter((device) => ['checkout', 'pos', 'client'].includes(device.type.toLowerCase()));

  useEffect(() => {
    if (!router) {
      setHistory([]);
      setHistoryError('');
      setHistoryLoading(false);
      return;
    }
    let cancelled = false;
    setHistoryLoading(true);
    setHistoryError('');
    api.monitoring.history(router.id, LATENCY_DAYS)
      .then((rows) => {
        if (!cancelled) setHistory(rows);
      })
      .catch((cause) => {
        if (!cancelled) {
          setHistory([]);
          setHistoryError(cause instanceof Error ? cause.message : 'Router history could not be loaded.');
        }
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  if (!branch) {
    return (
      <Card>
        <CardContent className="space-y-2 p-6 text-center text-sm">
          <p className="font-semibold">This branch is no longer registered.</p>
          <Button size="sm" onClick={() => navigate({ page: returnTo })}>Back</Button>
        </CardContent>
      </Card>
    );
  }

  const latency = history.map((sample) => sample.latency_ms).filter((value): value is number => value !== null);
  const latest = history.length ? history[history.length - 1]?.latency_ms ?? null : null;
  const average = latency.length ? Math.round(latency.reduce((sum, value) => sum + value, 0) / latency.length) : null;
  const peak = latency.length ? Math.max(...latency) : null;
  const gaps = history.filter((sample) => sample.latency_ms === null).length;

  const runCheck = async () => {
    setChecking(true);
    setHistoryError('');
    try {
      const ids = branchDevices.filter((device) => device.ip.trim()).map((device) => device.id);
      if (ids.length && router) {
        await api.monitoring.check(ids);
        setHistory(await api.monitoring.history(router.id, LATENCY_DAYS));
      }
    } catch (cause) {
      setHistoryError(cause instanceof Error ? cause.message : 'The branch connectivity check failed.');
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <PageActions><div className="flex flex-wrap items-center justify-end gap-2"><Button variant="ghost" size="iconSm" onClick={() => navigate({ page: returnTo })} aria-label="Back"><IconArrowLeft className="size-4"/></Button><Badge variant="outline">{branchDevices.length} devices</Badge>
          <Button variant="outline" size="sm" onClick={() => void runCheck()} disabled={checking}>
            <IconActivity className="size-4" /> {checking ? 'Checking…' : 'Run ICMP check'}
          </Button>
          {router && (
            <Button variant="outline" size="sm" onClick={() => launchWinboxDevice(router.id)}>
              Open Router
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => navigate({ page: 'BranchEditor', branchId: branch.id })}><IconPencil className="size-4" /> Edit</Button>
          <Button variant="destructive" size="sm" onClick={() => void deleteBranch(branch)}><IconTrash className="size-4"/> Delete</Button>
        </div></PageActions>

      {historyError && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
          <span className="min-w-0 flex-1">{historyError}</span>
          <Button size="xs" variant="outline" onClick={() => void runCheck()} disabled={checking}>Retry</Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: 'Ping', value: latest === null ? '—' : `${latest} ms` },
          { label: 'Average', value: average === null ? '—' : `${average} ms` },
          { label: 'Peak', value: peak === null ? '—' : `${peak} ms` },
          { label: 'No reply', value: gaps },
        ].map((kpi) => (
          <Card key={kpi.label}>
            <CardContent className="p-3">
              <p className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{kpi.label}</p>
              <p className="text-lg font-bold">{kpi.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="equipment">Equipment</TabsTrigger>
          <TabsTrigger value="history">Ping history</TabsTrigger>
          <TabsTrigger value="contacts">Contacts</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-3">
          <div className="grid gap-3 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <div><CardTitle>Router latency</CardTitle><CardDescription>Measured ICMP round-trip, last {LATENCY_DAYS} day</CardDescription></div>
                <Badge variant="secondary">{latency.length} samples</Badge>
              </CardHeader>
              <CardContent className="pt-2">
                {latency.length > 1
                  ? <div className="h-40"><Chart data={latency} /></div>
                  : <p className="py-10 text-center text-xs text-muted-foreground">Not enough samples yet. Run a check to start the series.</p>}
              </CardContent>
            </Card>
            <Card>
              <CardHeader><div><CardTitle>Contact details</CardTitle><CardDescription>Branch management and escalation</CardDescription></div></CardHeader>
              <CardContent className="space-y-2 pt-3 text-xs">
                {[
                  { label: 'Manager', value: branch.manager, phone: branch.managerPhone },
                  { label: 'Deputy', value: branch.deputy, phone: branch.deputyPhone },
                ].map((row) => (
                  <div key={row.label} className="flex items-center justify-between rounded-md border border-border/70 bg-secondary/40 px-2.5 py-2">
                    <div>
                      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{row.label}</p>
                      <p className="font-semibold">{row.value || '—'}</p>
                    </div>
                    <span className="flex items-center gap-1 text-[11px] text-muted-foreground"><IconPhone className="size-3.5" />{row.phone || '—'}</span>
                  </div>
                ))}
                <div className="rounded-md border border-border/70 bg-secondary/40 px-2.5 py-2">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Links</p>
                  <div className="mt-1 space-y-1">
                    {branch.links.filter(Boolean).length === 0 && <p className="text-[11px] text-muted-foreground">No links recorded.</p>}
                    {branch.links.filter(Boolean).map((link) => (
                      {branchLinkHref(link) ? (
                        <a key={link} href={branchLinkHref(link)} target="_blank" rel="noopener noreferrer" className="block truncate text-[11px] text-primary underline decoration-dotted underline-offset-2 hover:decoration-solid" title={'Open ' + link}>
                          {link}
                        </a>
                      ) : (
                        <p key={link} className="truncate text-[11px] text-muted-foreground" title={link}>{link}</p>
                      )}
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="equipment" className="mt-3">
          <Card>
            <CardHeader><div><CardTitle>Assigned equipment</CardTitle><CardDescription>Devices registered to this branch</CardDescription></div><Badge variant="secondary">{branchDevices.length}</Badge></CardHeader>
            <CardContent className="grid gap-2 pt-3 sm:grid-cols-2 xl:grid-cols-3">
              {branchDevices.map((device) => (
                <div key={device.id} className="flex items-center gap-2 rounded-lg border border-border bg-secondary/30 p-2.5">
                  <span className="grid size-7 place-items-center rounded-md bg-primary/15 text-primary"><IconDeviceDesktop className="size-4" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold">{device.name}</p>
                    <p className="text-[10px] text-muted-foreground">{deviceTypeLabel(device.type)} · {device.ip || 'no IP'}</p>
                  </div>
                  <Badge variant={statusVariant(device.status)}>{device.status}</Badge>
                </div>
              ))}
              {branchDevices.length === 0 && <p className="col-span-full py-6 text-center text-xs text-muted-foreground">No devices assigned yet.</p>}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="history" className="mt-3">
          <Card>
            <CardHeader><div><CardTitle>Ping history</CardTitle><CardDescription>Every stored router sample, newest last</CardDescription></div><Badge variant="secondary">{history.length}</Badge></CardHeader>
            <CardContent className="pt-3">
              <div className="max-h-64 space-y-1 overflow-y-auto pr-1 text-[11px]">
                {history.slice().reverse().map((sample, index) => (
                  <div key={index} className="flex items-center justify-between rounded border border-border/60 px-2 py-1">
                    <span className="text-muted-foreground">{new Date(sample.checked_at).toLocaleString()}</span>
                    <span className={cn('font-semibold', sample.latency_ms === null ? 'text-warning' : 'text-success')}>
                      {sample.latency_ms === null ? 'no reply' : `${sample.latency_ms} ms`}
                    </span>
                  </div>
                ))}
                {historyLoading && <p role="status" className="py-6 text-center text-muted-foreground">Loading router history…</p>}
                {!historyLoading && !historyError && history.length === 0 && <p className="py-6 text-center text-muted-foreground">No samples stored for this router.</p>}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="contacts" className="mt-3">
          <Card>
            <CardHeader><div><CardTitle>Checkout and client endpoints</CardTitle><CardDescription>Devices used by branch staff</CardDescription></div><Badge variant="secondary">{contacts.length}</Badge></CardHeader>
            <CardContent className="grid gap-2 pt-3 sm:grid-cols-2">
              {contacts.map((device) => (
                <div key={device.id} className="flex items-center gap-2 rounded-lg border border-border bg-secondary/30 p-2.5">
                  <span className="grid size-7 place-items-center rounded-md bg-info/10 text-info"><IconNetwork className="size-4" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold">{device.name}</p>
                    <p className="text-[10px] text-muted-foreground">{deviceTypeLabel(device.type)} · {device.ip || 'no IP'}</p>
                  </div>
                  <Badge variant={statusVariant(device.status)}>{device.status}</Badge>
                </div>
              ))}
              {contacts.length === 0 && <p className="col-span-full py-6 text-center text-xs text-muted-foreground">No checkout, POS or client devices registered.</p>}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

    </div>
  );
}

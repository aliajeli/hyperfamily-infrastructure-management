import { useEffect, useState } from 'react';
import { IconActivity, IconClock, IconDeviceWatch, IconRefresh, IconRouter } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, type LatestCheck, type Schedule } from '@/lib/api';
import { useConsole } from '@/state/use-console';

const RANGES = Array.from({ length: 60 }, (_, index) => index + 1);
const RETENTION = Array.from({ length: 30 }, (_, index) => index + 1);

/**
 * Monitoring settings and the latest probe results. Interval and retention
 * ranges are the product contract: devices 1-60 s, retention 1-30 days.
 */
export function MonitoringView() {
  const { schedule, routerSchedule, retentionDays, devices, notify, reload } = useConsole();
  const [checks, setChecks] = useState<LatestCheck[]>([]);
  const [busy, setBusy] = useState(false);
  const [localSchedule, setLocalSchedule] = useState<Schedule | null>(schedule);
  const [localRouter, setLocalRouter] = useState<Schedule | null>(routerSchedule);
  const [retention, setRetention] = useState(retentionDays);

  useEffect(() => {
    void api.monitoring.latest().then(setChecks).catch(() => setChecks([]));
  }, []);

  useEffect(() => {
    setLocalSchedule(schedule);
    setLocalRouter(routerSchedule);
    setRetention(retentionDays);
  }, [schedule, routerSchedule, retentionDays]);

  const save = async (which: 'router' | 'device', enabled: boolean, intervalSeconds: number) => {
    setBusy(true);
    try {
      if (which === 'router') setLocalRouter(await api.monitoring.updateRouterSchedule(enabled, intervalSeconds));
      else setLocalSchedule(await api.monitoring.updateSchedule(enabled, intervalSeconds));
      notify(which === 'router' ? 'Router monitoring policy saved.' : 'Device monitoring policy saved.');
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'Policy could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  const saveRetention = async (days: number) => {
    setBusy(true);
    try {
      const result = await api.monitoring.updateRetention(days);
      setRetention(result.days);
      notify(`Router history retention set to ${result.days} days.`);
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'Retention could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  const runCheck = async () => {
    setBusy(true);
    try {
      const ids = devices.filter((device) => device.ip.trim()).map((device) => device.id);
      let checked = 0;
      for (let index = 0; index < ids.length; index += 25) checked += (await api.monitoring.check(ids.slice(index, index + 25))).checked;
      setChecks(await api.monitoring.latest());
      notify(`ICMP check completed for ${checked} device(s).`);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'Check failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Probing runs inside the local Windows Service. Changing a cadence never triggers a probe on its own.</p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => void reload()}><IconRefresh className="size-4" /> Reload</Button>
          <Button size="sm" onClick={() => void runCheck()} disabled={busy}><IconActivity className="size-4" /> {busy ? 'Working…' : 'Run ICMP check'}</Button>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div><CardTitle className="flex items-center gap-1.5"><IconRouter className="size-4 text-cyan-300" /> Router checks</CardTitle><CardDescription>Continuous ping of branch routers</CardDescription></div>
            <Switch
              checked={localRouter?.enabled ?? false}
              disabled={busy}
              onCheckedChange={(checked) => void save('router', checked, localRouter?.intervalSeconds ?? 15)}
            />
          </CardHeader>
          <CardContent className="space-y-3 pt-3">
            <div className="space-y-1.5">
              <Label>Interval</Label>
              <Select value={String(localRouter?.intervalSeconds ?? 15)} onValueChange={(value) => void save('router', localRouter?.enabled ?? true, Number(value))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{RANGES.map((seconds) => <SelectItem key={seconds} value={String(seconds)}>{seconds} seconds</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">Allowed range 1–60 seconds per device class.</p>
            </div>
            <div className="rounded-md border border-border/70 bg-secondary/40 p-2 text-[11px]">
              <p className="text-muted-foreground">Last run: {localRouter?.lastRunAt ? new Date(localRouter.lastRunAt).toLocaleString() : '—'}</p>
              <p className="text-muted-foreground">Next run: {localRouter?.nextRunAt ? new Date(localRouter.nextRunAt).toLocaleString() : '—'}</p>
              {localRouter?.lastError && <p className="text-amber-300">{localRouter.lastError}</p>}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div><CardTitle className="flex items-center gap-1.5"><IconDeviceWatch className="size-4 text-indigo-300" /> Other devices</CardTitle><CardDescription>Switches, POS, clients and servers</CardDescription></div>
            <Switch
              checked={localSchedule?.enabled ?? false}
              disabled={busy}
              onCheckedChange={(checked) => void save('device', checked, localSchedule?.intervalSeconds ?? 30)}
            />
          </CardHeader>
          <CardContent className="space-y-3 pt-3">
            <div className="space-y-1.5">
              <Label>Interval</Label>
              <Select value={String(localSchedule?.intervalSeconds ?? 30)} onValueChange={(value) => void save('device', localSchedule?.enabled ?? true, Number(value))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{RANGES.map((seconds) => <SelectItem key={seconds} value={String(seconds)}>{seconds} seconds</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">Independent from the router cadence.</p>
            </div>
            <div className="rounded-md border border-border/70 bg-secondary/40 p-2 text-[11px]">
              <p className="text-muted-foreground">Last run: {localSchedule?.lastRunAt ? new Date(localSchedule.lastRunAt).toLocaleString() : '—'}</p>
              <p className="text-muted-foreground">Next run: {localSchedule?.nextRunAt ? new Date(localSchedule.nextRunAt).toLocaleString() : '—'}</p>
              {localSchedule?.lastError && <p className="text-amber-300">{localSchedule.lastError}</p>}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div><CardTitle className="flex items-center gap-1.5"><IconClock className="size-4 text-teal-300" /> Router history retention</CardTitle><CardDescription>How long stored ping samples are kept</CardDescription></div>
          <Badge variant="secondary">{retention} days</Badge>
        </CardHeader>
        <CardContent className="pt-3">
          <Select value={String(retention)} onValueChange={(value) => void saveRetention(Number(value))}>
            <SelectTrigger className="w-52"><SelectValue /></SelectTrigger>
            <SelectContent>{RETENTION.map((days) => <SelectItem key={days} value={String(days)}>{days} days</SelectItem>)}</SelectContent>
          </Select>
          <p className="mt-2 text-[11px] text-muted-foreground">Allowed range 1–30 days. Older samples are pruned by the service.</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><div><CardTitle>Latest probe results</CardTitle><CardDescription>{checks.length} devices with a stored result</CardDescription></div></CardHeader>
        <CardContent className="px-2 pb-2 pt-3">
          <div className="max-h-72 overflow-auto">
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
            {checks.length === 0 && <p className="p-6 text-center text-xs text-muted-foreground">No probe results stored yet.</p>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

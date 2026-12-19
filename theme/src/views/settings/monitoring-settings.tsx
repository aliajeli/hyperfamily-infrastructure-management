import { useEffect, useState } from 'react';
import { IconClock, IconDeviceWatch, IconRouter } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api';
import { useConsole } from '@/state/use-console';

const INTERVALS = Array.from({ length: 60 }, (_, index) => index + 1);
const RETENTION = Array.from({ length: 30 }, (_, index) => index + 1);

/**
 * Probe cadence and history retention.
 *
 * Product contract: routers and other devices are configured independently and
 * accept 1-60 seconds; router history retention accepts 1-30 days. Changing a
 * value never triggers a probe by itself.
 */
export function MonitoringSettings() {
  const { schedule, routerSchedule, retentionDays, notify, reload } = useConsole();
  const [busy, setBusy] = useState(false);
  const [localSchedule, setLocalSchedule] = useState(schedule);
  const [localRouter, setLocalRouter] = useState(routerSchedule);
  const [retention, setRetention] = useState(retentionDays);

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
      notify(cause instanceof Error ? cause.message : 'The policy could not be saved.');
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

  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5"><IconRouter className="size-4 text-primary" /> Router checks</CardTitle>
            <CardDescription>Continuous ping of branch routers</CardDescription>
          </div>
          <Switch aria-label="Enable router monitoring" checked={localRouter?.enabled ?? false} disabled={busy} onCheckedChange={(checked) => void save('router', checked, localRouter?.intervalSeconds ?? 15)} />
        </CardHeader>
        <CardContent className="space-y-3 pt-3">
          <div className="space-y-1.5">
            <Label>Interval</Label>
            <Select value={String(localRouter?.intervalSeconds ?? 15)} onValueChange={(value) => void save('router', localRouter?.enabled ?? true, Number(value))}>
              <SelectTrigger aria-label="Router monitoring interval"><SelectValue /></SelectTrigger>
              <SelectContent>{INTERVALS.map((seconds) => <SelectItem key={seconds} value={String(seconds)}>{seconds} seconds</SelectItem>)}</SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground">Allowed range 1–60 seconds, independent from other devices.</p>
          </div>
          <div className="space-y-0.5 rounded-md border border-border/70 bg-secondary/40 p-2 text-[11px]">
            <p className="text-muted-foreground">Last run: {localRouter?.lastRunAt ? new Date(localRouter.lastRunAt).toLocaleString() : '—'}</p>
            <p className="text-muted-foreground">Next run: {localRouter?.nextRunAt ? new Date(localRouter.nextRunAt).toLocaleString() : '—'}</p>
            {localRouter?.lastError && <p className="text-warning">{localRouter.lastError}</p>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5"><IconDeviceWatch className="size-4 text-info" /> Other devices</CardTitle>
            <CardDescription>Switches, POS, clients and servers</CardDescription>
          </div>
          <Switch aria-label="Enable other device monitoring" checked={localSchedule?.enabled ?? false} disabled={busy} onCheckedChange={(checked) => void save('device', checked, localSchedule?.intervalSeconds ?? 30)} />
        </CardHeader>
        <CardContent className="space-y-3 pt-3">
          <div className="space-y-1.5">
            <Label>Interval</Label>
            <Select value={String(localSchedule?.intervalSeconds ?? 30)} onValueChange={(value) => void save('device', localSchedule?.enabled ?? true, Number(value))}>
              <SelectTrigger aria-label="Other device monitoring interval"><SelectValue /></SelectTrigger>
              <SelectContent>{INTERVALS.map((seconds) => <SelectItem key={seconds} value={String(seconds)}>{seconds} seconds</SelectItem>)}</SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground">Allowed range 1–60 seconds, independent from routers.</p>
          </div>
          <div className="space-y-0.5 rounded-md border border-border/70 bg-secondary/40 p-2 text-[11px]">
            <p className="text-muted-foreground">Last run: {localSchedule?.lastRunAt ? new Date(localSchedule.lastRunAt).toLocaleString() : '—'}</p>
            <p className="text-muted-foreground">Next run: {localSchedule?.nextRunAt ? new Date(localSchedule.nextRunAt).toLocaleString() : '—'}</p>
            {localSchedule?.lastError && <p className="text-warning">{localSchedule.lastError}</p>}
          </div>
        </CardContent>
      </Card>

      <Card className="lg:col-span-2">
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5"><IconClock className="size-4 text-primary" /> Router history retention</CardTitle>
            <CardDescription>How long stored ping samples are kept</CardDescription>
          </div>
          <Badge variant="secondary">{retention} days</Badge>
        </CardHeader>
        <CardContent className="pt-3">
          <Select value={String(retention)} onValueChange={(value) => void saveRetention(Number(value))}>
            <SelectTrigger aria-label="Router history retention" className="w-52"><SelectValue /></SelectTrigger>
            <SelectContent>{RETENTION.map((days) => <SelectItem key={days} value={String(days)}>{days} days</SelectItem>)}</SelectContent>
          </Select>
          <p className="mt-2 text-[11px] text-muted-foreground">Allowed range 1–30 days. Older samples are pruned by the service.</p>
        </CardContent>
      </Card>
    </div>
  );
}

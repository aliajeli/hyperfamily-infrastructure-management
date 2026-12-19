import { useEffect, useState } from 'react';
import { IconActivity, IconRefresh } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, type LatestCheck } from '@/lib/api';
import { useConsole } from '@/state/use-console';

/**
 * Monitoring settings and the latest probe results. Interval and retention
 * ranges are the product contract: devices 1-60 s, retention 1-30 days.
 */
export function MonitoringView() {
  const { devices, notify, reload, navigate } = useConsole();
  const [checks, setChecks] = useState<LatestCheck[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.monitoring.latest().then(setChecks).catch(() => setChecks([]));
  }, []);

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
        <p className="text-xs text-muted-foreground">
          Probe cadence and retention are configured in{' '}
          <button className="font-semibold text-primary underline" onClick={() => navigate({ page: 'Settings' })}>Settings → Monitoring</button>.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => void reload()}><IconRefresh className="size-4" /> Reload</Button>
          <Button size="sm" onClick={() => void runCheck()} disabled={busy}><IconActivity className="size-4" /> {busy ? 'Working…' : 'Run ICMP check'}</Button>
        </div>
      </div>

      <Card>
        <CardHeader><div><CardTitle>Latest probe results</CardTitle><CardDescription>{checks.length} devices with a stored result</CardDescription></div></CardHeader>
        <CardContent className="px-2 pb-2 pt-3">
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
            {checks.length === 0 && <p className="p-6 text-center text-xs text-muted-foreground">No probe results stored yet.</p>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

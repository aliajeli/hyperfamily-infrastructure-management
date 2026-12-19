import { useEffect, useState } from 'react';
import { IconAlertTriangle, IconCheck, IconLoader2 } from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, type PortComparison } from '@/lib/api';

type Props = {
  open: boolean;
  deviceId: string;
  onClose: () => void;
};

function differenceLabel(value: PortComparison['items'][number]['differences'][number]): string {
  switch (value) {
    case 'status': return 'Status differs';
    case 'vlan': return 'Manual VLAN / SNMP PVID differs';
    case 'missing-snmp': return 'Not returned by SNMP';
    case 'missing-manual': return 'Not in manual inventory';
    case 'ambiguous': return 'Multiple SNMP interfaces share this port number';
  }
}

export function PortComparisonDialog({ open, deviceId, onClose }: Props) {
  const [result, setResult] = useState<PortComparison | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    let active = true;
    setBusy(true);
    setError('');
    void api.switchManager.portComparison(deviceId)
      .then((response) => {
        if (active) setResult(response);
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : 'The port comparison could not be loaded.');
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => { active = false; };
  }, [open, deviceId]);

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="w-[min(94vw,1100px)]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm">
            <IconAlertTriangle className="size-4 text-primary" />
            Manual inventory vs SNMP
          </DialogTitle>
          <DialogDescription className="text-[11px]">
            Compare manual port status/VLAN notes with the latest independent SNMP status/PVID snapshot.
            The latest SNMP snapshot remains available after later CLI reads; this view never changes manual inventory.
          </DialogDescription>
        </DialogHeader>

        {busy && (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <IconLoader2 className="size-4 animate-spin" /> Reading comparison…
          </div>
        )}
        {!busy && error && (
          <p className="rounded border border-error/40 bg-error/10 p-3 text-xs text-error">{error}</p>
        )}
        {!busy && result && !result.ready && (
          <div className="rounded border border-border bg-secondary/30 p-4 text-sm">
            <p className="font-medium">No SNMP result is available yet.</p>
            <p className="mt-1 text-xs text-muted-foreground">{result.message}</p>
          </div>
        )}
        {!busy && result?.ready && (
          <div className="flex min-h-0 flex-col gap-3">
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded border border-border p-2">
                <p className="text-[10px] text-muted-foreground">Manual ports</p>
                <p className="text-lg font-semibold tabular-nums">{result.manualCount}</p>
              </div>
              <div className="rounded border border-border p-2">
                <p className="text-[10px] text-muted-foreground">SNMP ports</p>
                <p className="text-lg font-semibold tabular-nums">{result.observedCount}</p>
              </div>
              <div className="rounded border border-border p-2">
                <p className="text-[10px] text-muted-foreground">Differences</p>
                <p className="text-lg font-semibold tabular-nums">{result.discrepancyCount}</p>
              </div>
            </div>
            <p className="text-[10px] text-muted-foreground">
              SNMP snapshot: {result.checkedAt ? new Date(result.checkedAt).toLocaleString() : 'unknown time'}.
              {' '}{result.message}
            </p>
            <div className="max-h-[55vh] overflow-auto rounded border border-border">
              <Table>
                <THead>
                  <TR>
                    <TH>Port</TH>
                    <TH>Manual status / VLAN</TH>
                    <TH>SNMP status / PVID</TH>
                    <TH>Comparison</TH>
                  </TR>
                </THead>
                <TBody>
                  {result.items.map((item, index) => (
                    <TR key={item.interfaceName || ('manual-' + item.portNumber + '-' + index)}>
                      <TD>
                        <div className="font-mono text-xs">{item.interfaceName || ('Port ' + item.portNumber)}</div>
                        <div className="text-[10px] text-muted-foreground">{item.manual?.name || '—'}</div>
                      </TD>
                      <TD className="text-xs">
                        {item.manual ? (
                          <>
                            <div>{item.manual.status}</div>
                            <div className="text-[10px] text-muted-foreground">VLAN {item.manual.vlanId ?? '—'}</div>
                          </>
                        ) : '—'}
                      </TD>
                      <TD className="text-xs">
                        {item.observed ? (
                          <>
                            <div>{item.observed.operStatus} {item.observed.adminStatus === 'down' ? '(admin down)' : ''}</div>
                            <div className="text-[10px] text-muted-foreground">PVID {item.observed.vlanId ?? '—'}</div>
                          </>
                        ) : '—'}
                      </TD>
                      <TD>
                        {item.differences.length === 0 ? (
                          <Badge variant="outline" className="gap-1 text-success">
                            <IconCheck className="size-3" /> Match
                          </Badge>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {item.differences.map((difference) => (
                              <Badge key={difference} variant="outline" className="text-warning">
                                {differenceLabel(difference)}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

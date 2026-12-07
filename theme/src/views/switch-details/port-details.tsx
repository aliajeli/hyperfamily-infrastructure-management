import { useEffect, useState } from 'react';
import { IconActivity, IconLoader2, IconX } from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { api, type ManagedInterface, type SwitchSnapshot } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Port details.
 *
 * Everything shown is stored data from the last read, plus one optional live
 * counter query that reads the device when the operator asks for it. A counter the
 * device did not return is shown as a dash, never as zero.
 */

const formatBytes = (value: number | null): string => {
  if (value === null || value === undefined) return '—';
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let scaled = value / 1024;
  let unit = 0;
  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  return `${scaled.toFixed(1)} ${units[unit]}`;
};

const row = (label: string, value: React.ReactNode) => (
  <div className="flex items-start justify-between gap-3 border-b border-border/50 py-1.5 last:border-0">
    <span className="shrink-0 text-[11px] text-muted-foreground">{label}</span>
    <span className="min-w-0 text-right text-[11px] font-medium">{value}</span>
  </div>
);

type Props = {
  deviceId: string;
  /** Addresses the switch has learned on this port, from its forwarding table. */
  macCount?: number;
  entry: ManagedInterface | null;
  onClose: () => void;
  onAction: () => void;
};

/**
 * The port details as a pop-up.
 *
 * The operator asked for "View details" to open in a pop-up rather than in a panel
 * that has to be found on the page: a right-click on a socket and one click on the
 * menu entry should show everything about that port in front of them, and closing it
 * should return to the map with the selection intact.
 */
export function PortDetailsDialog({
  open,
  deviceId,
  macCount = 0,
  entry,
  onClose,
  onAction,
}: Props & { open: boolean }) {
  return (
    <Dialog open={open && Boolean(entry)} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-sm">Port details</DialogTitle>
          <DialogDescription className="text-[11px]">
            Read from the switch at the last read; counters are read live only when asked.
          </DialogDescription>
        </DialogHeader>
        <PortDetails deviceId={deviceId} macCount={macCount} entry={entry} onClose={onClose} onAction={onAction} />
      </DialogContent>
    </Dialog>
  );
}

/** The details themselves: the same content in a panel or a pop-up, so the two cannot drift. */
export function PortDetails({ deviceId, macCount = 0, entry, onClose, onAction }: Props) {
  const [counters, setCounters] = useState<SwitchSnapshot | null>(null);
  const [live, setLive] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setCounters(null);
    setLive('');
    setError('');
    if (!entry) return;
    // Show the stored history for this port; it needs no device connection.
    void api.switchManager
      .statistics(deviceId, entry.interfaceName, 1)
      .then((rows) => setCounters(rows[0] ?? null))
      .catch(() => setCounters(null));
  }, [deviceId, entry]);

  if (!entry) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 p-6 text-center">
        <IconActivity className="size-6 text-muted-foreground/60" />
        <p className="text-[11px] text-muted-foreground">
          Select a port on the map to see its details. Shift-click a range to inspect several at once.
        </p>
      </div>
    );
  }

  const readLive = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await api.switchManager.liveStatistics(deviceId, entry.interfaceName);
      setLive(result.raw);
      if (result.counters) {
        setCounters({
          id: 'live',
          interfaceName: entry.interfaceName,
          capturedAt: result.capturedAt,
          rxBytes: result.counters.rxBytes ?? null,
          txBytes: result.counters.txBytes ?? null,
          rxPackets: result.counters.rxPackets ?? null,
          txPackets: result.counters.txPackets ?? null,
          rxErrors: result.counters.rxErrors ?? null,
          txErrors: result.counters.txErrors ?? null,
          rxDiscards: result.counters.rxDiscards ?? null,
          txDiscards: result.counters.txDiscards ?? null,
          operStatus: entry.operStatus,
        });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The counters could not be read.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-mono text-sm font-semibold">{entry.interfaceName}</p>
          <p className="truncate text-[11px] text-muted-foreground">{entry.description || 'No description'}</p>
        </div>
        <button type="button" className="rounded p-1 text-muted-foreground hover:bg-accent" aria-label="Close details" onClick={onClose}>
          <IconX className="size-3.5" />
        </button>
      </div>

      <div className="flex flex-wrap gap-1">
        <Badge variant="outline" className={cn('text-[10px]', entry.operStatus === 'up' ? 'text-success' : 'text-muted-foreground')}>
          {entry.operStatus === 'up' ? 'link up' : entry.operStatus === 'down' ? 'link down' : 'link unknown'}
        </Badge>
        <Badge variant="outline" className={cn('text-[10px]', entry.adminStatus === 'down' ? 'text-warning' : 'text-muted-foreground')}>
          {entry.adminStatus === 'down' ? 'disabled' : 'enabled'}
        </Badge>
        {entry.poeSupported && (
          <Badge variant="outline" className="text-[10px] text-info">
            PoE {entry.poeEnabled ? 'on' : 'off'}
          </Badge>
        )}
      </div>

      <div>
        {row('VLAN', entry.vlanId ?? '—')}
        {/* The one fact about a port the port table cannot carry: what is behind it. */}
        {row('Devices (MAC)', macCount === 0 ? 'none learned' : String(macCount))}
        {row('Speed', entry.speedMbps === null ? 'unknown' : `${entry.speedMbps} Mbps`)}
        {row('Duplex', entry.duplex || 'unknown')}
        {row('Type', entry.interfaceType)}
        {row('PoE power', entry.poePowerMw === null ? '—' : `${(entry.poePowerMw / 1000).toFixed(1)} W`)}
        {row('Last change', entry.lastStatusChange || '—')}
        {row('Manual note', entry.manual ? [entry.manual.name, entry.manual.details].filter(Boolean).join(' · ') : '—')}
        {row('Port IP', entry.manual?.ip_address || '—')}
        {row('Read at', entry.updatedAt ? new Date(entry.updatedAt).toLocaleString() : '—')}
      </div>

      <div className="rounded border border-border bg-secondary/20 p-2">
        <div className="mb-1 flex items-center justify-between">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Counters</p>
          <span className="text-[10px] text-muted-foreground">
            {counters?.capturedAt ? new Date(counters.capturedAt).toLocaleTimeString() : 'not read'}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-x-2">
          <div className="text-[10px] text-muted-foreground">RX</div>
          <div className="text-right text-[10px] font-medium">{formatBytes(counters?.rxBytes ?? null)}</div>
          <div className="text-[10px] text-muted-foreground">TX</div>
          <div className="text-right text-[10px] font-medium">{formatBytes(counters?.txBytes ?? null)}</div>
          <div className="text-[10px] text-muted-foreground">RX packets</div>
          <div className="text-right text-[10px] font-medium">{counters?.rxPackets ?? '—'}</div>
          <div className="text-[10px] text-muted-foreground">TX packets</div>
          <div className="text-right text-[10px] font-medium">{counters?.txPackets ?? '—'}</div>
          <div className="text-[10px] text-muted-foreground">RX errors</div>
          <div className="text-right text-[10px] font-medium">{counters?.rxErrors ?? '—'}</div>
          <div className="text-[10px] text-muted-foreground">TX errors</div>
          <div className="text-right text-[10px] font-medium">{counters?.txErrors ?? '—'}</div>
        </div>
        {error && <p className="mt-1 text-[10px] text-error">{error}</p>}
        {live && (
          <details className="mt-1">
            <summary className="cursor-pointer text-[10px] text-muted-foreground">Raw device output</summary>
            <pre className="mt-1 max-h-32 overflow-auto text-[10px] leading-snug">{live}</pre>
          </details>
        )}
      </div>

      <div className="flex gap-1">
        <Button size="sm" variant="outline" className="h-7 flex-1 text-[11px]" onClick={() => void readLive()} disabled={busy}>
          {busy ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconActivity className="size-3.5" />} Read counters
        </Button>
        <Button size="sm" className="h-7 flex-1 text-[11px]" onClick={onAction}>
          Actions
        </Button>
      </div>
    </aside>
  );
}

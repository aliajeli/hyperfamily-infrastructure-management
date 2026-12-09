import { useEffect, useState } from 'react';
import { IconActivity, IconLoader2, IconX } from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { api, type IpBinding, type MacEntry, type ManagedInterface, type SwitchSnapshot } from '@/lib/api';
import { addressLine } from '@/lib/port-address';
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
  /**
   * Put the address the console resolved for this port onto the port itself.
   *
   * Reported requirement: once a camera's MAC is matched in the switch's MAC table, write its
   * IP onto the switch — so the port says, in the operator's own configuration, which camera
   * sits behind it. The value is only offered when an address was actually resolved; it is
   * never invented from a MAC alone.
   */
  onWriteAddress: (value: string) => void;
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
  onWriteAddress,
}: Props & { open: boolean }) {
  return (
    <Dialog open={open && Boolean(entry)} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      {/*
        Reported: the pop-up was a tall column that did not fit the page. It is laid
        out across now — identity and facts on the left, counters on the right — so it
        is wide and short instead of narrow and long, and the body scrolls instead of
        the page growing behind it.
      */}
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="text-sm">Port details</DialogTitle>
          <DialogDescription className="text-[11px]">
            Read from the switch at the last read; counters are read live only when asked.
          </DialogDescription>
        </DialogHeader>
        <PortDetails
          deviceId={deviceId}
          macCount={macCount}
          entry={entry}
          onClose={onClose}
          onAction={onAction}
          onWriteAddress={onWriteAddress}
        />
      </DialogContent>
    </Dialog>
  );
}

/** The details themselves: the same content in a panel or a pop-up, so the two cannot drift. */
export function PortDetails({ deviceId, macCount = 0, entry, onClose, onAction, onWriteAddress }: Props) {
  const [counters, setCounters] = useState<SwitchSnapshot | null>(null);
  const [live, setLive] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** Addresses the switch has learned on this port, read on demand from its MAC table. */
  const [addresses, setAddresses] = useState<MacEntry[]>([]);
  const [addressState, setAddressState] = useState<'idle' | 'loading' | 'done'>('idle');
  /**
   * The IP addresses resolved for this port.
   *
   * The switch cannot supply these, but the console can: an IP-per-port run (SNMP's
   * own ARP table, or a sweep of the subnet) ties each MAC it found to the port the
   * switch learned it on. Showing them here is the whole point of that feature — the
   * operator reads *what is plugged into port 7* in one place.
   */
  const [resolved, setResolved] = useState<IpBinding[]>([]);
  useEffect(() => {
    if (!entry) {
      setResolved([]);
      return;
    }
    let active = true;
    void api.ipBindings
      .list(deviceId)
      .then((stored) => {
        if (active) setResolved(stored.byInterface[entry.interfaceName] ?? []);
      })
      .catch(() => {
        if (active) setResolved([]);
      });
    return () => {
      active = false;
    };
  }, [deviceId, entry]);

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

  /**
   * Which address is behind this port.
   *
   * This is the one question the map could not answer: the MAC table knows it, but
   * only as `port → MAC`, and an operator thinks in IP addresses. The read is on
   * demand because it costs a device round trip, and only the rows for this port are
   * kept. An IP is shown only when it was learned some other way (a stored manual
   * note); the switch itself never reports one, and inventing it would be a lie.
   */
  const readAddresses = async () => {
    if (!entry) return;
    setAddressState('loading');
    try {
      const rows = await api.switchManager.macTable(deviceId, { limit: 5000, interfaceName: entry.interfaceName });
      setAddresses(rows);
    } catch {
      setAddresses([]);
    } finally {
      setAddressState('done');
    }
  };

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

  /**
   * The description that would be written for this port, or empty when there is nothing
   * honest to write. `CAM <ip> <label>` is chosen so a later read of `show interfaces
   * description` reads as a camera, its address and its name — and stays inside the 200
   * characters a Cisco description allows.
   */
  const writeValue = (() => {
    const first = resolved[0];
    if (!entry || !first?.ipAddress) return '';
    return `CAM ${first.ipAddress} ${first.label || ''}`.trim().slice(0, 200);
  })();

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-mono text-sm font-semibold">{entry.interfaceName}</p>
          <p className="truncate text-[11px] text-muted-foreground">{entry.description || 'No description'}</p>
        </div>
        <button type="button" className="rounded p-1 text-muted-foreground hover:bg-accent" aria-label="Close details" onClick={onClose}>
          <IconX className="size-3.5" />
        </button>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
      <div className="flex flex-col gap-2">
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
        {/*
          Reported: this field was always empty. It read only the operator's typed note,
          which nobody fills in, while the addresses the read actually found sat in the
          panel on the right. It now answers in this order of authority — a typed address
          is a decision and wins, then an address resolved from the device (the switch's
          ARP table, a sweep, or the camera inventory), and only then a dash — and the
          source is named next to it so a camera-derived address is never mistaken for
          one the switch reported.
        */}
        {row('Port IP', addressLine(entry, resolved))}
        {/* The write itself: the resolved address becomes this port's description, which is
            what the switch config shows and what the next read reports back. */}
        {writeValue && (
          <button
            type="button"
            className="w-full rounded border border-primary/40 bg-primary/10 px-2 py-1 text-[10px] font-semibold text-primary hover:bg-primary/20"
            onClick={() => onWriteAddress(writeValue)}
            title={`Write "${writeValue}" as this port's description`}
          >
            Write this IP onto {entry.interfaceName}
          </button>
        )}
        {row('Read at', entry.updatedAt ? new Date(entry.updatedAt).toLocaleString() : '—')}
      </div>
      </div>

      <div className="flex flex-col gap-2">
      <div className="rounded border border-border bg-secondary/20 p-2">
        <div className="mb-1 flex items-center justify-between">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Counters</p>
          <span className="text-[10px] text-muted-foreground">
            {counters?.capturedAt ? new Date(counters.capturedAt).toLocaleTimeString() : 'not read'}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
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

      {/* Which address is behind this port, read from the forwarding table. */}
      <div className="rounded border border-border bg-secondary/20 p-2">
        <div className="mb-1 flex items-center justify-between gap-2">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Devices on this port</p>
          <button
            type="button"
            className="text-[10px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            onClick={() => void readAddresses()}
            disabled={addressState === 'loading'}
          >
            {addressState === 'loading' ? 'reading…' : addressState === 'done' ? 'read again' : 'read addresses'}
          </button>
        </div>
        {addressState === 'done' && addresses.length === 0 && (
          <p className="text-[10px] text-muted-foreground">
            The switch has not learned any address on this port. An unplugged or powered-off device looks the same as an
            empty port in a forwarding table.
          </p>
        )}
        {addresses.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            {addresses.map((address) => (
              <li key={address.id} className="flex items-center justify-between gap-2 text-[10px]">
                <span className="font-mono">{address.mac}</span>
                <span className="text-muted-foreground">
                  VLAN {address.vlanId ?? '—'} · {address.entryType}
                </span>
              </li>
            ))}
          </ul>
        )}
        {addresses.length === 0 && addressState !== 'done' && (
          <p className="text-[10px] text-muted-foreground">
            The switch reports which MAC it has learned on a port, never the IP address behind it. Read the addresses
            here; the addresses below come from the IP-per-port read (the switch&apos;s ARP table, or a sweep of the
            subnet), which ties an address to the port through its MAC.
          </p>
        )}
        {resolved.length > 0 && (
          <ul className="mt-1 flex flex-col gap-0.5 border-t border-border/60 pt-1">
            {resolved.map((binding) => (
              <li key={binding.mac + binding.ipAddress} className="flex items-center justify-between gap-2 text-[10px]">
                <span className="font-mono text-success">{binding.ipAddress}</span>
                <span className="text-muted-foreground">
                  {/* A camera row has no MAC the switch learned; printing the placeholder
                      would look like a MAC. The name is the useful half of that row. */}
                  {binding.source === 'camera' || binding.source === 'name'
                    ? binding.label || 'camera'
                    : binding.mac}{' '}
                  · VLAN {binding.vlanId ?? '—'} ·{' '}
                  {binding.source === 'camera' || binding.source === 'name'
                    ? 'camera inventory'
                    : binding.source === 'sweep'
                      ? 'sweep'
                      : 'SNMP'}
                </span>
              </li>
            ))}
          </ul>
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
      </div>
      </div>
    </div>
  );
}

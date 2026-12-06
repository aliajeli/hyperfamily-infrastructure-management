import { useMemo, useState } from 'react';
import { IconChevronDown, IconChevronRight, IconPlugConnected, IconPower, IconStack2 } from '@tabler/icons-react';
import type { ManagedInterface } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Selection } from '@/lib/port-selection';
import { clickSelection, contextSelection } from '@/lib/port-selection';

/**
 * The port map is drawn from the interface inventory, not from a picture.
 *
 * A switch reports its ports as names, and the names carry the grouping: `Gi1/0/1`
 * and `Gi1/1/1` are two groups on one switch, `ether1..ether24` is one. The layout
 * therefore derives its groups from the identifiers, keeps the device's own order
 * (its `port_index`), and falls back to a single logical grid when the names carry
 * no grouping at all. Nothing about a model is assumed.
 */

export type PortGroup = {
  key: string;
  /** What the group is called: the module/stack part of the identifier, or 'Ports'. */
  label: string;
  entries: ManagedInterface[];
};

/** Group key for an identifier: everything before the last numeric component. */
export function groupKeyOf(name: string): string {
  const parts = name.split(/[/:]/);
  if (parts.length > 1) return parts.slice(0, -1).join('/');
  const match = name.match(/^([A-Za-z-]+)/);
  return match ? match[1] : 'Ports';
}

/** A numeric label for a port, used as the number under a tile. */
export function portLabelOf(name: string): string {
  const parts = name.split(/[/:]/);
  return parts[parts.length - 1] || name;
}

export function buildGroups(interfaces: ManagedInterface[]): PortGroup[] {
  const groups = new Map<string, ManagedInterface[]>();
  for (const entry of interfaces) {
    const key = groupKeyOf(entry.interfaceName);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups.entries()].map(([key, entries]) => ({
    key,
    label: key === 'Ports' ? 'Ports' : key,
    entries: [...entries].sort((left, right) => left.portIndex - right.portIndex),
  }));
}

export function portStateOf(entry: ManagedInterface): 'up' | 'down' | 'disabled' | 'unknown' {
  if (entry.adminStatus === 'down') return 'disabled';
  if (entry.operStatus === 'up') return 'up';
  if (entry.operStatus === 'down') return 'down';
  return 'unknown';
}

const tileTone: Record<ReturnType<typeof portStateOf>, string> = {
  up: 'border-success/50 bg-success/15 text-success',
  down: 'border-border bg-secondary/40 text-muted-foreground',
  disabled: 'border-warning/40 bg-warning/10 text-warning',
  unknown: 'border-dashed border-border bg-transparent text-muted-foreground',
};

const legend = [
  { state: 'up' as const, label: 'Connected' },
  { state: 'down' as const, label: 'Disconnected' },
  { state: 'disabled' as const, label: 'Disabled' },
  { state: 'unknown' as const, label: 'Unknown' },
];

type Props = {
  interfaces: ManagedInterface[];
  selection: Selection;
  /** Addresses learned per interface, from the forwarding table. */
  macCounts?: Record<string, number>;
  onSelect: (selection: Selection) => void;
  onOpen: (entry: ManagedInterface) => void;
  onContextMenu: (entry: ManagedInterface, point: { x: number; y: number }) => void;
};

export function PortMap({ interfaces, selection, macCounts, onSelect, onOpen, onContextMenu }: Props) {
  const groups = useMemo(() => buildGroups(interfaces), [interfaces]);
  const order = useMemo(() => interfaces.map((entry) => entry.interfaceName), [interfaces]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const selected = useMemo(() => new Set(selection.selected), [selection.selected]);

  if (!interfaces.length) {
    return (
      <div className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
        This switch has not reported its ports yet. Use <span className="font-medium">Read device</span> to collect them;
        the map is generated from what the switch reports.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
          {legend.map((entry) => (
            <span key={entry.state} className="flex items-center gap-1.5">
              <span className={cn('size-2.5 rounded-sm border', tileTone[entry.state])} />
              {entry.label}
            </span>
          ))}
        </div>
        <span className="text-[11px] text-muted-foreground">
          {interfaces.length} ports · {groups.length} group{groups.length === 1 ? '' : 's'}
        </span>
      </div>

      {groups.map((group) => {
        const isCollapsed = collapsed[group.key] ?? false;
        const connected = group.entries.filter((entry) => portStateOf(entry) === 'up').length;
        return (
          <div key={group.key} className="rounded-lg border border-border bg-secondary/10">
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-accent/30"
              onClick={() => setCollapsed((current) => ({ ...current, [group.key]: !isCollapsed }))}
            >
              <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold">
                {isCollapsed ? <IconChevronRight className="size-3.5" /> : <IconChevronDown className="size-3.5" />}
                <IconStack2 className="size-3.5 text-primary" />
                <span className="truncate font-mono">{group.label}</span>
              </span>
              <span className="shrink-0 text-[10px] text-muted-foreground">
                {connected}/{group.entries.length} connected
                {group.entries.some((entry) => macCounts?.[entry.interfaceName])
                  ? ` · ${group.entries.reduce((sum, entry) => sum + (macCounts?.[entry.interfaceName] ?? 0), 0)} devices`
                  : ''}
              </span>
            </button>

            {!isCollapsed && (
              <div className="px-3 pb-3 pt-1">
                {/* A fixed width per tile, not a fixed column count: 8, 24 and 48
                    port switches all read correctly, and a mixed group wraps. */}
                <div
                  className="grid gap-1"
                  style={{ gridTemplateColumns: `repeat(auto-fill, minmax(52px, 1fr))` }}
                >
                  {group.entries.map((entry) => {
                    const state = portStateOf(entry);
                    const isSelected = selected.has(entry.interfaceName);
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        data-port={entry.interfaceName}
                        aria-pressed={isSelected}
                        title={[
                          entry.interfaceName,
                          entry.description || 'no description',
                          `VLAN ${entry.vlanId ?? '—'}`,
                          entry.speedMbps ? `${entry.speedMbps} Mbps` : 'speed auto',
                          entry.duplex || 'duplex auto',
                          entry.poeSupported ? `PoE ${entry.poeEnabled ? 'on' : 'off'}` : 'no PoE',
                          // How many addresses the switch has learned here: the one
                          // fact about a port that the port table itself cannot carry.
                          macCounts?.[entry.interfaceName]
                            ? `${macCounts[entry.interfaceName]} MAC address${macCounts[entry.interfaceName] === 1 ? '' : 'es'}`
                            : 'no MAC address learned',
                        ].join(' · ')}
                        className={cn(
                          'relative flex h-12 flex-col items-center justify-center rounded border text-[10px] transition-colors',
                          tileTone[state],
                          isSelected && 'ring-2 ring-primary ring-offset-1 ring-offset-background',
                        )}
                        onClick={(event) => onSelect(clickSelection(selection, order, entry.interfaceName, event))}
                        onDoubleClick={() => onOpen(entry)}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          onSelect(contextSelection(selection, entry.interfaceName));
                          onContextMenu(entry, { x: event.clientX, y: event.clientY });
                        }}
                      >
                        <span className="font-semibold leading-tight">{portLabelOf(entry.interfaceName)}</span>
                        {entry.speedMbps !== null && (
                          <span className="text-[9px] opacity-70">{entry.speedMbps >= 1000 ? '1G' : `${entry.speedMbps}M`}</span>
                        )}
                        <span className="absolute right-0.5 top-0.5 flex gap-0.5">
                          {entry.poeSupported && (
                            <IconPower
                              className={cn('size-2.5', entry.poeEnabled ? 'text-info' : 'opacity-30')}
                              aria-label={entry.poeEnabled ? 'PoE delivering power' : 'PoE capable'}
                            />
                          )}
                          {state === 'up' && <IconPlugConnected className="size-2.5" aria-hidden />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      })}
      <p className="text-[10px] text-muted-foreground">
        Click to select · Ctrl-click to add · Shift-click for a range · right-click for actions · double-click for details.
        Tiles are grouped from the port identifiers the switch reported.
      </p>
    </div>
  );
}

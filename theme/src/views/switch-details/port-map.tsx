import { useMemo, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { IconChevronDown, IconChevronRight, IconPower, IconStack2 } from '@tabler/icons-react';
import type { ManagedInterface } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Selection } from '@/lib/port-selection';
import { clickSelection, contextSelection } from '@/lib/port-selection';

/**
 * The port map is drawn from the interface inventory, and it is drawn the way the
 * switch looks from the front.
 *
 * A 48-port switch is not a list of 48 tiles: it is two rows of 24 sockets, odd
 * numbers on the top row and even numbers on the bottom row, `1 3 5 … 47` over
 * `2 4 6 … 48`. That is what an operator standing in front of the rack sees, and
 * "the port is the third from the left on the bottom row" is how a port is found
 * when a cable has no label. The rows are derived from the port numbers the device
 * reported, never from a model name, so an 8-port and a 24-port switch are laid out
 * by the same rule.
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

/** The port number as an integer, so 2 sorts before 10. */
export function portNumberOf(name: string): number {
  const label = portLabelOf(name);
  const digits = label.match(/\d+/);
  return digits ? Number(digits[0]) : 0;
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
    // Sorted by the port number in the name, not by the index the device happened
    // to report: the picture has to run left to right like the hardware does.
    entries: [...entries].sort(
      (left, right) =>
        portNumberOf(left.interfaceName) - portNumberOf(right.interfaceName) ||
        left.interfaceName.localeCompare(right.interfaceName),
    ),
  }));
}

export type RowLayout = {
  /** Odd numbers, top row. */
  top: ManagedInterface[];
  /** Even numbers, bottom row. */
  bottom: ManagedInterface[];
};

/**
 * Split a group into the two physical rows.
 *
 * Odd ports go on the top row and even ports on the bottom row, each sorted by
 * number, which reproduces the front panel of a 24+2 or 48-port switch. A group
 * whose numbering does not start at one still splits the same way, and a group of
 * unnumbered ports (an SFP cage is sometimes reported as `Te1/0/1`) simply ends up
 * in the row its number puts it in.
 */
export function splitRows(entries: ManagedInterface[]): RowLayout {
  const top: ManagedInterface[] = [];
  const bottom: ManagedInterface[] = [];
  for (const entry of entries) {
    const number = portNumberOf(entry.interfaceName);
    if (number % 2 === 0) bottom.push(entry);
    else top.push(entry);
  }
  return { top, bottom };
}

/**
 * A stable colour per VLAN.
 *
 * The operator asked to see each port's VLAN in the picture, and a colour is the
 * only thing that reads at a glance across 48 small sockets. The palette is fixed
 * and cyclical, so the same VLAN keeps the same colour between reloads, and the
 * VLAN number is always printed on the socket as well: colour alone would fail for
 * anyone who cannot tell two hues apart, and the number is the fact.
 */
const VLAN_PALETTE = [
  { border: 'border-sky-500/70', bg: 'bg-sky-500/15', text: 'text-sky-300' },
  { border: 'border-violet-500/70', bg: 'bg-violet-500/15', text: 'text-violet-300' },
  { border: 'border-amber-500/70', bg: 'bg-amber-500/15', text: 'text-amber-300' },
  { border: 'border-emerald-500/70', bg: 'bg-emerald-500/15', text: 'text-emerald-300' },
  { border: 'border-rose-500/70', bg: 'bg-rose-500/15', text: 'text-rose-300' },
  { border: 'border-cyan-500/70', bg: 'bg-cyan-500/15', text: 'text-cyan-300' },
  { border: 'border-fuchsia-500/70', bg: 'bg-fuchsia-500/15', text: 'text-fuchsia-300' },
  { border: 'border-lime-500/70', bg: 'bg-lime-500/15', text: 'text-lime-300' },
];

export function vlanToneOf(vlanId: number | null, palette: Record<number, number>): (typeof VLAN_PALETTE)[number] | null {
  if (vlanId === null) return null;
  const index = palette[vlanId];
  if (index === undefined) return null;
  return VLAN_PALETTE[index % VLAN_PALETTE.length];
}

/** Assign a palette slot to every VLAN present, in VLAN-id order. */
export function buildPalette(interfaces: ManagedInterface[]): Record<number, number> {
  const ids = [...new Set(interfaces.map((entry) => entry.vlanId).filter((id): id is number => id !== null))].sort(
    (left, right) => left - right,
  );
  return Object.fromEntries(ids.map((id, index) => [id, index]));
}

export function portStateOf(entry: ManagedInterface): 'up' | 'down' | 'disabled' | 'unknown' {
  if (entry.adminStatus === 'down') return 'disabled';
  if (entry.operStatus === 'up') return 'up';
  if (entry.operStatus === 'down') return 'down';
  return 'unknown';
}

/** The link LED on the socket: green when the link is up, off otherwise. */
const ledTone: Record<ReturnType<typeof portStateOf>, string> = {
  up: 'bg-success shadow-[0_0_4px] shadow-success/70',
  down: 'bg-muted-foreground/40',
  disabled: 'bg-warning/70',
  unknown: 'bg-muted-foreground/20',
};

const legend = [
  { state: 'up' as const, label: 'Connected' },
  { state: 'down' as const, label: 'Disconnected' },
  { state: 'disabled' as const, label: 'Disabled' },
  { state: 'unknown' as const, label: 'Unknown' },
];

/**
 * One RJ45 socket.
 *
 * Drawn with CSS rather than an icon: the shape is a body with the contact block
 * above the clip notch, which is what makes a row of them read as a switch and not
 * as a row of buttons. The number is under the socket, the VLAN number inside it,
 * and the link state is the LED in the corner.
 */
function Rj45Socket({
  entry,
  vlanTone,
  macCount,
  isSelected,
  onSelect,
  onOpen,
  onContextMenu,
}: {
  entry: ManagedInterface;
  vlanTone: (typeof VLAN_PALETTE)[number] | null;
  macCount: number;
  isSelected: boolean;
  onSelect: (event: ReactMouseEvent) => void;
  onOpen: () => void;
  onContextMenu: (event: ReactMouseEvent) => void;
}) {
  const state = portStateOf(entry);
  const speed = entry.speedMbps === null ? '' : entry.speedMbps >= 1000 ? `${entry.speedMbps / 1000}G` : `${entry.speedMbps}M`;
  return (
    <button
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
        macCount ? `${macCount} MAC address${macCount === 1 ? '' : 'es'}` : 'no MAC address learned',
      ].join(' · ')}
      className={cn(
        'group flex min-w-0 flex-col items-center gap-0.5 rounded-sm px-0.5 py-0.5 transition-colors',
        isSelected && 'bg-primary/10 ring-1 ring-primary',
      )}
      // One click opens the port, as asked: a single click on a socket is the
      // operator pointing at a port, and the panel that answers is the point.
      onClick={(event) => {
        onSelect(event);
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey) onOpen();
      }}
      onContextMenu={onContextMenu}
    >
      <span className="relative flex flex-col items-center">
        {/* The socket outline: bezel, then the contact block, then the clip. */}
        <span
          className={cn(
            'relative block h-[26px] w-[22px] rounded-[2px] border-2',
            vlanTone ? vlanTone.border : state === 'up' ? 'border-success/60' : 'border-border',
            vlanTone ? vlanTone.bg : state === 'up' ? 'bg-success/10' : 'bg-secondary/40',
          )}
        >
          {/* Contact block. */}
          <span
            className={cn(
              'absolute inset-x-[3px] top-[3px] flex h-[13px] items-center justify-center rounded-[1px]',
              vlanTone ? vlanTone.text : 'text-muted-foreground',
              vlanTone ? 'bg-background/60' : 'bg-background/50',
            )}
          >
            <span className="font-mono text-[8px] font-semibold leading-none">{portLabelOf(entry.interfaceName)}</span>
          </span>
          {/* Clip notch. */}
          <span className="absolute bottom-[1px] left-1/2 h-[4px] w-[8px] -translate-x-1/2 rounded-b-[1px] bg-background/70" />
          {/* Link LED. */}
          <span className={cn('absolute -right-[3px] -top-[3px] size-[5px] rounded-full', ledTone[state])} />
        </span>
        <span className="flex items-center gap-[3px] leading-none">
          {vlanTone && entry.vlanId !== null && (
            <span className={cn('font-mono text-[8px]', vlanTone.text)}>{entry.vlanId}</span>
          )}
          {speed && <span className="text-[8px] text-muted-foreground">{speed}</span>}
        </span>
      </span>
      {entry.poeSupported && (
        <IconPower
          className={cn('size-2', entry.poeEnabled ? 'text-info' : 'text-muted-foreground/40')}
          aria-label={entry.poeEnabled ? 'PoE delivering power' : 'PoE capable'}
        />
      )}
    </button>
  );
}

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
  const palette = useMemo(() => buildPalette(interfaces), [interfaces]);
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
              <span className={cn('size-2.5 rounded-sm border border-border', ledTone[entry.state])} />
              {entry.label}
            </span>
          ))}
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm border-2 border-sky-500/70 bg-sky-500/15" />
            VLAN colour
          </span>
        </div>
        <span className="text-[11px] text-muted-foreground">
          {interfaces.length} ports · {groups.length} group{groups.length === 1 ? '' : 's'} · odd ports on top
        </span>
      </div>

      {groups.map((group) => {
        const isCollapsed = collapsed[group.key] ?? false;
        const connected = group.entries.filter((entry) => portStateOf(entry) === 'up').length;
        const rows = splitRows(group.entries);
        const devices = group.entries.reduce((sum, entry) => sum + (macCounts?.[entry.interfaceName] ?? 0), 0);
        const row = (label: string, entries: ManagedInterface[]) => (
          <div className="flex items-center gap-1.5">
            <span className="w-9 shrink-0 text-right font-mono text-[9px] text-muted-foreground/70">{label}</span>
            {/* One grid cell per socket, in port order. The two rows are separate
                grids of the same length, so the columns line up under each other
                and the whole group is 24 sockets wide on a 48-port switch, which
                is the width of the hardware. */}
            <div
              className="grid justify-start gap-x-1 gap-y-1"
              // A fixed column width, one column per socket: the row is then
              // exactly as wide as the hardware and the two rows line up whatever
              // the container does.
              style={{ gridTemplateColumns: `repeat(${Math.max(rows.top.length, rows.bottom.length) || 1}, 26px)` }}
            >
              {entries.map((entry) => (
                <Rj45Socket
                  key={entry.id}
                  entry={entry}
                  vlanTone={vlanToneOf(entry.vlanId, palette)}
                  macCount={macCounts?.[entry.interfaceName] ?? 0}
                  isSelected={selected.has(entry.interfaceName)}
                  onSelect={(event) => onSelect(clickSelection(selection, order, entry.interfaceName, event))}
                  onOpen={() => onOpen(entry)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    onSelect(contextSelection(selection, entry.interfaceName));
                    onContextMenu(entry, { x: event.clientX, y: event.clientY });
                  }}
                />
              ))}
            </div>
          </div>
        );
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
                {devices ? ` · ${devices} devices` : ''}
              </span>
            </button>

            {!isCollapsed && (
              <div className="overflow-x-auto px-2 pb-3 pt-1">
                <div className="flex w-max flex-col gap-1">
                  {row('odd', rows.top)}
                  {rows.bottom.length > 0 && row('even', rows.bottom)}
                </div>
              </div>
            )}
          </div>
        );
      })}
      <p className="text-[10px] text-muted-foreground">
        Odd ports are the top row and even ports the bottom row, as on the front of the switch. Click a socket to open
        the port · Ctrl-click to add · Shift-click for a range · right-click for actions. The number on a socket is the
        port, the smaller number under it is its VLAN and the colour is that VLAN.
      </p>
    </div>
  );
}

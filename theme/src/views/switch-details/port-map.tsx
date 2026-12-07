import { useMemo, useState } from 'react';
import { IconChevronDown, IconChevronRight, IconStack2 } from '@tabler/icons-react';
import type { ManagedInterface } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Selection } from '@/lib/port-selection';
import { clickSelection, contextSelection } from '@/lib/port-selection';
import { NEUTRAL_RING, SwitchPortIcon, VLAN_COLORS, type PortLinkState } from './switch-port-icon';

/**
 * The port map is the front of the switch.
 *
 * Two rows and never more: odd numbers on the top row, even numbers on the bottom
 * row, each port drawn with the operator's own vector, the bottom row turned 180° so
 * the pins point the way they do on the hardware. The map must fit its card without
 * scrolling, so the sockets size themselves from the width they are given rather than
 * from a fixed pixel count — 48 ports, 24 + 24, always in view.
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

/** A numeric label for a port, used as the number on the socket. */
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

/** Split a group into the two physical rows: odd on top, even below. */
export function splitRows(entries: ManagedInterface[]): RowLayout {
  const top: ManagedInterface[] = [];
  const bottom: ManagedInterface[] = [];
  for (const entry of entries) {
    if (portNumberOf(entry.interfaceName) % 2 === 0) bottom.push(entry);
    else top.push(entry);
  }
  return { top, bottom };
}

/** The VLAN colour for a port, from its slot in the palette. */
export function vlanColorOf(vlanId: number | null, palette: Record<number, number>): string | null {
  if (vlanId === null) return null;
  const index = palette[vlanId];
  if (index === undefined) return null;
  return VLAN_COLORS[index % VLAN_COLORS.length];
}

/** Assign a palette slot to every VLAN present, in VLAN-id order. */
export function buildPalette(interfaces: ManagedInterface[]): Record<number, number> {
  const ids = [...new Set(interfaces.map((entry) => entry.vlanId).filter((id): id is number => id !== null))].sort(
    (left, right) => left - right,
  );
  return Object.fromEntries(ids.map((id, index) => [id, index]));
}

export function portStateOf(entry: ManagedInterface): PortLinkState {
  if (entry.adminStatus === 'down') return 'disabled';
  if (entry.operStatus === 'up') return 'up';
  if (entry.operStatus === 'down') return 'down';
  return 'unknown';
}

/** The legend: the body is the VLAN, the opening is the state. */
const legend: { state: PortLinkState; label: string }[] = [
  { state: 'up', label: 'Online' },
  { state: 'down', label: 'Offline' },
  { state: 'disabled', label: 'Disabled' },
  { state: 'unknown', label: 'Unknown' },
];

function PortSocket({
  entry,
  vlanColor,
  macCount,
  selection,
  order,
  isSelected,
  flipped,
  onSelect,
  onOpen,
  onContextMenu,
}: {
  entry: ManagedInterface;
  vlanColor: string | null;
  macCount: number;
  selection: Selection;
  order: string[];
  isSelected: boolean;
  flipped: boolean;
  onSelect: (selection: Selection) => void;
  onOpen: () => void;
  onContextMenu: (event: React.MouseEvent, entry: ManagedInterface) => void;
}) {
  const state = portStateOf(entry);
  const speed = entry.speedMbps === null ? '' : entry.speedMbps >= 1000 ? `${entry.speedMbps / 1000}G` : `${entry.speedMbps}M`;
  return (
    <button
      type="button"
      data-port={entry.interfaceName}
      data-state={state}
      data-vlan={entry.vlanId ?? ''}
      aria-pressed={isSelected}
      aria-label={`Port ${portLabelOf(entry.interfaceName)}, VLAN ${entry.vlanId ?? 'none'}, ${
        state === 'up' ? 'online' : state === 'disabled' ? 'disabled' : state === 'down' ? 'offline' : 'unknown'
      }`}
      title={[
        entry.interfaceName,
        entry.description || 'no description',
        `VLAN ${entry.vlanId ?? '—'} (body colour)`,
        state === 'up' ? 'online' : state === 'disabled' ? 'administratively disabled' : state === 'down' ? 'offline' : 'state unknown',
        entry.speedMbps ? `${entry.speedMbps} Mbps` : 'speed auto',
        entry.duplex || 'duplex auto',
        entry.poeSupported ? `PoE ${entry.poeEnabled ? 'on' : 'off'}` : 'no PoE',
        macCount ? `${macCount} MAC address${macCount === 1 ? '' : 'es'}` : 'no MAC address learned',
      ].join(' · ')}
      className={cn('group flex min-w-0 flex-col items-center rounded transition-colors', isSelected && 'bg-primary/20 ring-1 ring-primary')}
      // The number is drawn on the socket, so no caption competes with it; only the
      // speed stays underneath, and only when the device reported one.
      onClick={(event) => {
        onSelect(clickSelection(selection, order, entry.interfaceName, event));
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey) onOpen();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onSelect(contextSelection(selection, entry.interfaceName));
        onContextMenu(event, entry);
      }}
    >
      <SwitchPortIcon
        label={portLabelOf(entry.interfaceName)}
        state={state}
        vlanColor={vlanColor}
        flipped={flipped}
        title={`Port ${portLabelOf(entry.interfaceName)}, VLAN ${entry.vlanId ?? 'none'}`}
      />
      {speed && <span className="w-full truncate text-center text-[8px] leading-none text-muted-foreground">{speed}</span>}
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
              <span className="size-5">
                <SwitchPortIcon label="" state={entry.state} vlanColor={NEUTRAL_RING} />
              </span>
              {entry.label}
            </span>
          ))}
          <span className="flex items-center gap-1.5">
            <span className="flex items-center gap-0.5">
              {[0, 1, 2].map((slot) => (
                <span key={slot} className="size-5">
                  <SwitchPortIcon label="" state="down" vlanColor={VLAN_COLORS[slot]} />
                </span>
              ))}
            </span>
            body = VLAN
          </span>
        </div>
        <span className="text-[11px] text-muted-foreground">
          {interfaces.length} ports · {groups.length} group{groups.length === 1 ? '' : 's'}
        </span>
      </div>

      {groups.map((group) => {
        const isCollapsed = collapsed[group.key] ?? false;
        const connected = group.entries.filter((entry) => portStateOf(entry) === 'up').length;
        const rows = splitRows(group.entries);
        const devices = group.entries.reduce((sum, entry) => sum + (macCounts?.[entry.interfaceName] ?? 0), 0);
        // One track per column, shared by both rows, so a socket sits directly above
        // the one it is paired with on the hardware.
        const columns = Math.max(rows.top.length, rows.bottom.length) || 1;
        const row = (entries: ManagedInterface[], flipped: boolean) => (
          <div
            className="grid w-full gap-x-0.5"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          >
            {entries.map((entry) => (
              <PortSocket
                key={entry.id}
                entry={entry}
                vlanColor={vlanColorOf(entry.vlanId, palette)}
                macCount={macCounts?.[entry.interfaceName] ?? 0}
                selection={selection}
                order={order}
                isSelected={selected.has(entry.interfaceName)}
                flipped={flipped}
                onSelect={onSelect}
                onOpen={() => onOpen(entry)}
                onContextMenu={(_, target) => onContextMenu(target, { x: 0, y: 0 })}
              />
            ))}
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
                {connected}/{group.entries.length} online
                {devices ? ` · ${devices} devices` : ''}
              </span>
            </button>

            {!isCollapsed && (
              // No horizontal scroll: the sockets share the card's width, so the whole
              // switch is visible at once on any screen. The 160-unit viewBox keeps
              // them sharp at every size.
              <div className="w-full px-2 pb-2 pt-1">
                <div className="flex flex-col gap-y-1">
                  {row(rows.top, false)}
                  {row(rows.bottom, true)}
                </div>
              </div>
            )}
          </div>
        );
      })}
      <p className="text-[10px] text-muted-foreground">
        Odd ports are the top row and even ports the bottom row, drawn as on the switch: the bottom row is the same
        socket turned 180°. The <span className="text-foreground">body</span> is the port&apos;s VLAN, the{' '}
        <span className="text-foreground">opening</span> is whether the port is online, and the{' '}
        <span className="text-foreground">number</span> is the port. Click once to open it · Ctrl-click to add ·
        Shift-click for a range · right-click for actions.
      </p>
    </div>
  );
}

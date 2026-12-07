import { useMemo, useState } from 'react';
import { IconChevronDown, IconChevronRight, IconStack2 } from '@tabler/icons-react';
import type { ManagedInterface } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Selection } from '@/lib/port-selection';
import { clickSelection, contextSelection } from '@/lib/port-selection';
import { NEUTRAL_RING, SwitchPortIcon, VLAN_COLOR_VARS, type PortLinkState } from './switch-port-icon';

/**
 * The port map is the front of the switch.
 *
 * Two rows and never more: odd numbers on the top row, even numbers on the bottom
 * row. The number is printed outside the socket — above it on the top row, below it
 * on the bottom row — so it is upright on both rows while the sockets themselves are
 * turned, which is the orientation the operator confirmed.
 *
 * Every group is drawn with the same socket width, measured once from the widest
 * group, so opening a second group does not silently change the size of the ports in
 * the first one.
 *
 * Two colours are in play and they mean different things: the **number** carries the
 * port's VLAN colour, and the **socket face** is metal until the port is selected,
 * when it turns selection blue. The colour belongs to the VLAN — the socket belongs
 * to the selection, which is the only thing the operator changes by clicking.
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

/** A numeric label for a port, used as the number next to a socket. */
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

/** The widest row of any group: the one that has to fit, and the one that sets the size. */
export function columnCountOf(groups: PortGroup[]): number {
  return groups.reduce((widest, group) => {
    const rows = splitRows(group.entries);
    return Math.max(widest, rows.top.length, rows.bottom.length);
  }, 1);
}

/**
 * The VLAN colour for a port, from its slot in the palette.
 *
 * The value is a themed CSS variable, not a fixed hex: the same slot is a bright hue
 * on the dark page and a deeper one on the light page.
 */
export function vlanColorOf(vlanId: number | null, palette: Record<number, number>): string | null {
  if (vlanId === null) return null;
  const index = palette[vlanId];
  if (index === undefined) return null;
  return VLAN_COLOR_VARS[index % VLAN_COLOR_VARS.length];
}

/** Is this VLAN the one the operator asked to see highlighted, and does such a VLAN exist? */
export function isVlanEmphasised(vlanId: number | null, emphasis: number | null): boolean {
  return emphasis !== null && vlanId === emphasis;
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

const legend: { state: PortLinkState; label: string }[] = [
  { state: 'up', label: 'Online' },
  { state: 'down', label: 'Offline' },
  { state: 'disabled', label: 'Disabled' },
  { state: 'unknown', label: 'Unknown' },
];

function PortSocket({
  entry,
  vlanColor,
  dimmed,
  selection,
  order,
  isSelected,
  flipped,
  labelBelow,
  onSelect,
  onContextMenu,
}: {
  entry: ManagedInterface;
  /** The port's VLAN colour, painted on the number outside the socket. */
  vlanColor: string | null;
  /** True while a different VLAN is being highlighted from the key. */
  dimmed: boolean;
  selection: Selection;
  order: string[];
  isSelected: boolean;
  flipped: boolean;
  /** The number goes under the socket on the bottom row and above it on the top row. */
  labelBelow: boolean;
  onSelect: (selection: Selection) => void;
  onContextMenu: (event: React.MouseEvent, entry: ManagedInterface) => void;
}) {
  const state = portStateOf(entry);
  const label = (
    <span
      className={cn(
        'block w-full truncate text-center font-mono text-[11px] font-semibold leading-none',
        // A port with no VLAN of its own keeps the muted text colour rather than
        // borrowing a palette slot it does not have.
        !vlanColor && (state === 'up' ? 'text-success' : 'text-muted-foreground'),
      )}
      style={vlanColor ? { color: vlanColor } : undefined}
    >
      {portLabelOf(entry.interfaceName)}
    </span>
  );
  /**
   * The address behind the port, printed under its number.
   *
   * Reported requirement: a read should bring the IP addresses in and tie them to the
   * ports, so the map answers "what is plugged in here" without opening anything. Only
   * the first address is printed — a port can hold several, and the full list lives in
   * the details pop-up.
   */
  const address = entry.addresses?.[0]?.ip ?? '';
  const addressLabel = address ? (
    <span className="block w-full truncate text-center font-mono text-[9px] leading-tight text-info">{address}</span>
  ) : null;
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
        `VLAN ${entry.vlanId ?? '—'}`,
        state === 'up' ? 'online' : state === 'disabled' ? 'administratively disabled' : state === 'down' ? 'offline' : 'state unknown',
        entry.speedMbps ? `${entry.speedMbps} Mbps` : 'speed auto',
        address || 'no address resolved',
        'Right-click for actions and details',
      ].join(' · ')}
      className={cn(
        'group flex min-w-0 flex-col items-center gap-0.5 rounded-sm transition-opacity',
        // The selection is read off the socket itself, so the cell needs no frame
        // of its own: a ring around the button only added a second outline.
        isSelected && 'bg-primary/10',
        // Highlighting one VLAN dims the others instead of removing them, so the
        // shape of the switch stays recognisable while the answer is legible.
        dimmed && 'opacity-30',
      )}
      onClick={(event) => onSelect(clickSelection(selection, order, entry.interfaceName, event))}
      onDoubleClick={() => undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        onSelect(contextSelection(selection, entry.interfaceName));
        onContextMenu(event, entry);
      }}
    >
      {!labelBelow && label}
      {!labelBelow && addressLabel}
      <SwitchPortIcon
        state={state}
        selected={isSelected}
        flipped={flipped}
        title={`Port ${portLabelOf(entry.interfaceName)}, VLAN ${entry.vlanId ?? 'none'}`}
      />
      {labelBelow && label}
      {labelBelow && addressLabel}
    </button>
  );
}

type Props = {
  interfaces: ManagedInterface[];
  selection: Selection;
  onSelect: (selection: Selection) => void;
  onOpen: (entry: ManagedInterface) => void;
  onContextMenu: (entry: ManagedInterface, point: { x: number; y: number }) => void;
};

export function PortMap({ interfaces, selection, onSelect, onOpen, onContextMenu }: Props) {
  void onOpen;
  // Clicking a VLAN in the key does not select anything by itself: it dims the ports
  // that are not in that VLAN, so the answer to "where does VLAN 20 live" is the
  // whole map with one VLAN lit. Clicking the same entry again clears it. It is kept
  // here rather than in the parent because nothing outside the map reads it.
  const [emphasis, setEmphasis] = useState<number | null>(null);
  const groups = useMemo(() => buildGroups(interfaces), [interfaces]);
  const order = useMemo(() => interfaces.map((entry) => entry.interfaceName), [interfaces]);
  const palette = useMemo(() => buildPalette(interfaces), [interfaces]);
  const columns = useMemo(() => columnCountOf(groups), [groups]);
  // One group at a time, as asked, and the first one starts open so the page is not
  // a list of collapsed headers on a switch nobody has touched.
  const [openKey, setOpenKey] = useState<string | null>(() => groups[0]?.key ?? null);
  const selected = useMemo(() => new Set(selection.selected), [selection.selected]);

  const vlanLegend = useMemo(() => {
    const ids = [...new Set(interfaces.map((entry) => entry.vlanId).filter((id): id is number => id !== null))].sort(
      (left, right) => left - right,
    );
    return ids.map((id) => ({ id, color: vlanColorOf(id, palette) ?? NEUTRAL_RING }));
  }, [interfaces, palette]);

  if (!interfaces.length) {
    return (
      <div className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
        This switch has not reported its ports yet. Use <span className="font-medium">Read device</span> to collect them;
        the map is generated from what the switch reports.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          {legend.map((entry) => (
            <span key={entry.state} className="flex items-center gap-1.5">
              <span className="size-4">
                <SwitchPortIcon state={entry.state} />
              </span>
              {entry.label}
            </span>
          ))}
        </div>
        <span className="text-[11px] text-muted-foreground">
          {interfaces.length} ports · {groups.length} group{groups.length === 1 ? '' : 's'}
        </span>
      </div>

      {/* The VLAN key: the colour stands in front of the number it is painted on,
          so the two are read together. Each entry is a button — pressing it lights the
          ports of that VLAN (and the VLAN they belong to) and dims the rest, which is
          the question the key exists to answer. */}
      {vlanLegend.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded border border-border bg-secondary/20 px-2 py-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">VLAN</span>
          {vlanLegend.map((vlan) => {
            const ports = interfaces.filter((entry) => entry.vlanId === vlan.id).length;
            const active = emphasis === vlan.id;
            return (
              <button
                type="button"
                key={vlan.id}
                aria-pressed={active}
                onClick={() => setEmphasis(active ? null : vlan.id)}
                title={
                  active
                    ? `Stop highlighting VLAN ${vlan.id}`
                    : `Highlight the ${ports} port${ports === 1 ? '' : 's'} in VLAN ${vlan.id}`
                }
                className={cn(
                  'flex items-center gap-1 rounded border px-1.5 py-0.5 transition-colors',
                  active
                    ? 'border-primary bg-primary/15 text-foreground'
                    : 'border-border/70 bg-background/60 text-foreground/80 hover:border-primary/50 hover:bg-primary/10',
                )}
              >
                <span className="size-2.5 rounded-sm" style={{ backgroundColor: vlan.color }} />
                <span className="font-mono text-[10px] font-semibold">{vlan.id}</span>
                <span className="text-[9px] text-muted-foreground">
                  {ports} port{ports === 1 ? '' : 's'}
                </span>
              </button>
            );
          })}
          {emphasis !== null && (
            <button
              type="button"
              className="ml-1 rounded px-1 text-[9px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              onClick={() => setEmphasis(null)}
            >
              clear highlight
            </button>
          )}
        </div>
      )}

      {groups.map((group) => {
        const isOpen = openKey === group.key;
        const connected = group.entries.filter((entry) => portStateOf(entry) === 'up').length;
        const rows = splitRows(group.entries);
        // The same tracks for every group and both rows: a port is always the same
        // size, whichever group is open.
        const row = (entries: ManagedInterface[], flipped: boolean, above: boolean) => (
          <div
            className="grid"
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              // Room between the sockets, not between the rows: with the numbers
              // above and below, rows already have their own spacing.
              columnGap: '6px',
              rowGap: 0,
            }}
          >
            {entries.map((entry) => (
              <PortSocket
                key={entry.id}
                entry={entry}
                vlanColor={vlanColorOf(entry.vlanId, palette)}
                dimmed={emphasis !== null && entry.vlanId !== emphasis}
                selection={selection}
                order={order}
                isSelected={selected.has(entry.interfaceName)}
                flipped={flipped}
                labelBelow={!above}
                onSelect={onSelect}
                onContextMenu={(event, target) => onContextMenu(target, { x: event.clientX, y: event.clientY })}
              />
            ))}
          </div>
        );
        return (
          <div key={group.key} className="rounded-lg border border-border bg-secondary/10">
            <button
              type="button"
              aria-expanded={isOpen}
              className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-accent/30"
              onClick={() => setOpenKey(isOpen ? null : group.key)}
            >
              <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold">
                {isOpen ? <IconChevronDown className="size-3.5" /> : <IconChevronRight className="size-3.5" />}
                <IconStack2 className="size-3.5 text-primary" />
                <span className="truncate font-mono">{group.label}</span>
              </span>
              <span className="shrink-0 text-[10px] text-muted-foreground">
                {connected}/{group.entries.length} online
              </span>
            </button>

            {isOpen && (
              <div className="w-full px-2 pb-2 pt-1">
                {/*
                  Both sockets are turned 180° from the drawing as supplied: the top
                  row is the rotated one and the bottom row keeps the drawing's own
                  orientation (180° + 180° = 0°). That is what the operator reported
                  as correct, so it is not a guess.
                */}
                {row(rows.top, true, true)}
                {row(rows.bottom, false, false)}
              </div>
            )}
          </div>
        );
      })}
      <p className="text-[10px] text-muted-foreground">
        The number is the port and its colour is its VLAN (see the key above); the socket is drawn blue while the port is
        selected, and its opening is whether the port is online. The number is above the top row and below the bottom
        row. Click to select · Ctrl-click to add · Shift-click for a range · right-click for actions and{' '}
        <span className="text-foreground">View details</span>.
      </p>
    </div>
  );
}

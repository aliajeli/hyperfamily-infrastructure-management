import { useMemo, useState } from 'react';
import { IconChevronDown, IconChevronRight, IconStack2 } from '@tabler/icons-react';
import type { ManagedInterface } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Selection } from '@/lib/port-selection';
import { clickSelection, contextSelection } from '@/lib/port-selection';
import { primaryAddressOf } from '@/lib/port-address';
import { NEUTRAL_RING, VLAN_COLOR_VARS, type PortLinkState } from './port-palette';

/**
 * The port map, redrawn as a card per port.
 *
 * Why it changed (reported): the socket drawing carried the status, but the three
 * facts the operator actually reads — the number, its VLAN and the address behind it —
 * were printed at 9–11px around a picture, so they were the smallest thing on the page
 * and the address was often simply missing. A drawing of a socket is also the same
 * shape whether or not anything is plugged into it.
 *
 * So a port is now a **card**, and each of the four facts has its own place on it:
 *
 *   - a **status bar** down the left edge, green/amber/grey, plus a small dot next to
 *     the number: the state is the first thing seen and needs no legend;
 *   - the **number**, in a monospaced badge, printed large;
 *   - the **VLAN**, as a filled chip in that VLAN's own colour — the same colour also
 *     tints the card's top edge, so VLAN 30 is recognisable across the whole map;
 *   - the **IP**, monospaced, on its own line, and when it is absent the line says
 *     "no address" instead of leaving a gap (an empty line reads as a bug; a stated
 *     absence is information).
 *
 * The socket vector is gone: with a card, the vector was decoration competing with the
 * text. The link state it used to encode is now the bar and the dot.
 *
 * The physical layout is kept exactly: odd numbers on the top row, even numbers below,
 * one group open at a time, and every group drawn with the same column width.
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

/** A numeric label for a port, used as the number printed on the card. */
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

/** The word printed for a state, so the colour is never the only carrier. */
export function stateLabelOf(state: PortLinkState): string {
  return state === 'up' ? 'Online' : state === 'down' ? 'Offline' : state === 'disabled' ? 'Disabled' : 'Unknown';
}

const legend: { state: PortLinkState; label: string }[] = [
  { state: 'up', label: 'Online' },
  { state: 'down', label: 'Offline' },
  { state: 'disabled', label: 'Disabled' },
  { state: 'unknown', label: 'Unknown' },
];

/**
 * The status colour of a port, as class names.
 *
 * Written out rather than composed from a template string: Tailwind only emits the
 * classes it can see in the source, and ``bg-${state}`` emits nothing.
 */
const STATE_STYLES: Record<PortLinkState, { bar: string; dot: string; text: string; ring: string }> = {
  up: { bar: 'bg-success', dot: 'bg-success', text: 'text-success', ring: 'border-success/40' },
  down: { bar: 'bg-muted-foreground/40', dot: 'bg-muted-foreground/50', text: 'text-muted-foreground', ring: 'border-border' },
  disabled: { bar: 'bg-warning', dot: 'bg-warning', text: 'text-warning', ring: 'border-warning/40' },
  unknown: { bar: 'bg-border', dot: 'bg-border', text: 'text-muted-foreground', ring: 'border-border' },
};

function PortCard({
  entry,
  vlanColor,
  dimmed,
  selection,
  order,
  isSelected,
  onSelect,
  onContextMenu,
}: {
  entry: ManagedInterface;
  /** The port's VLAN colour, painted on its chip and as the card's top edge. */
  vlanColor: string | null;
  /** True while a different VLAN is being highlighted from the key. */
  dimmed: boolean;
  selection: Selection;
  order: string[];
  isSelected: boolean;
  onSelect: (selection: Selection) => void;
  onContextMenu: (event: React.MouseEvent, entry: ManagedInterface) => void;
}) {
  const state = portStateOf(entry);
  const tone = STATE_STYLES[state];
  /**
   * The address behind the port.
   *
   * Reported requirement: a read should bring the addresses in and tie them to the
   * ports, so the map answers "what is plugged in here" without opening anything. Only
   * the first address is printed — a port can hold several and the full list is in the
   * details pop-up — and a port with none says so, rather than showing a blank line.
   */
  const found = primaryAddressOf(entry);
  const address = found ? { ip: found.ip, label: found.label } : null;
  const fromCamera = found?.source === 'camera' || found?.source === 'name';
  const number = portLabelOf(entry.interfaceName);

  return (
    <button
      type="button"
      data-port={entry.interfaceName}
      data-state={state}
      data-vlan={entry.vlanId ?? ''}
      data-ip={address?.ip ?? ''}
      aria-pressed={isSelected}
      aria-label={`Port ${number}, VLAN ${entry.vlanId ?? 'none'}, ${stateLabelOf(state)}${
        address ? `, address ${address.ip}` : ', no address'
      }`}
      title={[
        entry.interfaceName,
        entry.description || 'no description',
        `VLAN ${entry.vlanId ?? '—'}`,
        stateLabelOf(state),
        entry.speedMbps ? `${entry.speedMbps} Mbps` : 'speed auto',
        address ? `${address.ip}${address.label ? ` (${address.label})` : ''}` : 'no address resolved',
        'Right-click for actions and details',
      ].join(' · ')}
      className={cn(
        'group relative flex min-w-0 flex-col overflow-hidden rounded-md border bg-card text-left transition',
        'hover:border-primary/60 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
        isSelected ? 'border-primary ring-1 ring-primary/60' : tone.ring,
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
      {/* The top edge is the VLAN, so a VLAN is a band across the map. */}
      <span
        aria-hidden
        className="block h-[3px] w-full"
        style={{ backgroundColor: vlanColor ?? 'var(--border)' }}
      />
      {/* The status bar: the state, in colour, on every card. */}
      <span aria-hidden className={cn('absolute bottom-0 left-0 top-[3px] w-[3px]', tone.bar)} />

      <span className="flex min-w-0 flex-col gap-1 py-1.5 pl-2.5 pr-1.5">
        <span className="flex min-w-0 items-center justify-between gap-1">
          <span className="flex min-w-0 items-center gap-1">
            <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tone.dot)} />
            <span className="truncate font-mono text-[13px] font-semibold leading-none text-foreground">{number}</span>
          </span>
          <span
            className={cn(
              'shrink-0 rounded px-1 py-px font-mono text-[9px] font-semibold leading-none',
              vlanColor ? 'text-foreground' : 'text-muted-foreground',
            )}
            style={vlanColor ? { backgroundColor: `color-mix(in srgb, ${vlanColor} 22%, transparent)` } : undefined}
            title={entry.vlanId === null ? 'No VLAN reported for this port' : `VLAN ${entry.vlanId}`}
          >
            {entry.vlanId === null ? '—' : `V${entry.vlanId}`}
          </span>
        </span>
        <span
          className={cn(
            'block w-full truncate font-mono text-[10px] leading-tight',
            address ? 'text-info' : 'text-muted-foreground/70',
          )}
          title={address ? `${address.ip}${address.label ? ` · ${address.label}` : ''}` : 'No address resolved for this port'}
        >
          {address ? address.ip : 'no address'}
        </span>
        <span className={cn('block truncate text-[9px] leading-none', tone.text)}>
          {stateLabelOf(state)}
          {fromCamera && <span className="text-muted-foreground"> · camera</span>}
        </span>
      </span>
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

  const online = interfaces.filter((entry) => portStateOf(entry) === 'up').length;
  const withAddress = interfaces.filter((entry) => (entry.addresses?.length ?? 0) > 0).length;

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
      {/* Summary first: four numbers that answer the whole page before a single card
          is read. A card is the detail, not the headline. */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          { label: 'Ports', value: String(interfaces.length) },
          { label: 'Online', value: String(online), tone: 'text-success' },
          { label: 'VLANs', value: String(vlanLegend.length) },
          { label: 'With an address', value: String(withAddress), tone: withAddress ? 'text-info' : undefined },
        ].map((stat) => (
          <div key={stat.label} className="rounded-lg border border-border bg-secondary/20 px-2.5 py-1.5">
            <div className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{stat.label}</div>
            <div className={cn('font-mono text-base font-semibold leading-tight', stat.tone ?? 'text-foreground')}>
              {stat.value}
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          {legend.map((entry) => (
            <span key={entry.state} className="flex items-center gap-1.5">
              <span className={cn('size-2 rounded-sm', STATE_STYLES[entry.state].bar)} />
              {entry.label}
            </span>
          ))}
        </div>
        <span className="text-[11px] text-muted-foreground">
          {groups.length} group{groups.length === 1 ? '' : 's'}
        </span>
      </div>

      {/* The VLAN key: a chip in the VLAN's own colour, in front of the count of
          ports that carry it. Each entry is a button — pressing it lights the ports of
          that VLAN and dims the rest, which is the question the key exists to answer. */}
      {vlanLegend.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-secondary/20 px-2 py-1.5">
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
                  'flex items-center gap-1 rounded-md border px-1.5 py-0.5 transition-colors',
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
        // The same tracks for every group and both rows: a card is always the same
        // size, whichever group is open.
        const row = (entries: ManagedInterface[], rowLabel: string) => (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-[9px] uppercase tracking-wide text-muted-foreground">{rowLabel}</span>
              <span className="h-px flex-1 bg-border/60" />
            </div>
            <div
              className="grid gap-1.5"
              style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
            >
              {entries.map((entry) => (
                <PortCard
                  key={entry.id}
                  entry={entry}
                  vlanColor={vlanColorOf(entry.vlanId, palette)}
                  dimmed={emphasis !== null && entry.vlanId !== emphasis}
                  selection={selection}
                  order={order}
                  isSelected={selected.has(entry.interfaceName)}
                  onSelect={onSelect}
                  onContextMenu={(event, target) => onContextMenu(target, { x: event.clientX, y: event.clientY })}
                />
              ))}
            </div>
          </div>
        );
        return (
          <div key={group.key} className="rounded-lg border border-border bg-secondary/10">
            <button
              type="button"
              aria-expanded={isOpen}
              className="flex w-full items-center justify-between gap-2 rounded-t-lg px-3 py-1.5 text-left hover:bg-accent/30"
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
              <div className="flex w-full flex-col gap-2 px-2 pb-2 pt-1">
                {/* Odd numbers on the top row, even on the bottom: the physical order
                    of a 48-port face, kept from the drawing that preceded this. */}
                {row(rows.top, 'odd')}
                {row(rows.bottom, 'even')}
              </div>
            )}
          </div>
        );
      })}
      <p className="text-[10px] text-muted-foreground">
        Each card is one port: the bar and dot are the link state, the number is the port, the chip is its VLAN and
        the line under it is the address found on that port (a read supplies them; <span className="text-foreground">camera</span>{' '}
        marks an address that came from the NVR rather than from the switch). Click to select · Ctrl-click to add ·
        Shift-click for a range · right-click for actions and <span className="text-foreground">View details</span>.
      </p>
    </div>
  );
}

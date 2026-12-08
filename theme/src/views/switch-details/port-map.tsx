import { useMemo, useState } from 'react';
import { IconChevronDown, IconChevronRight, IconSearch, IconStack2, IconX } from '@tabler/icons-react';
import type { ManagedInterface } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Selection } from '@/lib/port-selection';
import { clickSelection, contextSelection } from '@/lib/port-selection';
import { primaryAddressOf } from '@/lib/port-address';
import { NEUTRAL_RING, VLAN_COLOR_VARS, type PortLinkState } from './port-palette';

/**
 * The port map: the front of the switch, drawn for someone who has to read 48 ports.
 *
 * ## What was wrong
 *
 * The previous version drew a vector socket per port, with the number, VLAN and address
 * printed in 9–11px type around the drawing. Three problems, and they are the ones that
 * were reported:
 *
 *  1. the smallest text on the page was the text that matters (number, VLAN, IP), while
 *     the largest thing was a picture that carried one fact — the link state;
 *  2. the address was usually absent, so a third of every card was empty;
 *  3. 24 columns of a socket cannot hold an address: at 1440px with the sidebar the map
 *     has about 1100px, which is **23px per port**. A 13-character IPv4 dotted quad
 *     needs roughly 85px to be legible. No typography fixes that; the *layout* has to.
 *
 * ## The design
 *
 * A port is an information card, not a picture. The four facts the operator reads are
 * arranged in a fixed hierarchy, largest first:
 *
 * ```
 *  ▔▔▔▔▔▔▔▔▔▔▔▔  the VLAN as a band across the top edge
 *  ▍ ● 7   V30   ▍  the number (14px, bold, monospaced) and the VLAN as a chip
 *  ▍ 192.168.30.64 the address, 11px monospaced, on its own line
 *  ▍ Online · 1G  the state in words, and the link speed
 * ```
 *
 * The status is carried **three ways**: a 3px rail down the left edge, a dot beside the
 * number, and the word itself. Colour is never the only carrier, which is what makes the
 * map readable for someone who cannot separate the hues.
 *
 * ## Two densities, because one cannot do both jobs
 *
 * The physical face of a 48-port switch is 2 × 24 — that shape is worth keeping, and at
 * that width nothing but a number fits in a cell. So the map has two modes and the
 * operator picks:
 *
 *   - **Detail** (default): cards of at least 96px, so **every field is legible**. The
 *     cards keep the physical reading order — odd numbers first, then even — but wrap to
 *     as many rows as the width allows instead of pretending to be 24 narrow columns.
 *   - **Face**: the exact physical arrangement, 24 narrow cells per row, number + VLAN +
 *     status only. This is the mode for "is anything unplugged on this switch".
 *
 * The choice is remembered in `localStorage`, because it is a preference, not a state.
 *
 * ## Reading the whole switch before reading one port
 *
 * Above the grid: four counts, and a **proportional status bar** — one bar whose segments
 * are online / offline / disabled / unknown, so the health of the switch is a shape before
 * it is a number. Then a search that filters by port, description, VLAN or address, and
 * the VLAN key, which both explains the colours and highlights one VLAN across the map.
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

/** The widest row of any group: the one that has to fit in the compact face. */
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

/**
 * Does this port match a search string?
 *
 * The search covers what an operator actually types when hunting a port: the number
 * (`7`, `gi0/7`), the description on the port, the VLAN, or an address (`30.`).
 * Exported so the matching rule is tested without a browser.
 */
export function matchesQuery(entry: ManagedInterface, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    entry.interfaceName,
    portLabelOf(entry.interfaceName),
    entry.description,
    entry.vlanId === null ? '' : `vlan ${entry.vlanId}`,
    entry.vlanId === null ? '' : String(entry.vlanId),
    ...(entry.manual ? [entry.manual.name, entry.manual.ip_address] : []),
    ...(entry.addresses ?? []).flatMap((address) => [address.ip, address.label, address.source]),
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(needle);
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
const STATE_STYLES: Record<PortLinkState, { bar: string; dot: string; text: string; surface: string }> = {
  up: { bar: 'bg-success', dot: 'bg-success', text: 'text-success', surface: 'border-success/25' },
  down: { bar: 'bg-muted-foreground/35', dot: 'bg-muted-foreground/45', text: 'text-muted-foreground', surface: 'border-border' },
  disabled: { bar: 'bg-warning', dot: 'bg-warning', text: 'text-warning', surface: 'border-warning/30' },
  unknown: { bar: 'bg-border', dot: 'bg-border', text: 'text-muted-foreground', surface: 'border-border' },
};

/** `1000` → `1G`, `100` → `100M`; a speed the switch did not report says nothing. */
function speedLabelOf(speedMbps: number | null): string {
  if (!speedMbps) return '';
  if (speedMbps >= 1000) return `${speedMbps / 1000}G`;
  return `${speedMbps}M`;
}

/**
 * The four numbers and the proportional bar.
 *
 * A single bar of segments answers "how is this switch doing" in the time it takes to
 * look, before any of the 48 cards is read; the counts beside it give the same facts
 * exactly, for the operator who needs the number and not the impression.
 */
function Overview({ interfaces }: { interfaces: ManagedInterface[] }) {
  const counts = useMemo(() => {
    const total = interfaces.length;
    const byState: Record<PortLinkState, number> = { up: 0, down: 0, disabled: 0, unknown: 0 };
    for (const entry of interfaces) byState[portStateOf(entry)] += 1;
    const withAddress = interfaces.filter((entry) => primaryAddressOf(entry) !== null).length;
    const vlans = new Set(interfaces.map((entry) => entry.vlanId).filter((id): id is number => id !== null)).size;
    return { total, byState, withAddress, vlans };
  }, [interfaces]);

  const tiles = [
    { label: 'Total', value: counts.total, tone: 'text-foreground' },
    { label: 'Online', value: counts.byState.up, tone: 'text-success' },
    { label: 'VLANs', value: counts.vlans, tone: 'text-foreground' },
    {
      label: 'With an address',
      value: counts.withAddress,
      tone: counts.withAddress ? 'text-info' : 'text-muted-foreground',
    },
  ];

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map((tile) => (
          <div
            key={tile.label}
            className="rounded-lg border border-border bg-card px-3 py-2 shadow-sm"
          >
            <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">{tile.label}</div>
            <div className={cn('font-mono text-xl font-semibold leading-tight tabular-nums', tile.tone)}>{tile.value}</div>
          </div>
        ))}
      </div>

      {/* The proportional bar: one segment per state, sized by its share. A state with no
          ports contributes nothing, so the bar is never padded with a zero-width sliver. */}
      <div className="flex h-2 w-full overflow-hidden rounded-full bg-secondary" role="img" aria-label={statusSummary(counts.byState, counts.total)}>
        {legend.map((entry) => {
          const count = counts.byState[entry.state];
          if (!count) return null;
          return (
            <span
              key={entry.state}
              className={cn('h-full', STATE_STYLES[entry.state].bar)}
              style={{ width: `${(count / counts.total) * 100}%` }}
              title={`${entry.label}: ${count} of ${counts.total}`}
            />
          );
        })}
      </div>
    </div>
  );
}

/** The bar's accessible sentence, so the shape is not the only information. */
function statusSummary(byState: Record<PortLinkState, number>, total: number): string {
  return legend
    .filter((entry) => byState[entry.state] > 0)
    .map((entry) => `${byState[entry.state]} ${entry.label.toLowerCase()}`)
    .concat(`of ${total} ports`)
    .join(', ');
}

type CardProps = {
  entry: ManagedInterface;
  vlanColor: string | null;
  dimmed: boolean;
  selection: Selection;
  order: string[];
  isSelected: boolean;
  onSelect: (selection: Selection) => void;
  onContextMenu: (event: React.MouseEvent, entry: ManagedInterface) => void;
};

/**
 * One port, as a card.
 *
 * The same component draws both densities: `detail` adds the address and the speed, and
 * the compact face drops everything but the number, the VLAN and the state. Keeping one
 * component means the two modes cannot drift apart in behaviour — selection, the context
 * menu and the tooltip work identically in both.
 */
function PortCard({ entry, vlanColor, dimmed, selection, order, isSelected, variant, onSelect, onContextMenu }: CardProps & { variant: 'detail' | 'face' }) {
  const state = portStateOf(entry);
  const tone = STATE_STYLES[state];
  const found = primaryAddressOf(entry);
  const fromCamera = found?.source === 'camera' || found?.source === 'name';
  const number = portLabelOf(entry.interfaceName);
  const speed = speedLabelOf(entry.speedMbps);
  const detail = variant === 'detail';

  return (
    <button
      type="button"
      data-port={entry.interfaceName}
      data-state={state}
      data-vlan={entry.vlanId ?? ''}
      data-ip={found?.ip ?? ''}
      data-variant={variant}
      aria-pressed={isSelected}
      aria-label={`Port ${number}, VLAN ${entry.vlanId ?? 'none'}, ${stateLabelOf(state)}${
        found ? `, address ${found.ip}` : ', no address'
      }`}
      title={[
        entry.interfaceName,
        entry.description || 'no description',
        `VLAN ${entry.vlanId ?? '—'}`,
        stateLabelOf(state),
        entry.speedMbps ? `${entry.speedMbps} Mbps` : 'speed auto',
        found ? `${found.ip}${found.label ? ` (${found.label})` : ''}` : 'no address resolved',
        'Right-click for actions and details',
      ].join(' · ')}
      className={cn(
        'group relative flex min-w-0 flex-col overflow-hidden rounded-md border bg-card text-left shadow-sm transition',
        'hover:z-10 hover:-translate-y-px hover:border-primary/60 hover:shadow-md',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
        isSelected ? 'border-primary ring-1 ring-primary/60' : tone.surface,
        dimmed && 'opacity-25',
      )}
      onClick={(event) => onSelect(clickSelection(selection, order, entry.interfaceName, event))}
      onDoubleClick={() => undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        onSelect(contextSelection(selection, entry.interfaceName));
        onContextMenu(event, entry);
      }}
    >
      {/* The VLAN band: the same colour across every port of a VLAN, so a VLAN is a
          stripe on the map and a port's VLAN is readable without reading the chip. */}
      <span aria-hidden className="block h-[3px] w-full" style={{ backgroundColor: vlanColor ?? 'var(--border)' }} />
      {/* The status rail. */}
      <span aria-hidden className={cn('absolute bottom-0 left-0 top-[3px] w-[3px]', tone.bar)} />

      <span className={cn('flex min-w-0 flex-col gap-1 pl-2.5 pr-2', detail ? 'py-2' : 'py-1.5')}>
        <span className="flex min-w-0 items-center justify-between gap-1">
          <span className="flex min-w-0 items-center gap-1">
            <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tone.dot)} />
            <span
              className={cn(
                'truncate font-mono font-semibold leading-none text-foreground',
                detail ? 'text-base' : 'text-[11px]',
              )}
            >
              {number}
            </span>
          </span>
          <span
            className={cn(
              'shrink-0 rounded font-mono font-semibold leading-none',
              detail ? 'px-1 py-0.5 text-[10px]' : 'px-0.5 py-px text-[8px]',
              vlanColor ? 'text-foreground' : 'text-muted-foreground',
            )}
            style={vlanColor ? { backgroundColor: `color-mix(in srgb, ${vlanColor} 20%, transparent)` } : undefined}
            title={entry.vlanId === null ? 'No VLAN reported for this port' : `VLAN ${entry.vlanId}`}
          >
            {entry.vlanId === null ? '—' : `V${entry.vlanId}`}
          </span>
        </span>

        {detail && (
          <>
            {/* The address, on its own line at a size that can be read: this is the
                field the map exists to show, and it is never truncated to a gap. */}
            <span
              className={cn(
                'block w-full truncate font-mono text-[11px] leading-tight tabular-nums',
                found ? 'text-info' : 'text-muted-foreground/60',
              )}
              title={found ? `${found.ip}${found.label ? ` · ${found.label}` : ''}` : 'No address resolved for this port'}
            >
              {found ? found.ip : 'no address'}
            </span>
            <span className="flex min-w-0 items-center gap-1 text-[9px] leading-none">
              <span className={cn('truncate', tone.text)}>{stateLabelOf(state)}</span>
              {speed && <span className="text-muted-foreground">· {speed}</span>}
              {fromCamera && <span className="truncate text-muted-foreground">· camera</span>}
            </span>
          </>
        )}
      </span>
    </button>
  );
}

/** A section label between rows, so the odd/even reading order is stated, not implied. */
function RowLabel({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="font-mono text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">{text}</span>
      <span className="h-px flex-1 bg-border/60" />
    </div>
  );
}

type Props = {
  interfaces: ManagedInterface[];
  selection: Selection;
  onSelect: (selection: Selection) => void;
  onOpen: (entry: ManagedInterface) => void;
  onContextMenu: (entry: ManagedInterface, point: { x: number; y: number }) => void;
};

/** Where the density preference is remembered. A missing/failing store is not an error. */
const DENSITY_KEY = 'hf.portMap.density';
export type PortMapDensity = 'detail' | 'face';

function storedDensity(): PortMapDensity {
  try {
    return window.localStorage.getItem(DENSITY_KEY) === 'face' ? 'face' : 'detail';
  } catch {
    return 'detail';
  }
}

export function PortMap({ interfaces, selection, onSelect, onOpen, onContextMenu }: Props) {
  void onOpen;
  // Clicking a VLAN in the key does not select anything by itself: it dims the ports
  // that are not in that VLAN, so the answer to "where does VLAN 20 live" is the whole
  // map with one VLAN lit. Clicking the same entry again clears it.
  const [emphasis, setEmphasis] = useState<number | null>(null);
  const [density, setDensity] = useState<PortMapDensity>(storedDensity);
  const [query, setQuery] = useState('');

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

  const changeDensity = (next: PortMapDensity) => {
    setDensity(next);
    try {
      window.localStorage.setItem(DENSITY_KEY, next);
    } catch {
      /* a browser that refuses storage still gets the mode for this visit */
    }
  };

  const visible = interfaces.filter((entry) => matchesQuery(entry, query));

  return (
    <div className="flex flex-col gap-3">
      <Overview interfaces={interfaces} />

      {/* The toolbar: what the map is showing, how to change it, and how to find one
          port among 48. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          {legend.map((entry) => (
            <span key={entry.state} className="flex items-center gap-1.5">
              <span className={cn('size-2 rounded-sm', STATE_STYLES[entry.state].bar)} />
              {entry.label}
            </span>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative">
            <IconSearch className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Find a port, VLAN or address"
              aria-label="Find a port, VLAN or address"
              className="h-7 w-48 rounded-md border border-border bg-card pl-7 pr-6 text-[11px] text-foreground placeholder:text-muted-foreground/70 focus:border-primary/60 focus:outline-none focus:ring-1 focus:ring-primary/40"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear the search"
                onClick={() => setQuery('')}
                className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <IconX className="size-3" />
              </button>
            )}
          </label>

          {/* The density switch. Two modes, both honest about what they can show. */}
          <div className="flex items-center rounded-md border border-border bg-card p-0.5" role="group" aria-label="Port density">
            {(['detail', 'face'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={density === mode}
                onClick={() => changeDensity(mode)}
                title={
                  mode === 'detail'
                    ? 'Every field legible: number, VLAN, state and address'
                    : 'The physical face: 24 ports per row, number and VLAN only'
                }
                className={cn(
                  'rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                  density === mode
                    ? 'bg-primary/15 text-foreground'
                    : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                )}
              >
                {mode === 'detail' ? 'Detail' : 'Face'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* The VLAN key: a chip in the VLAN's own colour, in front of the count of ports
          that carry it. Pressing one lights that VLAN and dims the rest. */}
      {vlanLegend.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">VLAN</span>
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

      {query && (
        <p className="text-[11px] text-muted-foreground">
          {visible.length === 0
            ? 'No port matches that. Clear the search to see the whole switch.'
            : `${visible.length} of ${interfaces.length} ports match “${query}”.`}
        </p>
      )}

      {groups.map((group) => {
        const isOpen = openKey === group.key;
        const entries = group.entries.filter((entry) => matchesQuery(entry, query));
        const connected = group.entries.filter((entry) => portStateOf(entry) === 'up').length;
        const rows = splitRows(entries);
        const shared = {
          vlanColor: null as string | null,
          dimmed: false,
          selection,
          order,
        };
        const card = (entry: ManagedInterface) => (
          <PortCard
            key={entry.id}
            entry={entry}
            variant={density}
            vlanColor={vlanColorOf(entry.vlanId, palette)}
            dimmed={emphasis !== null && entry.vlanId !== emphasis}
            selection={shared.selection}
            order={shared.order}
            isSelected={selected.has(entry.interfaceName)}
            onSelect={onSelect}
            onContextMenu={(event, target) => onContextMenu(target, { x: event.clientX, y: event.clientY })}
          />
        );
        return (
          <div key={group.key} className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
            <button
              type="button"
              aria-expanded={isOpen}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-accent/40"
              onClick={() => setOpenKey(isOpen ? null : group.key)}
            >
              <span className="flex min-w-0 items-center gap-2">
                {isOpen ? <IconChevronDown className="size-4 text-muted-foreground" /> : <IconChevronRight className="size-4 text-muted-foreground" />}
                <IconStack2 className="size-4 text-primary" />
                <span className="truncate font-mono text-xs font-semibold">{group.label}</span>
                <span className="shrink-0 rounded-full bg-secondary px-1.5 py-0.5 text-[9px] font-medium text-muted-foreground">
                  {group.entries.length} ports
                </span>
              </span>
              <span className="shrink-0 text-[10px] text-muted-foreground">
                <span className="font-mono font-semibold text-success">{connected}</span> online
              </span>
            </button>

            {isOpen && (
              <div className="flex flex-col gap-3 border-t border-border/70 px-3 pb-3 pt-2.5">
                {entries.length === 0 ? (
                  <p className="py-3 text-center text-[11px] text-muted-foreground">No port in this group matches the search.</p>
                ) : density === 'detail' ? (
                  /* Detail: cards wide enough to be read, in the physical order — odd
                     numbers first, then even — wrapped to the width on offer. */
                  <>
                    <RowLabel text="odd ports" />
                    <div className="grid gap-1.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))' }}>
                      {rows.top.map(card)}
                    </div>
                    <RowLabel text="even ports" />
                    <div className="grid gap-1.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))' }}>
                      {rows.bottom.map(card)}
                    </div>
                  </>
                ) : (
                  /* Face: the exact 2 × 24 arrangement, one narrow cell per port. */
                  <>
                    <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
                      {rows.top.map(card)}
                    </div>
                    <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
                      {rows.bottom.map(card)}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}

      <p className="text-[10px] leading-relaxed text-muted-foreground">
        Every card is one port: the <span className="text-foreground">rail and dot</span> are the link state, the{' '}
        <span className="text-foreground">band and chip</span> are its VLAN, the large number is the port and the line
        under it is the address found there. <span className="text-foreground">Detail</span> shows all four fields;{' '}
        <span className="text-foreground">Face</span> keeps the physical 24-per-row layout for a quick look at what is
        unplugged. An address marked <span className="text-foreground">camera</span> came from the NVR rather than from
        the switch. Click to select · Ctrl-click to add · Shift-click for a range · right-click for actions and{' '}
        <span className="text-foreground">View details</span>.
      </p>
    </div>
  );
}

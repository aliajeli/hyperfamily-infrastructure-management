import { useMemo, useState } from 'react';
import {
  IconChevronDown,
  IconChevronRight,
  IconSearch,
  IconStack2,
  IconX,
} from '@tabler/icons-react';
import type { ManagedInterface } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Selection } from '@/lib/port-selection';
import { clickSelection, contextSelection } from '@/lib/port-selection';
import { primaryAddressOf, sourceSuffix } from '@/lib/port-address';
import { NEUTRAL_RING, VLAN_COLOR_VARS, type PortLinkState } from './port-palette';

/**
 * The port map.
 *
 * ## The idea
 *
 * A switch has two truths, and a good panel shows both without confusing them:
 *
 *  1. **the object** — a 1U box with 48 numbered holes, arranged in pairs, each with an
 *     LED beside it. "Which hole is this cable in" is a question about the object.
 *  2. **the state of the object** — the number, the VLAN, the link, the address, the
 *     description. "What is in that hole" is a question about the data.
 *
 * Earlier versions tried to answer both with one widget and did neither: a drawing of a
 * socket enlarged to card size says "port" and nothing else, and 48 sockets in a row are
 * 23px wide, which cannot hold an address.
 *
 * So the panel is two layers, both always visible:
 *
 * ```
 * ┌ Faceplate ───────────────────────────────────────────────────────────────┐
 * │  ●1 ●3 ●5 ●7 …                    the box, seen from the front:           │
 * │  ●2 ●4 ●6 ●8 …                    LED + number, in physical order        │
 * └──────────────────────────────────────────────────────────────────────────┘
 * ┌ Inspection ──────────────────────────────────────────────────────────────┐
 * │ [1] ● ONLINE  V10  192.168.10.21   uplink to core                        │
 * │ [2] ● OFFLINE V10  no address      spare                                 │
 * └──────────────────────────────────────────────────────────────────────────┘
 * ```
 *
 * The faceplate is a **map** (mouse and keyboard), the inspection grid is a **table of
 * cards** sized by the fields it must show. Clicking either selects; both are the same
 * selection. The faceplate stays complete even when the inspection grid is filtered, so
 * the operator never loses the sense of the whole switch while looking at one port.
 *
 * ## The faceplate, as hardware
 *
 * A 48-port Catalyst is drawn as 24 columns × 2 rows — the numbers run left to right
 * along the top row (odd) and back along the bottom (even), exactly as the silkscreen
 * reads. Each column is one **port pair**: a metal housing, two jacks, two LEDs. The LED
 * is the link light (green = up, amber = disabled, dark = down), which is the one thing a
 * physical switch tells you without a console.
 *
 * ## What each fact is bound to
 *
 * | fact        | faceplate            | inspection grid                  |
 * | ----------- | -------------------- | -------------------------------- |
 * | link state  | LED colour + a ring  | a dot, the word, a left rail     |
 * | port number | the silkscreen       | 32px plate, monospaced           |
 * | VLAN        | a bar under the jack | `V10` chip in the VLAN's colour  |
 * | address     | — (it cannot: 23px)  | its own column, monospaced       |
 * | description | —                    | its own column, truncating       |
 *
 * Nothing is claimed twice in the same form: the faceplate is not asked to show an
 * address, and the grid does not pretend to be the hardware.
 */

/** One address the switch learned on a port, as the port map prints it. */
export type MacOnPort = { mac: string; vlanId: number | null; entryType: string };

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

/** A numeric label for a port: `GigabitEthernet0/12` → `12`. */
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

/**
 * Is this a copper access port rather than an uplink, a SFP cage or a stack port?
 *
 * The faceplate draws pairs for the access ports. An uplink or a fibre module is not
 * part of that silkscreen — it lives in its own group (`Gi0/49` and above on a 48-port
 * switch, or `Te1/1/1`) — so it keeps its own group rather than being squeezed into a
 * pair with a copper port it has nothing to do with.
 */
export function isAccessPortName(name: string): boolean {
  return /^(?:gi|fa|et|eth|gigabit|fastethernet|ethernet)/i.test(name.replace(/[^a-z0-9/.:-]/gi, ''));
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

/** The width of one column of the faceplate: a pair of jacks, as on a 48-port switch. */
export const JACK_WIDTH = 30;

export type RowLayout = {
  /** Odd numbers: the top row of the faceplate. */
  top: ManagedInterface[];
  /** Even numbers: the bottom row of the faceplate. */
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

/** The widest row of any group: the one that sets how many columns the faceplate draws. */
export function columnCountOf(groups: PortGroup[]): number {
  return groups.reduce((widest, group) => {
    const rows = splitRows(group.entries);
    return Math.max(widest, rows.top.length, rows.bottom.length);
  }, 1);
}

/**
 * The groups that start hidden: everything except the one with the most ports.
 *
 * Reported requirement: on the GROUPS row the group with the most members is shown by default and
 * the rest start hidden, so a stack whose map is mostly empty does not bury the module that is
 * actually populated. Ties keep the first group in the switch's own order, which is the one the
 * page opens on. Pure, like `shownGroupsOf`, because it is a rule and not a drawing.
 */
export function defaultHiddenGroups(groups: PortGroup[]): string[] {
  if (groups.length <= 1) return [];
  let widest = groups[0];
  for (const group of groups) {
    if (group.entries.length > widest.entries.length) widest = group;
  }
  return groups.filter((group) => group.key !== widest.key).map((group) => group.key);
}

/**
 * The groups to draw, given the ones the operator hid.
 *
 * A pure function because hiding is the whole feature: it must be provable without a browser, and
 * the rule is one line — a group is drawn unless its key is in the hidden list. Hiding a group
 * never changes the switch's own names, the filters or the selection; it is a view of the same
 * data.
 */
export function shownGroupsOf(groups: PortGroup[], hiddenKeys: readonly string[]): PortGroup[] {
  if (hiddenKeys.length === 0) return groups;
  return groups.filter((group) => !hiddenKeys.includes(group.key));
}

/**
 * The VLAN colour for a port, from its slot in the palette.
 *
 * A themed CSS variable, not a fixed hex: the same slot is a bright hue on the dark page
 * and a deeper one on the light page, and the VLAN keeps its identity in both.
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
 * The search covers what an operator types when hunting a port: the number (`7`,
 * `gi0/7`), the description, the VLAN (`vlan 30` or `30`), or part of an address
 * (`30.`). Exported so the rule is tested without a browser.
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
    ...(entry.manual ? [entry.manual.name, entry.manual.ip_address, entry.manual.details] : []),
    ...(entry.addresses ?? []).flatMap((address) => [address.ip, address.label, address.source]),
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(needle);
}

/** `1000` → `1 Gb/s`, `100` → `100 Mb/s`; a speed the switch did not report says nothing. */
export function speedLabelOf(speedMbps: number | null): string {
  if (!speedMbps) return '';
  return speedMbps >= 1000 ? `${speedMbps / 1000} Gb/s` : `${speedMbps} Mb/s`;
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
 * Written out rather than composed: Tailwind only emits the classes it can see in the
 * source, and ``bg-${state}`` emits nothing.
 */
const STATE_STYLES: Record<
  PortLinkState,
  { bar: string; dot: string; text: string; led: string; ledGlow: string; ring: string; surface: string }
> = {
  up: {
    bar: 'bg-success',
    dot: 'bg-success',
    text: 'text-success',
    led: 'bg-success',
    ledGlow: 'shadow-[0_0_6px_var(--success)]',
    ring: 'ring-success/40',
    surface: 'border-success/25',
  },
  down: {
    bar: 'bg-muted-foreground/30',
    dot: 'bg-muted-foreground/45',
    text: 'text-muted-foreground',
    led: 'bg-muted-foreground/25',
    ledGlow: '',
    ring: 'ring-border',
    surface: 'border-border',
  },
  disabled: {
    bar: 'bg-warning',
    dot: 'bg-warning',
    text: 'text-warning',
    led: 'bg-warning',
    ledGlow: 'shadow-[0_0_6px_var(--warning)]',
    ring: 'ring-warning/40',
    surface: 'border-warning/30',
  },
  unknown: {
    bar: 'bg-border',
    dot: 'bg-border',
    text: 'text-muted-foreground',
    led: 'bg-border',
    ledGlow: '',
    ring: 'ring-border',
    surface: 'border-border',
  },
};

/* ------------------------------------------------------------- the faceplate */

/**
 * One port on the faceplate: an LED and the number printed on the metal.
 *
 * Drawn at the size the hardware has, not at the size of its data: the number is the one
 * field that must survive being 20px wide, and the LED carries the state. Everything else
 * about the port is in the inspection grid, where it can be read.
 */
function FaceplatePort({
  entry,
  vlanColor,
  dimmed,
  isSelected,
  hasFocus,
  onSelect,
  onContextMenu,
}: {
  entry: ManagedInterface;
  vlanColor: string | null;
  dimmed: boolean;
  isSelected: boolean;
  /** The port whose row is under the pointer in the grid, or the focused one. */
  hasFocus: boolean;
  onSelect: (event: React.MouseEvent) => void;
  onContextMenu: (event: React.MouseEvent) => void;
}) {
  const state = portStateOf(entry);
  const tone = STATE_STYLES[state];
  const found = primaryAddressOf(entry);
  return (
    <button
      type="button"
      data-port={entry.interfaceName}
      data-state={state}
      data-vlan={entry.vlanId ?? ''}
      data-ip={found?.ip ?? ''}
      aria-pressed={isSelected}
      aria-label={`Port ${portLabelOf(entry.interfaceName)}, VLAN ${entry.vlanId ?? 'none'}, ${stateLabelOf(state)}${
        found ? `, address ${found.ip}` : ', no address'
      }`}
      title={[
        entry.interfaceName,
        entry.description || 'no description',
        `VLAN ${entry.vlanId ?? '—'}`,
        stateLabelOf(state),
        speedLabelOf(entry.speedMbps) || 'speed auto',
        found ? `${found.ip}${sourceSuffix(found.source)}` : 'no address resolved',
        'Right-click for actions and details',
      ].join(' · ')}
      className={cn(
        'group/jack relative flex min-w-0 flex-col items-center rounded-[3px] outline-none transition',
        'focus-visible:ring-2 focus-visible:ring-primary/70',
        hasFocus && 'ring-1 ring-primary/50',
        dimmed && 'opacity-30',
      )}
      onClick={onSelect}
      onContextMenu={onContextMenu}
    >
      {/* The jack housing: metal, with the jack itself recessed into it. */}
      <span
        className={cn(
          'relative flex w-full flex-col items-center gap-[3px] rounded-[3px] border px-[2px] pb-[3px] pt-[2px] transition-colors',
          isSelected
            ? 'border-primary bg-primary/15'
            : 'border-border/80 bg-secondary/60 group-hover/jack:border-primary/40 group-hover/jack:bg-secondary',
        )}
      >
        {/* The link LED, beside the jack as it is on the hardware. */}
        <span aria-hidden className={cn('h-[3px] w-full max-w-[14px] rounded-full', tone.led, tone.ledGlow)} />
        {/* The number on the silkscreen. */}
        <span
          className={cn(
            'w-full truncate text-center font-mono text-[9px] font-semibold leading-none tabular-nums',
            isSelected ? 'text-primary' : 'text-foreground/75',
          )}
        >
          {portLabelOf(entry.interfaceName)}
        </span>
        {/* The VLAN as a hairline under the jack: at this width a colour is all that fits,
            and the colour is exact because it comes from the VLAN palette. */}
        <span
          aria-hidden
          className="h-[2px] w-full rounded-full"
          style={{ backgroundColor: vlanColor ?? 'transparent' }}
        />
      </span>
    </button>
  );
}

/**
 * The faceplate of one group.
 *
 * A real 48-port switch is 24 columns, each holding a **pair**: the odd number on the top
 * row, the even number below it, in the same column. That is how the silkscreen reads
 * (`1 3 5 …` above, `2 4 6 …` below), and drawing it that way means a cable in "port 7"
 * is found where the hand finds it.
 */
function Faceplate({
  group,
  rows,
  columns,
  palette,
  emphasis,
  selected,
  focusedPort,
  onSelect,
  onContextMenu,
}: {
  group: PortGroup;
  rows: RowLayout;
  columns: number;
  palette: Record<number, number>;
  emphasis: number | null;
  selected: Set<string>;
  focusedPort: string;
  onSelect: (entry: ManagedInterface, event: React.MouseEvent) => void;
  onContextMenu: (entry: ManagedInterface, event: React.MouseEvent) => void;
}) {
  const pairCount = Math.max(rows.top.length, rows.bottom.length);
  const pairs = Array.from({ length: pairCount }, (_, index) => ({
    top: rows.top[index] ?? null,
    bottom: rows.bottom[index] ?? null,
  }));
  const jack = (entry: ManagedInterface | null) =>
    entry ? (
      <FaceplatePort
        entry={entry}
        vlanColor={vlanColorOf(entry.vlanId, palette)}
        dimmed={emphasis !== null && entry.vlanId !== emphasis}
        isSelected={selected.has(entry.interfaceName)}
        hasFocus={focusedPort === entry.interfaceName}
        onSelect={(event) => onSelect(entry, event)}
        onContextMenu={(event) => onContextMenu(entry, event)}
      />
    ) : (
      <span aria-hidden className="min-w-0" />
    );

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          faceplate
        </span>
        <span className="h-px flex-1 bg-border/50" />
        <span className="font-mono text-[9px] text-muted-foreground/80">
          {group.entries.length} ports · {pairCount} pairs
        </span>
      </div>

      {/* The chassis: one dark surface, the ports sitting in it. */}
      <div
        role="region"
        aria-label={`Port faceplate for ${group.label}; scroll horizontally to inspect all ports`}
        tabIndex={0}
        className="relative overflow-x-auto overflow-y-hidden rounded-lg border border-border/80 bg-[linear-gradient(180deg,var(--secondary),color-mix(in_srgb,var(--secondary)_70%,var(--background)))] px-2 py-2 shadow-inner focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        style={{ ['--port-count' as string]: String(columns) }}
      >
        {/* The ventilation / label strip along the top of a real chassis: decoration, but
            it is what makes the panel read as an object instead of a grid of buttons. */}
        <span
          aria-hidden
          className="absolute inset-x-2 top-1 h-px bg-[repeating-linear-gradient(90deg,var(--border)_0_6px,transparent_6px_12px)] opacity-60"
        />
        <div
          className="grid gap-x-1 gap-y-[3px]"
          /**
           * One jack is one jack, whatever the group holds.
           *
           * Reported requirement, twice: *if a group has one port it takes the whole width — it has
           * to be the size of a port in a 48-port group.* `minmax(28px, 1fr)` still let a one-port
           * group stretch its single jack across the chassis, because `1fr` divides the row between
           * however many columns *this* group has. The column width is therefore fixed
           * (`JACK_WIDTH`), the same for a group of 1 and a group of 48: 24 columns read as a 48-port
           * faceplate at any width, and a narrow page scrolls instead of shrinking the jacks.
           */
          style={{ gridTemplateColumns: `repeat(${Math.min(pairCount, 24)}, ${JACK_WIDTH}px)` }}
        >
          {pairs.map((pair, index) => (
            <div key={pair.top?.id ?? pair.bottom?.id ?? index} className="flex min-w-0 flex-col gap-[3px]">
              {jack(pair.top)}
              {jack(pair.bottom)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* --------------------------------------------------------- the inspection grid */

/**
 * One port as a row of a table.
 *
 * A table, not a card: the facts of 48 ports only become comparable when they line up in
 * columns, and the address — the field that decides most questions — gets a column of its
 * own instead of being squeezed under a number.
 *
 * `grid-template-columns` keeps the columns fixed across rows, so an operator can read
 * down the address column and stop on the one they recognise.
 */
function InspectionRow({
  entry,
  vlanColor,
  dimmed,
  isSelected,
  macs,
  onSelect,
  onContextMenu,
  onHover,
}: {
  entry: ManagedInterface;
  vlanColor: string | null;
  dimmed: boolean;
  isSelected: boolean;
  /** Every address the switch learned on this port, newest first. */
  macs: MacOnPort[];
  onSelect: (event: React.MouseEvent) => void;
  onContextMenu: (event: React.MouseEvent) => void;
  onHover: (name: string) => void;
}) {
  const state = portStateOf(entry);
  const tone = STATE_STYLES[state];
  const found = primaryAddressOf(entry);
  const number = portLabelOf(entry.interfaceName);

  return (
    <button
      type="button"
      data-row={entry.interfaceName}
      data-state={state}
      data-vlan={entry.vlanId ?? ''}
      data-ip={found?.ip ?? ''}
      aria-pressed={isSelected}
      aria-label={`Port ${number}, ${stateLabelOf(state)}, VLAN ${entry.vlanId ?? 'none'}${
        found ? `, address ${found.ip}` : ', no address'
      }`}
      title={[
        entry.interfaceName,
        entry.description || 'no description',
        `VLAN ${entry.vlanId ?? '—'}`,
        stateLabelOf(state),
        speedLabelOf(entry.speedMbps) || 'speed auto',
        found ? `${found.ip}${sourceSuffix(found.source)}` : 'no address resolved',
        macs.length
          ? `${macs.length} MAC address${macs.length === 1 ? '' : 'es'}: ${macs.slice(0, 6).map((mac) => mac.mac).join(', ')}${macs.length > 6 ? '…' : ''}`
          : 'no MAC address learned',
        'Right-click for actions and details',
      ].join(' · ')}
      className={cn(
        'group/row relative grid min-w-0 items-center gap-2 rounded-md border px-2 py-1 text-left transition-colors',
        'hover:border-primary/40 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
        isSelected ? 'border-primary/70 bg-primary/10' : 'border-transparent',
        dimmed && 'opacity-30',
      )}
      style={{
        // The MAC column sits beside the address: the two are the same fact from both ends
        // (`IP -> MAC` from the ARP table, `MAC -> port` from the forwarding table).
        gridTemplateColumns: '32px 84px 44px minmax(110px, 1fr) minmax(120px, 1fr) minmax(0, 1.1fr) 58px',
      }}
      onClick={onSelect}
      onContextMenu={onContextMenu}
      onMouseEnter={() => onHover(entry.interfaceName)}
      onMouseLeave={() => onHover('')}
      onFocus={() => onHover(entry.interfaceName)}
    >
      {/* The status rail: the state, before any reading. */}
      <span aria-hidden className={cn('absolute inset-y-1 left-0 w-[3px] rounded-full', tone.bar)} />

      {/* The number plate. */}
      <span
        className={cn(
          'ml-1 flex h-6 items-center justify-center rounded border border-border/70 bg-secondary/70 font-mono text-[12px] font-semibold tabular-nums',
          isSelected ? 'text-primary' : 'text-foreground',
        )}
      >
        {number}
      </span>

      {/* The state, in a word and a dot. */}
      <span className="flex min-w-0 items-center gap-1.5">
        <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tone.dot)} />
        <span className={cn('truncate text-[10px] font-medium', tone.text)}>{stateLabelOf(state)}</span>
      </span>

      {/* The VLAN, in its own colour. */}
      <span
        className={cn(
          'flex h-5 items-center justify-center rounded font-mono text-[10px] font-semibold',
          vlanColor ? 'text-foreground' : 'border border-dashed border-border text-muted-foreground',
        )}
        style={vlanColor ? { backgroundColor: `color-mix(in srgb, ${vlanColor} 22%, transparent)` } : undefined}
        title={entry.vlanId === null ? 'No VLAN reported for this port' : `VLAN ${entry.vlanId}`}
      >
        {entry.vlanId === null ? '—' : `V${entry.vlanId}`}
      </span>

      {/* The address: the field the panel exists for, so it gets a column and never a
          truncation to nothing. An absent address says so. */}
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span
          className={cn(
            'truncate font-mono text-[11.5px] tabular-nums',
            found ? 'text-info' : 'text-muted-foreground/60',
          )}
        >
          {found ? found.ip : 'no address'}
        </span>
        {found && found.source !== 'manual' && found.source !== 'arp' && (
          <span className="shrink-0 text-[9px] uppercase tracking-wide text-muted-foreground/80">
            {found.source === 'camera' || found.source === 'name' ? 'camera' : found.source}
          </span>
        )}
        {found?.label && (
          <span className="shrink-0 truncate text-[9px] text-muted-foreground">· {found.label}</span>
        )}
      </span>

      {/*
        The addresses learned on this port.
        
        Reported requirement: a MAC address column in the port list, and a port holding more than
        one address shows the rest on hover — which is what the `title` below is for, and what the
        `+N` count says in words so the information is not locked behind a mouse.
      */}
      <span
        className="flex min-w-0 items-baseline gap-1"
        title={
          macs.length === 0
            ? 'The switch has learned no MAC address on this port'
            : macs.map((row) => `${row.mac}${row.vlanId === null ? '' : `  ·  VLAN ${row.vlanId}`}  ·  ${row.entryType}`).join('\n')
        }
      >
        <span className={cn('truncate font-mono text-[10.5px]', macs.length ? 'text-foreground/85' : 'text-muted-foreground/50')}>
          {macs.length ? macs[0].mac : 'no MAC'}
        </span>
        {macs.length > 1 && (
          <span className="shrink-0 rounded bg-secondary px-1 text-[9px] font-semibold text-muted-foreground">
            +{macs.length - 1}
          </span>
        )}
      </span>

      {/* The description, which is what the operator wrote on the port. */}
      <span className="truncate text-[10.5px] text-muted-foreground">
        {entry.description || entry.manual?.name || <span className="text-muted-foreground/50">—</span>}
      </span>

      {/* The speed. */}
      <span className="truncate text-right font-mono text-[9.5px] text-muted-foreground">
        {speedLabelOf(entry.speedMbps) || '—'}
      </span>
    </button>
  );
}

/** The header of the inspection table: the columns, once. */
function InspectionHeader() {
  return (
    <div
      className="grid items-center gap-2 px-2 pb-1 pl-3 text-[9px] font-semibold uppercase tracking-wider text-muted-foreground"
      style={{ gridTemplateColumns: '32px 84px 44px minmax(110px, 1fr) minmax(120px, 1fr) minmax(0, 1.1fr) 58px' }}
    >
      <span>#</span>
      <span>Status</span>
      <span>VLAN</span>
      <span>Address</span>
      <span>MAC</span>
      <span>Description</span>
      <span className="text-right">Speed</span>
    </div>
  );
}

/* --------------------------------------------------------------- the summary */

/**
 * The switch at a glance: four counts and a proportional bar.
 *
 * The bar is the shape of the answer — how much of this switch is alive — and the counts
 * are the same facts exact, for whoever needs the number rather than the impression.
 */
function Overview({
  interfaces,
  emphasis,
  onEmphasise,
}: {
  interfaces: ManagedInterface[];
  /** The state being highlighted, if any: clicking a segment filters to it. */
  emphasis: PortLinkState | null;
  onEmphasise: (state: PortLinkState | null) => void;
}) {
  const counts = useMemo(() => {
    const byState: Record<PortLinkState, number> = { up: 0, down: 0, disabled: 0, unknown: 0 };
    for (const entry of interfaces) byState[portStateOf(entry)] += 1;
    const withAddress = interfaces.filter((entry) => primaryAddressOf(entry) !== null).length;
    const vlans = new Set(interfaces.map((entry) => entry.vlanId).filter((id): id is number => id !== null)).size;
    return { total: interfaces.length, byState, withAddress, vlans };
  }, [interfaces]);

  const tiles: { label: string; value: number; tone: string }[] = [
    { label: 'Ports', value: counts.total, tone: 'text-foreground' },
    { label: 'Online', value: counts.byState.up, tone: 'text-success' },
    { label: 'VLANs', value: counts.vlans, tone: 'text-foreground' },
    {
      label: 'With address',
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
            className="rounded-lg border border-border bg-card px-3 py-1.5 shadow-sm"
          >
            <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
              {tile.label}
            </div>
            <div className={cn('font-mono text-lg font-semibold leading-tight tabular-nums', tile.tone)}>
              {tile.value}
            </div>
          </div>
        ))}
      </div>

      {/* Each segment is a button: clicking it dims every other state, which turns the
          summary into the filter without adding another control to the toolbar. */}
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-secondary">
        {legend.map((entry) => {
          const count = counts.byState[entry.state];
          if (!count) return null;
          const active = emphasis === entry.state;
          return (
            <button
              key={entry.state}
              type="button"
              aria-pressed={active}
              aria-label={`${entry.label}: ${count} of ${counts.total} ports. ${
                active ? 'Stop showing only these.' : 'Show only these.'
              }`}
              onClick={() => onEmphasise(active ? null : entry.state)}
              title={`${entry.label}: ${count} of ${counts.total}`}
              className={cn(
                'h-full transition-opacity',
                STATE_STYLES[entry.state].bar,
                emphasis !== null && !active && 'opacity-40',
              )}
              style={{ width: `${(count / counts.total) * 100}%` }}
            />
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ the panel */

type Props = {
  interfaces: ManagedInterface[];
  /**
   * The MAC addresses learned per port, keyed by interface name.
   *
   * Reported requirement: a MAC column in the port list, and the other addresses of a busy port on
   * hover. They come from the summary the page already loads, so the map prints them without a
   * second request.
   */
  macsByInterface?: Record<string, MacOnPort[]>;
  selection: Selection;
  onSelect: (selection: Selection) => void;
  onOpen: (entry: ManagedInterface) => void;
  onContextMenu: (entry: ManagedInterface, point: { x: number; y: number }) => void;
};

export function PortMap({ interfaces, macsByInterface, selection, onSelect, onOpen, onContextMenu }: Props) {
  void onOpen;
  /** A VLAN to highlight, or a state to isolate; never both, so the map has one question. */
  const [vlanEmphasis, setVlanEmphasis] = useState<number | null>(null);
  const [stateEmphasis, setStateEmphasis] = useState<PortLinkState | null>(null);
  const [query, setQuery] = useState('');
  /**
   * The port groups the operator has hidden.
   *
   * Reported requirement: it must be possible to hide groups, so that only `Fa0` or only `Gi0` is
   * shown. A group is a module or a stack member — the part of the name before the last number —
   * and the chips below the toolbar toggle each one; hiding is a *view*, so the switch's own
   * numbers and the other filters are untouched and the choice is remembered while the page is
   * open.
   */
  /**
   * `null` until the operator presses a chip.
   *
   * The default depends on the ports, which arrive after the first render (`interfaces` is
   * fetched), so it is derived here instead of being frozen into the initial state: a hard-coded
   * `[]` would show every group for one render and then never apply the rule at all.
   */
  const [hiddenChoice, setHiddenChoice] = useState<string[] | null>(null);
  /** The port under the pointer in the inspection grid, mirrored on the faceplate. */
  const [hovered, setHovered] = useState('');

  const groups = useMemo(() => buildGroups(interfaces), [interfaces]);
  const hiddenGroups = useMemo(() => hiddenChoice ?? defaultHiddenGroups(groups), [hiddenChoice, groups]);
  const shownGroups = useMemo(() => shownGroupsOf(groups, hiddenGroups), [groups, hiddenGroups]);
  const order = useMemo(() => interfaces.map((entry) => entry.interfaceName), [interfaces]);
  const palette = useMemo(() => buildPalette(interfaces), [interfaces]);
  const columns = useMemo(() => columnCountOf(groups), [groups]);
  /**
   * Which section is expanded.
   *
   * Three states, not two: `undefined` has not been touched (follow the default — the first group
   * shown), `null` is everything collapsed, and a key is that section. A plain `null` default would
   * make "collapse the open section" write the same value it started with, so it could never close.
   */
  const [openKey, setOpenKey] = useState<string | null | undefined>(undefined);
  const openSection = openKey === undefined ? shownGroups[0]?.key ?? null : openKey;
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

  const groupHidden = (entry: ManagedInterface) => hiddenGroups.includes(groupKeyOf(entry.interfaceName));
  const visible = (entry: ManagedInterface) =>
    !groupHidden(entry) &&
    matchesQuery(entry, query) &&
    (stateEmphasis === null || portStateOf(entry) === stateEmphasis) &&
    (vlanEmphasis === null || entry.vlanId === vlanEmphasis);

  const focusPort =
    hovered ||
    (selection.selected.length === 1 ? selection.selected[0] : '') ||
    '';

  const dimmedFor = (entry: ManagedInterface) =>
    (vlanEmphasis !== null && entry.vlanId !== vlanEmphasis) ||
    (stateEmphasis !== null && portStateOf(entry) !== stateEmphasis);

  const handleSelect = (entry: ManagedInterface, event: React.MouseEvent) =>
    onSelect(clickSelection(selection, order, entry.interfaceName, event));

  const handleContext = (entry: ManagedInterface, event: React.MouseEvent) => {
    event.preventDefault();
    onSelect(contextSelection(selection, entry.interfaceName));
    onContextMenu(entry, { x: event.clientX, y: event.clientY });
  };

  const hidden = interfaces.length - interfaces.filter(visible).length;

  return (
    <div className="flex flex-col gap-3">
      <Overview interfaces={interfaces} emphasis={stateEmphasis} onEmphasise={setStateEmphasis} />

      {/* The toolbar: one search, one VLAN key, and a way back out of every filter. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">VLAN</span>
          {vlanLegend.map((vlan) => {
            const ports = interfaces.filter((entry) => entry.vlanId === vlan.id).length;
            const active = vlanEmphasis === vlan.id;
            return (
              <button
                type="button"
                key={vlan.id}
                aria-pressed={active}
                onClick={() => setVlanEmphasis(active ? null : vlan.id)}
                title={
                  active
                    ? `Stop highlighting VLAN ${vlan.id}`
                    : `Highlight the ${ports} port${ports === 1 ? '' : 's'} in VLAN ${vlan.id}`
                }
                className={cn(
                  'flex items-center gap-1 rounded-md border px-1.5 py-0.5 transition-colors',
                  active
                    ? 'border-primary bg-primary/15 text-foreground'
                    : 'border-border/70 bg-card text-foreground/80 hover:border-primary/50 hover:bg-primary/10',
                )}
              >
                <span className="size-2.5 rounded-sm" style={{ backgroundColor: vlan.color }} />
                <span className="font-mono text-[10px] font-semibold">{vlan.id}</span>
                <span className="text-[9px] text-muted-foreground">{ports}</span>
              </button>
            );
          })}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {(vlanEmphasis !== null || stateEmphasis !== null || query) && (
            <button
              type="button"
              onClick={() => {
                setVlanEmphasis(null);
                setStateEmphasis(null);
                setQuery('');
              }}
              className="flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
            >
              <IconX className="size-3" /> Clear
            </button>
          )}
          <label className="relative">
            <IconSearch className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Port, VLAN, address or description"
              aria-label="Find a port, VLAN, address or description"
              className="h-7 w-56 max-w-full rounded-md border border-border bg-card pl-7 pr-2 text-[11px] text-foreground placeholder:text-muted-foreground/70 focus:border-primary/60 focus:outline-none focus:ring-1 focus:ring-primary/40"
            />
          </label>
        </div>
      </div>

      {/* The group chips: show only `Fa0`, only `Gi0`, … Reported requirement. */}
      {groups.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Groups</span>
          {groups.map((group) => {
            const isHidden = hiddenGroups.includes(group.key);
            const connected = group.entries.filter((entry) => portStateOf(entry) === 'up').length;
            return (
              <button
                type="button"
                key={group.key}
                aria-pressed={!isHidden}
                onClick={() =>
                  setHiddenChoice((current) =>
                    (current ?? hiddenGroups).includes(group.key)
                      ? (current ?? hiddenGroups).filter((key) => key !== group.key)
                      : [...(current ?? hiddenGroups), group.key],
                  )
                }
                title={
                  isHidden
                    ? `Show ${group.label} again (${group.entries.length} ports)`
                    : `Hide ${group.label} (${group.entries.length} ports, ${connected} online)`
                }
                className={cn(
                  'flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px] transition-colors',
                  isHidden
                    ? 'border-border/60 bg-secondary/40 text-muted-foreground/70 line-through'
                    : 'border-primary/50 bg-primary/10 text-foreground',
                )}
              >
                {group.label}
                <span className="font-sans text-[9px] text-muted-foreground">{group.entries.length}</span>
              </button>
            );
          })}
          {hiddenGroups.length > 0 && (
            <button
              type="button"
              onClick={() => setHiddenChoice([])}
              className="flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
            >
              <IconX className="size-3" /> Show all
            </button>
          )}
        </div>
      )}

      {hidden > 0 && (
        <p className="text-[11px] text-muted-foreground">
          {hidden === interfaces.length
            ? 'Nothing matches. Clear the filters to see the switch.'
            : `${interfaces.length - hidden} of ${interfaces.length} ports shown; ${hidden} hidden by the filters.`}
        </p>
      )}

      {shownGroups.map((group) => {
        const isOpen = openSection === group.key;
        const connected = group.entries.filter((entry) => portStateOf(entry) === 'up').length;
        const rows = splitRows(group.entries);
        const shown = group.entries.filter(visible);
        return (
          <section key={group.key} className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={isOpen ? `port-group-${group.key.replace(/[^a-zA-Z0-9_-]/g, '_')}` : undefined}
              className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-accent/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-primary"
              onClick={() => setOpenKey(isOpen ? null : group.key)}
            >
              <span className="flex min-w-0 items-center gap-2">
                {isOpen ? (
                  <IconChevronDown className="size-4 text-muted-foreground" />
                ) : (
                  <IconChevronRight className="size-4 text-muted-foreground" />
                )}
                <IconStack2 className="size-4 text-primary" />
                <span className="truncate font-mono text-xs font-semibold">{group.label}</span>
                <span className="shrink-0 rounded-full bg-secondary px-1.5 py-0.5 text-[9px] font-medium text-muted-foreground">
                  {group.entries.length} ports
                </span>
              </span>
              <span className="shrink-0 text-[10px] text-muted-foreground">
                <span className="font-mono font-semibold text-success">{connected}</span>/
                {group.entries.length} online
              </span>
            </button>

            {isOpen && (
              <div id={`port-group-${group.key.replace(/[^a-zA-Z0-9_-]/g, '_')}`} className="flex flex-col gap-3 border-t border-border/70 px-3 pb-3 pt-2.5">
                {/* The object first: where the cable is. */}
                <Faceplate
                  group={group}
                  rows={rows}
                  columns={columns}
                  palette={palette}
                  emphasis={vlanEmphasis}
                  selected={selected}
                  focusedPort={focusPort}
                  onSelect={handleSelect}
                  onContextMenu={handleContext}
                />

                {/* Then the state of the object, in columns that line up. */}
                <div className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                      inspection
                    </span>
                    <span className="h-px flex-1 bg-border/50" />
                  </div>
                  {shown.length === 0 ? (
                    <p className="py-4 text-center text-[11px] text-muted-foreground">
                      No port in this group matches the filters.
                    </p>
                  ) : (
                    <div
                      className="max-w-full overflow-x-auto rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                      role="region"
                      aria-label={`Port inspection table for ${group.label}; scroll horizontally to view all columns`}
                      tabIndex={0}
                    >
                      <div role="table" aria-label={`Ports of ${group.label}`} className="flex min-w-[700px] flex-col">
                        <InspectionHeader />
                        <div className="flex flex-col gap-0.5">
                        {shown.map((entry) => (
                          <InspectionRow
                            key={entry.id}
                            entry={entry}
                            macs={macsByInterface?.[entry.interfaceName] ?? []}
                            vlanColor={vlanColorOf(entry.vlanId, palette)}
                            dimmed={dimmedFor(entry)}
                            isSelected={selected.has(entry.interfaceName)}
                            onSelect={(event) => handleSelect(entry, event)}
                            onContextMenu={(event) => handleContext(entry, event)}
                            onHover={setHovered}
                          />
                        ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        );
      })}

      <p className="text-[10px] leading-relaxed text-muted-foreground">
        The <span className="text-foreground">faceplate</span> is the switch as it looks from the front: one column per
        pair, the odd number above the even, and the LED is the link. The{' '}
        <span className="text-foreground">inspection</span> rows below are the same ports as data — number, state, VLAN,
        address, description and speed — and filtering one never hides the other. Click a status segment or a VLAN chip
        to isolate it; click <span className="text-foreground">Clear</span> to go back. An address marked{' '}
        <span className="text-foreground">camera</span> came from the NVR, not from the switch. Click to select ·
        Ctrl-click to add · Shift-click for a range · right-click for actions and{' '}
        <span className="text-foreground">View details</span>.
      </p>
    </div>
  );
}

/** Re-exported so the tests and the page can use the same labels without importing the icons. */
export { legend as PORT_STATE_LEGEND };

import { cn } from '@/lib/utils';

/**
 * One switch port, drawn from the operator's own vector.
 *
 * The paths are the ones the operator supplied: body, metal face, jack opening, the
 * bottom detail line and the eight contact pins. Only the fills are data, and each
 * one carries a single fact:
 *
 *   - the **jack opening** is the **link state** — online, offline, disabled,
 *     unknown;
 *   - the **socket face** is metal, or the selection blue when the port is
 *     selected; the VLAN is **not** drawn here any more, it belongs to the number
 *     the map prints outside the socket (see `port-map.tsx`). Both metals are
 *     **theme tokens** (`--socket*` in `index.css`), not hex here: the socket is a
 *     drawing, and a drawing has to be re-mixed for a light page as well;
 *   - the **number** is printed by the map above or below the socket, never inside
 *     the drawing, because it stays upright on the bottom row where the socket is
 *     upside down.
 *
 * `flipped` turns this socket 180°, which is how the operator's vector relates to
 * the intended orientation on both rows.
 *
 * The viewBox is cropped to the drawing itself (17 30 126 100) instead of the whole
 * 160 × 160 canvas the vector arrived on: the empty margin around the socket was
 * being paid for out of the column width, so cropping it makes every port bigger
 * without asking the page for a single extra pixel of width. The drawing's own
 * centre is still (80, 80), which is why the rotation centre did not move.
 */

export type PortLinkState = 'up' | 'down' | 'disabled' | 'unknown';

/**
 * The VLAN palette as CSS variables, one per slot.
 *
 * The map paints the port **number** with these, and numbers are text: a fixed hex
 * cannot be legible on both a white card and a navy one, so each slot has a dark-theme
 * and a light-theme value in `index.css` and the same slot keeps its identity.
 */
export const VLAN_COLOR_VARS = [
  'var(--vlan-1)',
  'var(--vlan-2)',
  'var(--vlan-3)',
  'var(--vlan-4)',
  'var(--vlan-5)',
  'var(--vlan-6)',
  'var(--vlan-7)',
  'var(--vlan-8)',
] as const;

/** No VLAN reported: neutral text, which is already a themed token. */
export const NEUTRAL_RING = 'var(--muted-foreground)';

/**
 * The opening per link state.
 *
 * Online keeps the vector's own green. The others are chosen to stay apart at
 * thumbnail size on the light metal face: violet-grey slate for offline, amber for
 * administratively disabled, a dim slate when the device did not say.
 */
const OPENING: Record<PortLinkState, { fill: string; pins: number }> = {
  up: { fill: '#16A34A', pins: 1 },
  down: { fill: '#94A3B8', pins: 0.45 },
  disabled: { fill: '#D97706', pins: 0.45 },
  unknown: { fill: '#64748B', pins: 0.3 },
};

type Props = {
  state: PortLinkState;
  /** Selected ports are filled blue, the operator's selection colour. */
  selected?: boolean;
  /** Turned 180° — the operator's vector is upside down as supplied. */
  flipped?: boolean;
  size?: number | string;
  className?: string;
  title?: string;
};

const BODY =
  'M129 33H31C24.9249 33 20 37.9249 20 44V116C20 122.075 24.9249 127 31 127H129C135.075 127 140 122.075 140 116V44C140 37.9249 135.075 33 129 33Z';
const FACE =
  'M127 41H33C30.2386 41 28 43.2386 28 46V114C28 116.761 30.2386 119 33 119H127C129.761 119 132 116.761 132 114V46C132 43.2386 129.761 41 127 41Z';
const OPENING_PATH = 'M38 49H122V65H127V82H122V97H105V111H55V97H38V82H33V65H38V49Z';
const DETAIL = 'M45 89H61V103H99V89H115';
const PINS = [49, 58, 67, 76, 85, 94, 103, 112];

export function SwitchPortIcon({ state, selected = false, flipped = false, size, className, title }: Props) {
  const opening = OPENING[state];
  const body = selected ? 'var(--socket-selected)' : 'var(--socket)';
  const face = selected ? 'var(--socket-selected-face)' : 'var(--socket-face)';
  const edge = selected ? 'var(--socket-selected-edge)' : 'var(--socket-edge)';
  return (
    <svg
      viewBox="17 30 126 100"
      width={size ?? '100%'}
      height={size}
      className={cn('block', className)}
      role="img"
      aria-label={title ?? 'Switch port'}
    >
      <g transform={flipped ? 'rotate(180 80 80)' : undefined}>
        {/* Body and face: themed metal, or the selection blue. The face is a touch
            lighter than the body so the socket keeps a rim on either theme. */}
        <path d={BODY} fill={body} stroke={edge} strokeWidth="3" />
        <path d={FACE} fill={face} stroke={edge} strokeWidth="2" />
        {/* Opening: the link state. */}
        <path d={OPENING_PATH} fill={opening.fill} stroke="#414952" strokeWidth="2" strokeLinejoin="round" />
        {/* The detail line under the jack. */}
        <path d={DETAIL} fill="none" stroke="#0F172A" strokeOpacity="0.55" strokeWidth="2" strokeLinejoin="round" />
        {/* Contact pins; dim when there is no link, as a dead link looks. */}
        <g stroke="#FFCC00" strokeWidth="3" strokeLinecap="round" opacity={opening.pins}>
          {PINS.map((x) => (
            <path key={x} d={`M${x} 53V67`} />
          ))}
        </g>
      </g>
    </svg>
  );
}

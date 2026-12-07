import { cn } from '@/lib/utils';

/**
 * One switch port, drawn from the operator's own vector.
 *
 * The paths are the ones the operator supplied: body, metal face, jack opening, the
 * bottom detail line and the eight contact pins. Only the fills are data, and each
 * one carries a single fact:
 *
 *   - the **whole face** of the socket is the port's **VLAN** colour;
 *   - the **jack opening** is the **link state** — online, offline, disabled,
 *     unknown;
 *   - the **number** is printed by the map above or below the socket, never inside
 *     the drawing, because it stays upright on the bottom row where the socket is
 *     upside down.
 *
 * `flipped` turns this socket 180°, which is how the operator's vector relates to
 * the intended orientation on both rows.
 */

export type PortLinkState = 'up' | 'down' | 'disabled' | 'unknown';

/**
 * The VLAN palette, in hex, because SVG fills need a colour and not a class.
 *
 * Fixed and cyclical: a VLAN keeps its colour across reloads, and two VLANs on one
 * switch never share a slot until the palette runs out. The first entry is the
 * vector's own blue.
 */
export const VLAN_COLORS = [
  '#0EA5E9', // sky
  '#A78BFA', // violet
  '#F59E0B', // amber
  '#10B981', // emerald
  '#F43F5E', // rose
  '#22D3EE', // cyan
  '#E879F9', // fuchsia
  '#84CC16', // lime
] as const;

/** No VLAN reported: the vector's own body colour, greyed. */
export const NEUTRAL_RING = '#94A3B8';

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
  /** The port's VLAN colour, filling the whole face; neutral when it has none. */
  vlanColor?: string | null;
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

export function SwitchPortIcon({ state, vlanColor, flipped = false, size, className, title }: Props) {
  const face = vlanColor || NEUTRAL_RING;
  const opening = OPENING[state];
  return (
    <svg
      viewBox="0 0 160 160"
      width={size ?? '100%'}
      height={size}
      className={cn('block', className)}
      role="img"
      aria-label={title ?? 'Switch port'}
    >
      <g transform={flipped ? 'rotate(180 80 80)' : undefined}>
        {/* Body: the port's VLAN, filling the whole face. */}
        <path d={BODY} fill={face} stroke="#414952" strokeWidth="3" />
        <path d={FACE} fill={face} stroke="#89949E" strokeWidth="2" />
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

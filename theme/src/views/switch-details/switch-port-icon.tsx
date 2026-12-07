import { cn } from '@/lib/utils';

/**
 * One switch port, drawn from the operator's own vector.
 *
 * The shape is the file the operator sent: body, metal face, jack opening, the
 * bottom detail line and the eight contact pins. Only the fills are driven by data,
 * and every one carries one fact:
 *
 *   - the **body** is the port's **VLAN** (its palette colour);
 *   - the **opening** is the **link state** — online, offline, disabled, unknown;
 *   - the **number** sits in the middle of the opening.
 *
 * The sockets on the bottom row are the same drawing turned 180°, which is how a
 * real switch looks: the top row's pins point up, the bottom row's point down. The
 * number is drawn outside that rotation so it is never upside down.
 */

export type PortLinkState = 'up' | 'down' | 'disabled' | 'unknown';

/**
 * The VLAN palette, in hex, because SVG fills need a colour and not a class.
 *
 * Fixed and cyclical: a VLAN keeps its colour across reloads, and two VLANs on one
 * switch never share a slot until the palette runs out.
 */
export const VLAN_COLORS = [
  '#0EA5E9', // the vector's own blue
  '#A78BFA', // violet
  '#F59E0B', // amber
  '#10B981', // emerald
  '#F43F5E', // rose
  '#22D3EE', // cyan
  '#E879F9', // fuchsia
  '#84CC16', // lime
] as const;

/** No VLAN reported: the vector's own body colour, desaturated. */
export const NEUTRAL_RING = '#64748B';

/**
 * The opening's fill per link state.
 *
 * Online keeps the vector's green exactly; the others are chosen to stay
 * distinguishable on a dark background and to survive being small: a neutral slate
 * for offline, amber for administratively disabled, a dim slate when the device did
 * not say.
 */
const OPENING: Record<PortLinkState, string> = {
  up: '#16A34A',
  down: '#64748B',
  disabled: '#D97706',
  unknown: '#475569',
};

type Props = {
  /** The port number, printed in the middle of the socket. */
  label: string;
  state: PortLinkState;
  /** The port's VLAN colour; neutral when it has none. */
  vlanColor?: string | null;
  /** Turned 180° for the bottom row, as on the hardware. */
  flipped?: boolean;
  /** Fixed pixel width; omit to let it fill its grid cell. */
  size?: number;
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

export function SwitchPortIcon({ label, state, vlanColor, flipped = false, size, className, title }: Props) {
  const body = vlanColor || NEUTRAL_RING;
  const opening = OPENING[state];
  const lit = state === 'up';
  const drawing = (
    <>
      {/* Body: the VLAN. */}
      <path d={BODY} fill={body} stroke="#414952" strokeWidth="3" />
      {/* Metal face. */}
      <path d={FACE} fill="#DCE1E6" stroke="#89949E" strokeWidth="2" />
      {/* Opening: the link state. */}
      <path d={OPENING_PATH} fill={opening} stroke="#414952" strokeWidth="2" strokeLinejoin="round" />
      {/* The detail line under the jack. */}
      <path d={DETAIL} fill="none" stroke="#59636D" strokeWidth="2" strokeLinejoin="round" />
      {/* Contact pins; dimmed when there is no link, because that is what a dead
          link looks like: the contacts are there and nothing is happening. */}
      <g stroke="#FFCC00" strokeWidth="3" strokeLinecap="round" opacity={lit ? 1 : 0.35}>
        {PINS.map((x) => (
          <path key={x} d={`M${x} 53V67`} />
        ))}
      </g>
    </>
  );

  return (
    <svg
      viewBox="0 0 160 160"
      // Either a fixed width or the whole grid cell, never a scrollbar: the map has
      // to show the switch without being panned.
      width={size ?? '100%'}
      height={size ?? undefined}
      className={cn('block', className)}
      role="img"
      aria-label={title ?? `Port ${label}`}
    >
      {flipped ? <g transform="rotate(180 80 80)">{drawing}</g> : drawing}
      {/* The number is outside the rotation so it always reads upright. */}
      <text
        x="80"
        y="82"
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize="30"
        fontWeight="700"
        fill="#FFFFFF"
        stroke="#0F172A"
        strokeWidth="0.9"
        paintOrder="stroke"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
      >
        {label}
      </text>
    </svg>
  );
}

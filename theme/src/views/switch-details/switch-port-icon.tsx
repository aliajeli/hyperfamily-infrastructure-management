import { cn } from '@/lib/utils';

/**
 * One switch port, drawn as a vector.
 *
 * The three things an operator reads from a switch's front panel are the three
 * things this icon shows, and each one has its own channel so they never compete:
 *
 *   - the **ring** is the VLAN (its colour, and the number tells the truth);
 *   - the **fill** is the link state — green when the port is online, grey when it
 *     is offline, amber when it is administratively disabled;
 *   - the **number** in the middle is the port itself.
 *
 * Drawn as SVG rather than a styled `div` because a port is a shape, not a box: the
 * bezel, the keystone clip and the contact window are what make a row of these read
 * as the front of a switch at 30 pixels wide.
 */

export type PortLinkState = 'up' | 'down' | 'disabled' | 'unknown';

/**
 * The VLAN palette, in hex, because SVG strokes need a colour and not a class.
 *
 * Fixed and cyclical: the same VLAN keeps the same colour across reloads, and two
 * VLANs on one switch never share a slot until the palette is exhausted.
 */
export const VLAN_COLORS = [
  '#38bdf8', // sky
  '#a78bfa', // violet
  '#fbbf24', // amber
  '#34d399', // emerald
  '#fb7185', // rose
  '#22d3ee', // cyan
  '#e879f9', // fuchsia
  '#a3e635', // lime
] as const;

export const NEUTRAL_RING = '#64748b';

/** Inner fill per link state: online, offline, disabled, unknown. */
const LINK_FILL: Record<PortLinkState, { fill: string; stroke: string; text: string }> = {
  up: { fill: '#16a34a', stroke: '#22c55e', text: '#f0fdf4' },
  down: { fill: '#334155', stroke: '#475569', text: '#cbd5e1' },
  disabled: { fill: '#b45309', stroke: '#f59e0b', text: '#fffbeb' },
  unknown: { fill: '#1e293b', stroke: '#334155', text: '#94a3b8' },
};

type Props = {
  /** The port number, printed in the middle of the socket. */
  label: string;
  state: PortLinkState;
  /** The VLAN's colour for the ring; neutral when the port has no VLAN. */
  vlanColor?: string | null;
  /** Width in pixels; the height follows at the hardware's aspect. */
  size?: number;
  className?: string;
  /** Shown to a screen reader instead of the drawing. */
  title?: string;
};

export function SwitchPortIcon({ label, state, vlanColor, size = 34, className, title }: Props) {
  const tone = LINK_FILL[state];
  const ring = vlanColor || NEUTRAL_RING;
  const height = Math.round(size * 0.88);
  return (
    <svg
      width={size}
      height={height}
      viewBox="0 0 40 35"
      className={cn('shrink-0 overflow-visible', className)}
      role="img"
      aria-label={title ?? `Port ${label}`}
    >
      {/* Keystone clip: the tab that locks a jack, in the ring's colour. */}
      <path d="M15.5 1.5h9l-1.2 3.2h-6.6z" fill={ring} opacity="0.85" />
      {/* Bezel: the ring is the VLAN. */}
      <rect x="1.5" y="3.6" width="37" height="30" rx="4.2" fill="#0b1120" stroke={ring} strokeWidth="2.6" />
      {/* Contact window: the fill is the link state, and the number sits inside it. */}
      <rect x="5.2" y="7.2" width="29.6" height="22.8" rx="2.4" fill={tone.fill} stroke={tone.stroke} strokeWidth="0.9" />
      {/* A hint of the contact block, kept dim so it never fights the number. */}
      <g fill="#000" opacity="0.16">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((index) => (
          <rect key={index} x={8 + index * 3.1} y="8.6" width="1.7" height="2.2" rx="0.6" />
        ))}
      </g>
      <text
        x="20"
        y="21.6"
        textAnchor="middle"
        fontSize="12"
        fontWeight="700"
        fill={tone.text}
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        letterSpacing="-0.4"
      >
        {label}
      </text>
    </svg>
  );
}

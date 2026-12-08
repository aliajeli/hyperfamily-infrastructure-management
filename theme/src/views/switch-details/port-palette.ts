/**
 * The small vocabulary the port map is written in.
 *
 * It used to live in `switch-port-icon.tsx`, next to the vector drawing of a socket.
 * The map is now a card per port and the drawing is gone (the operator allowed it, and
 * a picture of a socket cannot show a number, a VLAN and an address legibly), but these
 * three definitions are still the map's language and do not belong inside the view.
 */

/** The four link states the switch can report, as the map speaks about them. */
export type PortLinkState = 'up' | 'down' | 'disabled' | 'unknown';

/**
 * The VLAN palette as CSS variables, one per slot.
 *
 * The map paints a port's VLAN with these, and a VLAN chip is text on a tint: a fixed
 * hex cannot be legible on both a white card and a navy one, so each slot has a
 * dark-theme and a light-theme value in `index.css` and the same slot keeps its
 * identity across the two.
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

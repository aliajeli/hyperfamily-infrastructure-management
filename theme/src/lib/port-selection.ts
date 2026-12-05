/**
 * Port selection.
 *
 * The selection model is shared by the port map and the port list, so a click in
 * one is the same click in the other. The rules are the ones an operator expects
 * from a file manager:
 *
 *   click          select only that port
 *   Ctrl/Cmd+click toggle that port, keeping the rest
 *   Shift+click    select the range from the anchor to the clicked port
 *   plain click on a selected port with others selected   keep the selection
 *
 * `anchor` is the port a Shift+click measures from: the last port clicked without
 * Shift. It is kept separately from `selected` because a range can be extended
 * repeatedly in either direction.
 */
export type Selection = {
  selected: readonly string[];
  anchor: string | null;
};

export const emptySelection: Selection = { selected: [], anchor: null };

export type ClickModifiers = { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };

/**
 * Resolve a click against the ordered list of visible ports.
 *
 * `order` must be the order the ports are shown in, because a range is defined by
 * position on screen, not by name.
 */
export function clickSelection(
  current: Selection,
  order: readonly string[],
  id: string,
  modifiers: ClickModifiers = {},
): Selection {
  const additive = Boolean(modifiers.ctrlKey || modifiers.metaKey);
  const range = Boolean(modifiers.shiftKey);

  if (range && current.anchor) {
    const from = order.indexOf(current.anchor);
    const to = order.indexOf(id);
    if (from >= 0 && to >= 0) {
      const [start, end] = from <= to ? [from, to] : [to, from];
      const span = order.slice(start, end + 1);
      // Shift adds to whatever was already chosen, so two ranges can be combined.
      const merged = additive
        ? [...current.selected, ...span.filter((item) => !current.selected.includes(item))]
        : span;
      return { selected: [...new Set(merged)], anchor: current.anchor };
    }
    // The anchor is no longer visible: fall back to selecting just this port.
    return { selected: [id], anchor: id };
  }

  if (additive) {
    // Ctrl+click moves the anchor, so a following Shift+click measures from the
    // port that was just added. Removing a port with Ctrl+click keeps the anchor
    // where it was, because the range the operator is building did not change.
    const wasSelected = current.selected.includes(id);
    if (!wasSelected) return { selected: [...current.selected, id], anchor: id };
    const selected = current.selected.filter((item) => item !== id);
    // Removing the anchor itself leaves nothing to measure a range from, so the
    // next Shift+click selects that port instead of drawing an arbitrary span.
    return { selected, anchor: current.anchor === id ? null : current.anchor };
  }

  return { selected: [id], anchor: id };
}

/**
 * A right-click either acts on the selection it landed in, or replaces the
 * selection. It never silently changes what a following command applies to.
 */
export function contextSelection(current: Selection, id: string): Selection {
  if (current.selected.includes(id)) return current;
  return { selected: [id], anchor: id };
}

export const selectAll = (order: readonly string[]): Selection => ({
  selected: [...order],
  anchor: order.length ? order[0] : null,
});

export const clearSelection = (): Selection => emptySelection;

/** Remove ids that are no longer present (after a refresh that dropped a port). */
export function pruneSelection(current: Selection, order: readonly string[]): Selection {
  const present = new Set(order);
  const selected = current.selected.filter((id) => present.has(id));
  if (selected.length === current.selected.length) return current;
  return { selected, anchor: current.anchor && present.has(current.anchor) ? current.anchor : null };
}

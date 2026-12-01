/**
 * Dashboard widget layout helpers.
 *
 * The dashboard is a draggable/resizable widget grid (react-grid-layout).
 * Layouts are stored per breakpoint in browser localStorage so an operator
 * can reorder and resize widgets once and keep that arrangement. This module
 * is pure (no React, no DOM) so the merging and reset behavior is unit
 * tested; the widget ids are shared with the dashboard component.
 */
export type BreakpointId = 'lg' | 'md' | 'sm' | 'xs';
export type WidgetLayout = { i: string; x: number; y: number; w: number; h: number; minW?: number; minH?: number };
export type DashboardLayouts = Partial<Record<BreakpointId, WidgetLayout[]>>;

export const DASHBOARD_LAYOUT_STORAGE_KEY = 'hf-dashboard-layout-v1';
export const DASHBOARD_BREAKPOINTS: Record<BreakpointId, number> = { lg: 1200, md: 900, sm: 620, xs: 0 };
export const DASHBOARD_COLS: Record<BreakpointId, number> = { lg: 12, md: 8, sm: 4, xs: 2 };

/** Default arrangement: statistics first, then branch cards, then policies. */
export function defaultDashboardLayouts(): Record<BreakpointId, WidgetLayout[]> {
  return {
    lg: [
      { i: 'stats', x: 0, y: 0, w: 12, h: 2, minH: 2 },
      { i: 'branches', x: 0, y: 2, w: 8, h: 7, minW: 4, minH: 4 },
      { i: 'probe', x: 8, y: 2, w: 4, h: 4, minW: 3, minH: 3 },
      { i: 'policy', x: 8, y: 6, w: 4, h: 3, minW: 3, minH: 3 },
      { i: 'actions', x: 0, y: 9, w: 12, h: 2, minH: 2 },
    ],
    md: [
      { i: 'stats', x: 0, y: 0, w: 8, h: 2, minH: 2 },
      { i: 'branches', x: 0, y: 2, w: 8, h: 7, minH: 4 },
      { i: 'probe', x: 0, y: 9, w: 4, h: 4, minH: 3 },
      { i: 'policy', x: 4, y: 9, w: 4, h: 4, minH: 3 },
      { i: 'actions', x: 0, y: 13, w: 8, h: 2, minH: 2 },
    ],
    sm: [
      { i: 'stats', x: 0, y: 0, w: 4, h: 2, minH: 2 },
      { i: 'branches', x: 0, y: 2, w: 4, h: 7, minH: 4 },
      { i: 'probe', x: 0, y: 9, w: 4, h: 4, minH: 3 },
      { i: 'policy', x: 0, y: 13, w: 4, h: 4, minH: 3 },
      { i: 'actions', x: 0, y: 17, w: 4, h: 2, minH: 2 },
    ],
    xs: [
      { i: 'stats', x: 0, y: 0, w: 2, h: 3, minH: 3 },
      { i: 'branches', x: 0, y: 3, w: 2, h: 8, minH: 5 },
      { i: 'probe', x: 0, y: 11, w: 2, h: 4, minH: 3 },
      { i: 'policy', x: 0, y: 15, w: 2, h: 4, minH: 3 },
      { i: 'actions', x: 0, y: 19, w: 2, h: 3, minH: 3 },
    ],
  };
}

export const DASHBOARD_WIDGET_IDS = ['stats', 'branches', 'probe', 'policy', 'actions'] as const;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function sanitize(value: unknown, cols: number): WidgetLayout[] {
  if (!Array.isArray(value)) return [];
  const kept: WidgetLayout[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const id = item.i;
    if (typeof id !== 'string' || !(DASHBOARD_WIDGET_IDS as readonly string[]).includes(id)) continue;
    if (seen.has(id)) continue;
    if (![item.x, item.y, item.w, item.h].every(isFiniteNumber)) continue;
    seen.add(id);
    const width = Math.max(1, Math.min(cols, Math.round(item.w as number)));
    const height = Math.max(1, Math.round(item.h as number));
    kept.push({
      i: id,
      x: Math.max(0, Math.min(cols - width, Math.round(item.x as number))),
      y: Math.max(0, Math.round(item.y as number)),
      w: width,
      h: height,
      minW: isFiniteNumber(item.minW) ? Math.max(1, Math.min(width, Math.round(item.minW))) : undefined,
      minH: isFiniteNumber(item.minH) ? Math.max(1, Math.min(height, Math.round(item.minH))) : undefined,
    });
  }
  return kept;
}

/**
 * Merge a stored layout with the current defaults.
 *
 * Unknown, duplicated or malformed entries are discarded, widgets missing
 * from storage are appended below the existing ones (so a widget added in a
 * later release still appears), and each breakpoint is clamped to its column
 * count. The result is always a complete layout.
 */
export function mergeDashboardLayouts(stored: unknown): Record<BreakpointId, WidgetLayout[]> {
  const defaults = defaultDashboardLayouts();
  const incoming = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const merged = {} as Record<BreakpointId, WidgetLayout[]>;
  for (const breakpoint of Object.keys(defaults) as BreakpointId[]) {
    const cols = DASHBOARD_COLS[breakpoint];
    const parsed = sanitize(incoming[breakpoint], cols);
    const present = new Set(parsed.map((item) => item.i));
    const missing = defaults[breakpoint]
      .filter((item) => !present.has(item.i))
      .map((item, index) => ({
        ...item,
        w: Math.min(cols, item.w),
        x: 0,
        y: parsed.reduce((max, entry) => Math.max(max, entry.y + entry.h), 0) + index * item.h,
      }));
    merged[breakpoint] = [...parsed, ...missing];
  }
  return merged;
}

/** Serialize only the persisted geometry, dropping transient grid fields. */
export function serializeDashboardLayouts(layouts: DashboardLayouts): DashboardLayouts {
  const output: DashboardLayouts = {};
  for (const breakpoint of Object.keys(layouts) as BreakpointId[]) {
    const items = layouts[breakpoint];
    if (!items) continue;
    output[breakpoint] = items.map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
  }
  return output;
}

/** Distinct saved positions, used to avoid writing identical layouts. */
export function layoutSignature(layouts: DashboardLayouts): string {
  return Object.keys(layouts)
    .sort()
    .map((breakpoint) => {
      const items = [...(layouts[breakpoint as BreakpointId] ?? [])]
        .sort((a, b) => a.i.localeCompare(b.i))
        .map((item) => [item.i, item.x, item.y, item.w, item.h].join(','));
      return breakpoint + '=' + items.join(';');
    })
    .join('|');
}

export function loadDashboardLayouts(storage: Pick<Storage, 'getItem'> | undefined): Record<BreakpointId, WidgetLayout[]> {
  if (!storage) return defaultDashboardLayouts();
  try {
    const raw = storage.getItem(DASHBOARD_LAYOUT_STORAGE_KEY);
    if (!raw) return defaultDashboardLayouts();
    return mergeDashboardLayouts(JSON.parse(raw));
  } catch {
    return defaultDashboardLayouts();
  }
}

export function saveDashboardLayouts(storage: Pick<Storage, 'setItem'> | undefined, layouts: DashboardLayouts): void {
  if (!storage) return;
  try {
    storage.setItem(DASHBOARD_LAYOUT_STORAGE_KEY, JSON.stringify(serializeDashboardLayouts(layouts)));
  } catch {
    /* storage can be disabled; the layout simply is not remembered */
  }
}

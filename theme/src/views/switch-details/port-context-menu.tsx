import { useEffect } from 'react';
import {
  IconActivity,
  IconAdjustments,
  IconDeviceDesktopSearch,
  IconInfoCircle,
  IconNetwork,
  IconPlugConnected,
  IconPlugConnectedX,
  IconPower,
  IconRefresh,
  IconTerminal2,
  IconTextCaption,
  IconArrowsLeftRight,
} from '@tabler/icons-react';
import type { ManagedInterface } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * The port context menu.
 *
 * Entries are derived from the capabilities the device actually reported, so an
 * action the adapter cannot build is shown as unavailable with the reason, never
 * as a button that fails after a confirmation. "Run custom command" and "View port
 * history" are always available because they do not depend on a write capability.
 */

export type ContextAction =
  | 'details'
  | 'enable'
  | 'disable'
  | 'restart'
  | 'vlan'
  | 'description'
  | 'speed'
  | 'duplex'
  | 'poe'
  | 'command'
  | 'history'
  | 'statistics'
  | 'terminal';

type Item = {
  action: ContextAction;
  label: string;
  icon: typeof IconInfoCircle;
  reason?: string;
  danger?: boolean;
  divider?: boolean;
};

export function buildMenu(
  capabilities: Record<string, boolean>,
  selection: ManagedInterface[],
  adapterLabel: string,
): Item[] {
  const count = selection.length;
  const anyPoe = selection.some((entry) => entry.poeSupported);
  const unavailable = (capability: string) =>
    capabilities[capability] ? undefined : `The ${adapterLabel} adapter has no verified command for this.`;

  return [
    { action: 'details', label: 'View details', icon: IconInfoCircle, divider: true },
    { action: 'enable', label: 'Enable port', icon: IconPlugConnected, reason: unavailable('portEnable') },
    { action: 'disable', label: 'Disable port', icon: IconPlugConnectedX, reason: unavailable('portDisable'), danger: true },
    {
      action: 'restart',
      label: 'Restart port (5s)',
      icon: IconRefresh,
      reason: unavailable('portDisable') ?? unavailable('portEnable'),
      divider: true,
    },
    { action: 'vlan', label: 'Configure VLAN', icon: IconNetwork, reason: unavailable('vlans') },
    { action: 'description', label: 'Change description', icon: IconTextCaption, reason: unavailable('description') },
    { action: 'speed', label: 'Set speed', icon: IconAdjustments, reason: unavailable('speed') },
    { action: 'duplex', label: 'Set duplex', icon: IconArrowsLeftRight, reason: unavailable('duplex') },
    {
      action: 'poe',
      label: 'PoE settings',
      icon: IconPower,
      reason: unavailable('poe') ?? (anyPoe ? undefined : 'No selected port reports Power over Ethernet.'),
      divider: true,
    },
    { action: 'command', label: 'Run custom command…', icon: IconTerminal2 },
    { action: 'statistics', label: 'View interface counters', icon: IconActivity, reason: unavailable('statistics'), divider: true },
    { action: 'history', label: 'View port history', icon: IconDeviceDesktopSearch },
    {
      action: 'terminal',
      label: count > 1 ? 'Open terminal for this switch' : 'Open terminal',
      icon: IconTerminal2,
    },
  ];
}

type Props = {
  x: number;
  y: number;
  capabilities: Record<string, boolean>;
  adapterLabel: string;
  selection: ManagedInterface[];
  onAction: (action: ContextAction) => void;
  onClose: () => void;
};

export function PortContextMenu({ x, y, capabilities, adapterLabel, selection, onAction, onClose }: Props) {
  const items = buildMenu(capabilities, selection, adapterLabel);

  useEffect(() => {
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-port-context-menu]')) return;
      onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', key);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', key);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  // Keep the menu on screen even when the click is near an edge.
  const style = {
    left: Math.min(x, Math.max(8, window.innerWidth - 268)),
    top: Math.min(y, Math.max(8, window.innerHeight - 380)),
  };

  return (
    <div
      data-port-context-menu
      role="menu"
      className="fixed z-50 w-60 overflow-hidden rounded-lg border border-border bg-popover p-1 shadow-xl"
      style={style}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="px-2 py-1 text-[10px] text-muted-foreground">
        {selection.length === 1
          ? selection[0].interfaceName
          : `${selection.length} ports selected`}
      </div>
      {items.map((item) => (
        <div key={item.action}>
          {item.divider && <div className="my-1 h-px bg-border" />}
          <button
            type="button"
            role="menuitem"
            disabled={Boolean(item.reason)}
            title={item.reason ?? item.label}
            className={cn(
              'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] transition-colors',
              item.reason
                ? 'cursor-not-allowed text-muted-foreground/50'
                : item.danger
                  ? 'text-error hover:bg-error/10'
                  : 'hover:bg-accent',
            )}
            onClick={() => {
              if (item.reason) return;
              onClose();
              onAction(item.action);
            }}
          >
            <item.icon className="size-3.5 shrink-0" />
            <span className="flex-1 truncate">{item.label}</span>
          </button>
        </div>
      ))}
    </div>
  );
}

/** The small inline notice used where a capability is missing. */
export function CapabilityNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded border border-border bg-secondary/30 px-2 py-1 text-[10px] text-muted-foreground">{children}</p>
  );
}

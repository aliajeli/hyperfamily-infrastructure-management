import { useEffect, useMemo, useState } from 'react';
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconNetwork,
  IconRefresh,
  IconSearch,
  IconServer,
  IconSettings,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, type ManagedSwitch, type SwitchConnection } from '@/lib/api';
import { useConsole } from '@/state/use-console';
import { cn } from '@/lib/utils';
import { ConnectionDialog, type ConnectionInput } from './switch-details/connection-dialog';
import { MiniTerminalDialog } from './switch-details/mini-terminal-dialog';

/**
 * Switch Manager, grouped by branch.
 *
 * Every row is a switch that is already registered in the inventory; this page
 * never discovers or invents a device. Port counts come from the switch itself
 * once it has been read, and from the operator's own port rows before that, which
 * the `portSource` badge states explicitly rather than showing a zero that looks
 * like an empty switch.
 */

type SortKey = 'name' | 'branch' | 'ports' | 'connections' | 'status';

const statusTone: Record<string, string> = {
  online: 'bg-success/15 text-success border-success/30',
  warning: 'bg-warning/15 text-warning border-warning/30',
  offline: 'bg-error/15 text-error border-error/30',
  maintenance: 'bg-info/15 text-info border-info/30',
  unknown: 'bg-secondary text-muted-foreground border-border',
};

function PortCounts({ entry }: { entry: ManagedSwitch }) {
  const counts = entry.portCounts;
  if (entry.portSource === 'none') {
    return <span className="text-[11px] text-muted-foreground">No ports recorded</span>;
  }
  return (
    <div className="flex items-center gap-2 text-[11px]">
      <span className="font-medium">{counts.total}</span>
      <span className="text-muted-foreground">ports</span>
      <span className="text-success">{counts.connected} up</span>
      <span className="text-muted-foreground">{counts.disconnected} down</span>
      {counts.disabled > 0 && <span className="text-warning">{counts.disabled} disabled</span>}
      {counts.poe > 0 && <span className="text-info">{counts.poe} PoE</span>}
    </div>
  );
}

export function SwitchManagerView() {
  const { navigate, notify } = useConsole();
  const [groups, setGroups] = useState<{ branchId: string; branchName: string; switches: ManagedSwitch[] }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [branch, setBranch] = useState('all');
  const [sort, setSort] = useState<SortKey>('branch');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const load = useMemo(
    () => async () => {
      setError('');
      try {
        const result = await api.switchManager.list();
        setGroups(result.branches);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'The switch inventory could not be loaded.');
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const allSwitches = useMemo(() => groups.flatMap((group) => group.switches), [groups]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = (entry: ManagedSwitch) =>
      !needle ||
      [entry.name, entry.branchName, entry.ipAddress, entry.model, entry.vendorLabel, entry.vendor]
        .join(' ')
        .toLowerCase()
        .includes(needle);
    const filtered = groups
      .filter((group) => branch === 'all' || group.branchId === branch)
      .map((group) => ({ ...group, switches: group.switches.filter(matches) }))
      .filter((group) => group.switches.length > 0);

    const compare = (left: ManagedSwitch, right: ManagedSwitch): number => {
      switch (sort) {
        case 'name':
          return left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
        case 'ports':
          return right.portCounts.total - left.portCounts.total;
        case 'connections':
          return right.portCounts.connected - left.portCounts.connected;
        case 'status':
          return left.status.localeCompare(right.status);
        default:
          return left.branchName.localeCompare(right.branchName, undefined, { sensitivity: 'base' })
            || left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
      }
    };
    return filtered.map((group) => ({ ...group, switches: [...group.switches].sort(compare) }));
  }, [groups, query, branch, sort]);

  /**
   * The connection pop-up, opened from the gear on a card.
   *
   * Reported requirement: an icon on the switch card opens the four connection fields
   * (type, username, password, enable password) in a pop-up. The read itself opens from the port
   * map — one place for it, the page the read fills.
   */
  const [connectionFor, setConnectionFor] = useState<{ entry: ManagedSwitch; connection: SwitchConnection | null } | null>(null);

  const openConnection = async (entry: ManagedSwitch) => {
    setConnectionFor({ entry, connection: null });
    try {
      const connection = await api.switchManager.credentials(entry.deviceId);
      setConnectionFor({ entry, connection });
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'The connection settings could not be loaded.');
      setConnectionFor(null);
    }
  };

  /** A login typed on a card is used for the read that follows, not stored — *Save* stores it. */
  const [readFor, setReadFor] = useState<{ entry: ManagedSwitch; login: ConnectionInput } | null>(null);

  if (loading) {
    return <p className="py-16 text-center text-xs text-muted-foreground">Loading switch inventory…</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search name, branch, address, model…"
              className="w-64 pl-8"
            />
          </div>
          <Select value={branch} onValueChange={setBranch}>
            <SelectTrigger className="h-9 w-40">
              <SelectValue placeholder="All branches" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All branches</SelectItem>
              {groups.map((group) => (
                <SelectItem key={group.branchId} value={group.branchId}>
                  {group.branchName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={sort} onValueChange={(value) => setSort(value as SortKey)}>
            <SelectTrigger className="h-9 w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="branch">Sort by branch</SelectItem>
              <SelectItem value="name">Sort by name</SelectItem>
              <SelectItem value="ports">Sort by port count</SelectItem>
              <SelectItem value="connections">Sort by connected</SelectItem>
              <SelectItem value="status">Sort by status</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="secondary">{allSwitches.length} switches</Badge>
          <Button size="sm" variant="outline" onClick={() => void load()}>
            <IconRefresh className="size-4" /> Reload
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
          <IconAlertTriangle className="size-4 shrink-0" /> {error}
        </div>
      )}

      {allSwitches.length === 0 && (
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-1.5">
                <IconNetwork className="size-4 text-primary" /> No switches registered
              </CardTitle>
              <CardDescription>
                A switch appears here once it is registered in the device inventory with the type Switch. This page does
                not scan the network.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="pt-0">
            <Button size="sm" onClick={() => navigate({ page: 'Devices' })}>
              Open device inventory
            </Button>
          </CardContent>
        </Card>
      )}

      {visible.map((group) => {
        const isCollapsed = collapsed[group.branchId] ?? false;
        const connected = group.switches.reduce((sum, entry) => sum + entry.portCounts.connected, 0);
        const total = group.switches.reduce((sum, entry) => sum + entry.portCounts.total, 0);
        return (
          <Card key={group.branchId} className="overflow-hidden">
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left hover:bg-accent/30"
              onClick={() => setCollapsed((current) => ({ ...current, [group.branchId]: !isCollapsed }))}
            >
              <div className="flex min-w-0 items-center gap-2">
                {isCollapsed ? (
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <IconChevronDown className="size-4 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate text-sm font-semibold">{group.branchName}</span>
                <Badge variant="outline" className="shrink-0">
                  {group.switches.length} switch{group.switches.length === 1 ? '' : 'es'}
                </Badge>
              </div>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {connected} of {total} ports connected
              </span>
            </button>

            {!isCollapsed && (
              <div className="grid gap-2 border-t border-border/70 p-2 md:grid-cols-2 xl:grid-cols-3">
                {group.switches.map((entry) => (
                  /*
                    The whole card is the way in, and the gear is the only button on it.

                    Reported requirements: clicking the card itself opens the details and the other
                    pages, an icon on the card opens the connection settings in a pop-up, and the
                    *Read device* / *Manage* buttons are gone. Read device now lives above the port
                    map — the page it fills — so it is not offered here from a distance.
                  */
                  <div
                    key={entry.deviceId}
                    role="link"
                    tabIndex={0}
                    aria-label={`Open ${entry.name}`}
                    onClick={() => navigate({ page: 'SwitchDetails', deviceId: entry.deviceId })}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        navigate({ page: 'SwitchDetails', deviceId: entry.deviceId });
                      }
                    }}
                    className="flex cursor-pointer flex-col gap-2 rounded-lg border border-border bg-secondary/20 p-3 text-left transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">{entry.name}</p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {/**
                             * Always the one vendor, always named.
                             *
                             * Reported requirement: the vendor is Cisco IOS-XE in every place. A card that
                             * said "Vendor unknown" before the first read was showing a gap that no longer
                             * exists: the product speaks IOS-XE and nothing else.
                             */}
                          {[entry.vendorLabel || 'Cisco IOS-XE', entry.model].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <span
                          className={cn(
                            'rounded-full border px-2 py-0.5 text-[10px] capitalize',
                            statusTone[entry.status] ?? statusTone.unknown,
                          )}
                        >
                          {entry.status}
                        </span>
                        {/*
                          The gear: the connection type, the username, the password and the enable
                          password, in a pop-up. It stops the click, or the card would navigate away
                          before the pop-up could be used.
                        */}
                        <button
                          type="button"
                          className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                          title="Connection settings: type, username, password and enable password"
                          aria-label={`Connection settings for ${entry.name}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            void openConnection(entry);
                          }}
                        >
                          <IconSettings className="size-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <IconServer className="size-3.5" />
                      <span className="truncate font-mono">{entry.ipAddress || 'no address'}</span>
                      {entry.sshPort !== 22 && entry.hasCredentials && (
                        <span className="text-[10px]">port {entry.sshPort}</span>
                      )}
                    </div>

                    <PortCounts entry={entry} />

                    <div className="flex flex-wrap items-center gap-1">
                      {entry.portSource === 'manual' && (
                        <Badge variant="outline" className="text-[10px]">
                          ports entered manually
                        </Badge>
                      )}
                      {!entry.hasCredentials && (
                        <Badge variant="outline" className="border-warning/40 text-[10px] text-warning">
                          no credentials
                        </Badge>
                      )}
                      {entry.capabilitiesAvailable ? (
                        <Badge variant="outline" className="text-[10px]">
                          {entry.adapter}
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="text-[10px] text-muted-foreground"
                          title="This product speaks Cisco IOS-XE; the switch itself has not been read yet."
                        >
                          Cisco IOS-XE (not read yet)
                        </Badge>
                      )}
                      {entry.hasCredentials && !entry.hostKeyPinned && (
                        <Badge variant="outline" className="border-warning/40 text-[10px] text-warning">
                          host key unpinned
                        </Badge>
                      )}
                    </div>

                    {/* The card is the way in; nothing else is offered here. */}
                  </div>
                ))}
              </div>
            )}
          </Card>
        );
      })}

      {allSwitches.length > 0 && visible.length === 0 && (
        <p className="py-10 text-center text-xs text-muted-foreground">No switch matches the current filter.</p>
      )}

      {/*
        The connection pop-up behind the gear.
        
        *Save* stores the values and reloads the list; *Read switch* uses them once and takes the
        operator to the page the read belongs on — the port map of that switch, where the read
        pop-up and the ports it fills are.
      */}
      <ConnectionDialog
        open={connectionFor !== null}
        deviceId={connectionFor?.entry.deviceId ?? ''}
        deviceName={connectionFor?.entry.name ?? ''}
        address={connectionFor?.entry.ipAddress ?? ''}
        connection={connectionFor?.connection ?? null}
        onClose={() => setConnectionFor(null)}
        onRead={(input) => {
          const entry = connectionFor?.entry;
          setConnectionFor(null);
          if (entry) setReadFor({ entry, login: input });
        }}
        onSaved={async () => {
          setConnectionFor(null);
          await load();
        }}
        notify={notify}
      />

      {/*
        A read started from a card opens the *same* mini terminal the port map uses — one
        implementation, two places it can be opened from. Reported requirement: the read runs from a
        mini terminal in the middle of the page, and every command it sends is visible.
      */}
      {readFor && (
        <MiniTerminalDialog
          open
          deviceId={readFor.entry.deviceId}
          deviceName={readFor.entry.name}
          address={readFor.entry.ipAddress}
          login={readFor.login}
          onFinished={() => void load()}
          onClose={() => setReadFor(null)}
        />
      )}
    </div>
  );
}

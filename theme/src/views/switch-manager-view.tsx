import { useEffect, useMemo, useState } from 'react';
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconNetwork,
  IconPlugConnected,
  IconRefresh,
  IconSearch,
  IconServer,
  IconTerminal2,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, type ManagedSwitch } from '@/lib/api';
import { useConsole } from '@/state/use-console';
import { cn } from '@/lib/utils';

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
  const [busy, setBusy] = useState('');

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

  const probe = async (entry: ManagedSwitch) => {
    setBusy(entry.deviceId);
    try {
      const result = await api.switchManager.probe(entry.deviceId, false);
      notify(
        `${entry.name}: ${result.adapterLabel} detected` +
          (result.interfaces === null ? '' : `, ${result.interfaces} interfaces`) +
          (result.vlans === null ? '' : `, ${result.vlans} VLANs`) +
          ` in ${result.durationMs} ms.`,
      );
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'The switch could not be read.');
    } finally {
      setBusy('');
    }
  };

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
                  <div
                    key={entry.deviceId}
                    className="flex flex-col gap-2 rounded-lg border border-border bg-secondary/20 p-3 transition-colors hover:border-primary/40"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        className="min-w-0 text-left"
                        onClick={() => navigate({ page: 'SwitchDetails', deviceId: entry.deviceId })}
                      >
                        <p className="truncate text-sm font-semibold">{entry.name}</p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {[entry.vendorLabel, entry.model].filter(Boolean).join(' · ') || 'Vendor unknown'}
                        </p>
                      </button>
                      <span
                        className={cn(
                          'shrink-0 rounded-full border px-2 py-0.5 text-[10px] capitalize',
                          statusTone[entry.status] ?? statusTone.unknown,
                        )}
                      >
                        {entry.status}
                      </span>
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
                        <Badge variant="outline" className="text-[10px] text-muted-foreground" title="The adapter named in the inventory; nothing has been read from the device yet.">
                          {entry.declaredVendor === 'generic' ? 'vendor not set' : `${entry.declaredVendor} (declared)`}
                        </Badge>
                      )}
                      {entry.hasCredentials && !entry.hostKeyPinned && (
                        <Badge variant="outline" className="border-warning/40 text-[10px] text-warning">
                          host key unpinned
                        </Badge>
                      )}
                    </div>

                    <div className="mt-auto flex items-center gap-1 pt-1">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-[11px]"
                        onClick={() => navigate({ page: 'SwitchDetails', deviceId: entry.deviceId })}
                      >
                        Manage
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-[11px]"
                        disabled={!entry.hasCredentials || busy === entry.deviceId}
                        onClick={() => void probe(entry)}
                      >
                        <IconPlugConnected className={cn('size-3.5', busy === entry.deviceId && 'animate-pulse')} />
                        {busy === entry.deviceId ? 'Reading…' : 'Read device'}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="ml-auto h-7 px-2 text-[11px]"
                        onClick={() => navigate({ page: 'SwitchDetails', deviceId: entry.deviceId, tab: 'terminal' })}
                        title="Open the terminal for this switch"
                      >
                        <IconTerminal2 className="size-3.5" />
                      </Button>
                    </div>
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
    </div>
  );
}

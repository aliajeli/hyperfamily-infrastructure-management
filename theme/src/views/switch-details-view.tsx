import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCheck,
  IconCircleDot,
  IconDeviceAnalytics,
  IconLoader2,
  IconNetwork,
  IconPlugConnected,
  IconPlugConnectedX,
  IconPower,
  IconRefresh,
  IconSearch,
  IconServer,
  IconSettings,
  IconShieldCheck,
  IconStethoscope,
  IconTerminal2,
  IconPencil,
  IconPlus,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  api,
  type ActivityEntry,
  type ConnectionTest,
  type MacEntry,
  type MacSummary,
  type ManagedInterface,
  type ManagedVlan,
  type OperationResult,
  type SwitchDetail,
  type SwitchServices,
  type SwitchSnapshot,
  type VlanChangeResult,
} from '@/lib/api';
import { describeProbe } from '@/lib/switch-privilege';
import { useConsole } from '@/state/use-console';
import { useTerminal } from '@/state/terminal-provider';
import { cn } from '@/lib/utils';
import {
  clearSelection,
  clickSelection,
  pruneSelection,
  selectAll,
  type Selection,
} from '@/lib/port-selection';
import { PortMap, groupKeyOf, portNumberOf, portStateOf } from './switch-details/port-map';
import { PortContextMenu, type ContextAction } from './switch-details/port-context-menu';
import { OperationDialog } from './switch-details/operation-dialog';
import { PortDetailsDialog } from './switch-details/port-details';
import { VlanDialog, type VlanDialogMode } from './switch-details/vlan-dialog';

/**
 * Switch details.
 *
 * One page per registered switch, with the six tabs the product promises. Two
 * rules shape it:
 *
 *  - nothing is offered that the device has not been proven to support, and
 *  - every change is previewed as its exact command list before it runs.
 *
 * The page never shows a metric it did not receive: an unknown counter is a dash.
 */

type TabId = 'port-map' | 'port-list' | 'vlans' | 'mac-table' | 'statistics' | 'settings' | 'activity';

const TAB_LABELS: Record<TabId, string> = {
  'port-map': 'Port map',
  'port-list': 'Port list',
  vlans: 'VLANs',
  'mac-table': 'MAC table',
  statistics: 'Statistics',
  settings: 'Settings',
  activity: 'Activity',
};

const ACTION_TITLES: Record<string, string> = {
  enable: 'Enable port',
  disable: 'Disable port',
  vlan: 'Change VLAN',
  description: 'Change description',
  speed: 'Set speed',
  duplex: 'Set duplex',
  poe: 'PoE settings',
  connect: 'Connect attempt',
  'raw.readonly': 'Custom command (read-only)',
  'raw.mutating': 'Custom command (configuration)',
  probe: 'Read device',
};

const resultTone: Record<string, string> = {
  succeeded: 'text-success',
  failed: 'text-error',
  partial: 'text-warning',
  pending: 'text-muted-foreground',
};

const statusTone: Record<string, string> = {
  online: 'bg-success/15 text-success border-success/30',
  warning: 'bg-warning/15 text-warning border-warning/30',
  offline: 'bg-error/15 text-error border-error/30',
  maintenance: 'bg-info/15 text-info border-info/30',
  unknown: 'bg-secondary text-muted-foreground border-border',
};

export function SwitchDetailsView({ deviceId, tab }: { deviceId: string; tab?: string }) {
  const { navigate, notify } = useConsole();
  const terminal = useTerminal();

  const [detail, setDetail] = useState<SwitchDetail | null>(null);
  const [interfaces, setInterfaces] = useState<ManagedInterface[]>([]);
  const [vlans, setVlans] = useState<ManagedVlan[]>([]);
  const [macEntries, setMacEntries] = useState<MacEntry[]>([]);
  const [macSummary, setMacSummary] = useState<MacSummary | null>(null);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [snapshots, setSnapshots] = useState<SwitchSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState<TabId>((tab as TabId) ?? 'port-map');

  const [selection, setSelection] = useState<Selection>(clearSelection());
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** The port the open context menu was raised on, so "View details" names it. */
  const [menuSelection, setMenuSelection] = useState<string | null>(null);
  const [dialogAction, setDialogAction] = useState<ContextAction | null>(null);
  const [vlanDialog, setVlanDialog] = useState<VlanDialogMode | null>(null);
  /**
   * The width the tab strip would have if nobody ever selected a port.
   *
   * The selection bar shares the strip's row, so a bar that grows takes width away
   * from the tabs and wraps them onto a second line — the page would grow exactly
   * when an operator selects a port, which is the one thing this round is about. The
   * bar is therefore capped at the strip's own natural width and scrolls inside
   * itself beyond that. Zero means "not measured yet" and leaves the bar free.
   */
  const tabStripRef = useRef<HTMLDivElement | null>(null);
  const [barMaxWidth, setBarMaxWidth] = useState(0);

  const load = useCallback(async () => {
    setError('');
    try {
      const [nextDetail, nextInterfaces, nextVlans, nextActivity] = await Promise.all([
        api.switchManager.detail(deviceId),
        api.switchManager.interfaces(deviceId),
        api.switchManager.vlans(deviceId),
        api.switchManager.activity(deviceId, 200),
      ]);
      setDetail(nextDetail);
      setInterfaces(nextInterfaces);
      setVlans(nextVlans);
      setActivity(nextActivity);
      // The per-port counts are small and make the port map useful before the MAC
      // tab is ever opened, so they are loaded with the page.
      void api.switchManager.macSummary(deviceId).then(setMacSummary).catch(() => setMacSummary(null));
      setSelection((current) => pruneSelection(current, nextInterfaces.map((entry) => entry.interfaceName)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'This switch could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [deviceId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const element = tabStripRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => setBarMaxWidth(element.offsetWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (activeTab !== 'mac-table') return;
    // Loaded on demand: a forwarding table can hold thousands of rows and the tab
    // is opened far less often than the port map.
    void api.switchManager
      .macTable(deviceId, { limit: 2000 })
      .then(setMacEntries)
      .catch(() => setMacEntries([]));
  }, [activeTab, deviceId, detail?.capabilities.detectedAt]);

  useEffect(() => {
    if (activeTab !== 'statistics') return;
    void api.switchManager
      .statistics(deviceId, undefined, 200)
      .then(setSnapshots)
      .catch(() => setSnapshots([]));
  }, [activeTab, deviceId]);

  const order = useMemo(() => interfaces.map((entry) => entry.interfaceName), [interfaces]);
  const selectedEntries = useMemo(
    () => interfaces.filter((entry) => selection.selected.includes(entry.interfaceName)),
    [interfaces, selection.selected],
  );
  const focused = useMemo(
    () => interfaces.find((entry) => entry.interfaceName === detailsFor) ?? selectedEntries[0] ?? null,
    [interfaces, detailsFor, selectedEntries],
  );

  const probe = async () => {
    setBusy('probe');
    try {
      const result = await api.switchManager.probe(deviceId, false);
      const message = describeProbe(result, Boolean(detail?.connection.hasEnableSecret));
      // Any read that did not collect the ports is a failure the user has to act on,
      // so it is shown as an error rather than a success notice.
      if (result.problem) setError(message);
      else notify(message);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The device could not be read.');
    } finally {
      setBusy('');
    }
  };

  /**
   * Read every port's counters once and store them.
   *
   * This is the only thing that fills the statistics tab, so it is offered as its
   * own action instead of hiding behind "read the device": a tab that stays empty
   * and never says why reads as a broken feature.
   */
  const collectCounters = async () => {
    setBusy('counters');
    setError('');
    try {
      const result = await api.switchManager.probe(deviceId, true);
      const samples = await api.switchManager.statistics(deviceId, undefined, 200);
      setSnapshots(samples);
      const ports = new Set(samples.map((sample) => sample.interfaceName)).size;
      if (!samples.length) {
        setError(
          result.problem ||
            'The switch was read but returned no counters, so nothing could be stored. Check that the counters command works in the terminal for this firmware.',
        );
      } else {
        notify(`Counters collected for ${ports} port${ports === 1 ? '' : 's'}. Collect again in a minute to see utilisation.`);
      }
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The counters could not be collected.');
    } finally {
      setBusy('');
    }
  };

  /**
   * Open a session for this switch and go to the Terminal page.
   *
   * The terminal is its own page. Opening the panel over the port map hid the map
   * the operator was reading and left the session reachable only from a strip at
   * the bottom, so a session started here is opened quietly and the operator is
   * taken to it.
   */
  const openTerminal = async () => {
    if (!detail) return;
    setBusy('terminal');
    const pane = await terminal.openSwitchSession(deviceId, { silent: true });
    setBusy('');
    if (pane) {
      notify(`Session opened for ${detail.device.name}. It is on the Terminal page.`);
      navigate({ page: 'Terminal' });
    }
  };

  const handleAction = (action: ContextAction) => {
    if (action === 'details') {
      // The menu is opened from a socket or a row, so the port it is about is the
      // one that was right-clicked — not the first of a Ctrl-built selection, which
      // would show details for a port the operator never pointed at.
      setDetailsFor(menuSelection ?? selectedEntries[0]?.interfaceName ?? null);
      setMenuSelection(null);
      return;
    }
    if (action === 'terminal') {
      void openTerminal();
      return;
    }
    if (action === 'history' || action === 'statistics' || action === 'command') {
      setActiveTab(action === 'command' ? 'settings' : 'statistics');
      return;
    }
    setDialogAction(action);
  };

  const onFinished = async (result: OperationResult) => {
    notify(
      result.result === 'succeeded'
        ? `${ACTION_TITLES[result.action] ?? result.action} verified on ${result.details.length} port(s).`
        : `${ACTION_TITLES[result.action] ?? result.action}: ${result.result}.`,
    );
    await load();
  };

  if (loading) return <p className="py-16 text-center text-xs text-muted-foreground">Loading switch…</p>;

  if (!detail) {
    return (
      <div className="flex flex-col items-center gap-2 py-16">
        <IconAlertTriangle className="size-6 text-error" />
        <p className="text-xs text-error">{error || 'This switch is not available.'}</p>
        <Button size="sm" variant="outline" onClick={() => navigate({ page: 'SwitchManager' })}>
          <IconArrowLeft className="size-4" /> Back to switches
        </Button>
      </div>
    );
  }

  const capabilities = detail.capabilities.detected;
  const counts = detail.portCounts;

  const statCards = [
    { key: 'total', label: 'Total ports', value: counts.total, icon: IconServer, tone: 'text-foreground' },
    { key: 'connected', label: 'Connected', value: counts.connected, icon: IconPlugConnected, tone: 'text-success' },
    { key: 'disconnected', label: 'Disconnected', value: counts.disconnected, icon: IconPlugConnectedX, tone: 'text-muted-foreground' },
    { key: 'poe', label: 'PoE ports', value: counts.poe, icon: IconPower, tone: 'text-info' },
  ];

  return (
    <div className="flex flex-col gap-3">
      {/* ------------------------------------------------------------- header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <Button size="iconSm" variant="ghost" onClick={() => navigate({ page: 'SwitchManager' })} aria-label="Back to switches">
            <IconArrowLeft className="size-4" />
          </Button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-lg font-semibold">{detail.device.name}</h1>
              <span className={cn('rounded-full border px-2 py-0.5 text-[10px] capitalize', statusTone[detail.device.status] ?? statusTone.unknown)}>
                {detail.device.status}
              </span>
            </div>
            <p className="truncate text-[11px] text-muted-foreground">
              {[
                detail.device.branchName,
                detail.capabilities.adapterLabel,
                detail.device.model || 'model unknown',
                detail.device.ipAddress || 'no address',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="outline" onClick={() => void probe()} disabled={busy === 'probe' || !detail.connection.username}>
            {busy === 'probe' ? <IconLoader2 className="size-4 animate-spin" /> : <IconRefresh className="size-4" />}
            Refresh
          </Button>
          <Button size="sm" onClick={() => void openTerminal()} disabled={busy === 'terminal' || !detail.connection.hasPassword}>
            {busy === 'terminal' ? <IconLoader2 className="size-4 animate-spin" /> : <IconTerminal2 className="size-4" />}
            Open terminal
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
          <IconAlertTriangle className="size-4 shrink-0" /> {error}
        </div>
      )}

      {!detail.connection.username && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] text-warning">
          <span>
            This switch has no SSH credentials, so it cannot be read or managed. Register the connection details in
            Settings.
          </span>
          <Button size="xs" variant="outline" onClick={() => setActiveTab('settings')}>
            Open settings
          </Button>
        </div>
      )}

      {/*
        The read status, kept with the device instead of appearing only in the
        response of the read that produced it. Reported bug: every capability was
        green, the read failed, and nothing anywhere said so — the page simply
        looked like a switch with no ports.
      */}
      {detail.connection.username && detail.lastRead.result && detail.lastRead.result !== 'ok' && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-[11px] text-error">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-medium">
              <IconAlertTriangle className="size-4 shrink-0" />
              {detail.lastRead.result === 'failed'
                ? 'The last attempt to reach this switch failed'
                : 'The last read of this switch did not collect the ports'}
              {detail.lastRead.at && (
                <span className="font-normal text-error/70">· {new Date(detail.lastRead.at).toLocaleString()}</span>
              )}
            </span>
            <Button size="xs" variant="outline" onClick={() => setActiveTab('settings')}>
              Open connection settings
            </Button>
          </div>
          <p className="text-error/90">{detail.lastRead.message || 'No reason was recorded.'}</p>
          {detail.lastRead.output && (
            <details className="text-error/80">
              <summary className="cursor-pointer select-none text-[10px]">What the switch printed</summary>
              <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-background/60 p-1.5 font-mono text-[9px] text-muted-foreground">
                {detail.lastRead.output}
              </pre>
            </details>
          )}
        </div>
      )}

      {/* --------------------------------------------------------- stat cards */}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {statCards.map((card) => (
          <Card key={card.key}>
            <CardContent className="flex items-center justify-between p-3">
              <div>
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{card.label}</p>
                <p className={cn('text-xl font-semibold', card.tone)}>{card.value}</p>
              </div>
              <card.icon className={cn('size-6 opacity-70', card.tone)} />
            </CardContent>
          </Card>
        ))}
      </div>

      {/* --------------------------------------------------------- selection bar */}
      {/*
        The bar takes the width of the tab strip and everything under it, not the
        width of the page: it appears inside the tabbed block so the tabs stay where
        they are and only the content below them moves. It is reserved rather than
        added when the first port is selected, so selecting a port does not jump the
        tabs down the page.
      */}
      <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as TabId)}>
        <div className="flex items-stretch gap-2">
          <div ref={tabStripRef} className="shrink-0">
            <TabsList className="flex-wrap">
            {(Object.keys(TAB_LABELS) as TabId[]).map((id) => (
              <TabsTrigger key={id} value={id}>
                {TAB_LABELS[id]}
                {id === 'activity' && activity.length > 0 && (
                  <span className="ml-1 rounded bg-secondary px-1 text-[9px] text-muted-foreground">{activity.length}</span>
                )}
              </TabsTrigger>
            ))}
            </TabsList>
          </div>

          <div
            className={cn(
              // Same height as the tab strip (h-9), so the two pieces sit level and
              // the row is exactly one strip tall whether or not ports are selected.
              // The text starts at the left edge and the buttons stay on the right:
              // the row reads left-to-right like the rest of the page instead of being
              // pushed to the far right as one block.
              'flex h-9 min-w-0 flex-1 items-center justify-between gap-2 overflow-x-auto rounded-md border px-2 text-[11px] transition-colors',
              selectedEntries.length > 0
                ? 'border-primary/40 bg-primary/10'
                : 'border-transparent bg-transparent text-transparent',
            )}
            style={barMaxWidth ? { maxWidth: barMaxWidth } : undefined}
            aria-live="polite"
          >
            {selectedEntries.length > 0 ? (
              <>
                <span className="flex min-w-0 shrink items-center gap-1.5">
                  <IconCircleDot className="size-3.5 shrink-0 text-primary" />
                  <strong className="shrink-0">{selectedEntries.length}</strong>
                  <span className="shrink-0 whitespace-nowrap">port{selectedEntries.length === 1 ? '' : 's'} selected</span>
                  <span className="truncate text-muted-foreground">
                    ({selectedEntries.slice(0, 6).map((entry) => entry.interfaceName).join(', ')}
                    {selectedEntries.length > 6 ? ', …' : ''})
                  </span>
                </span>
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  <Button size="xs" variant="outline" onClick={() => setDialogAction('enable')} disabled={!capabilities.portEnable}>
                    Enable
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => setDialogAction('disable')} disabled={!capabilities.portDisable}>
                    Disable
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => setDialogAction('vlan')} disabled={!capabilities.vlans}>
                    VLAN
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setSelection(clearSelection())}>
                    <IconX className="size-3.5" /> Clear
                  </Button>
                </div>
              </>
            ) : (
              <span aria-hidden className="whitespace-nowrap px-1">
                no ports selected
              </span>
            )}
          </div>
        </div>

        {/* --------------------------------------------------------- port map */}
        <TabsContent value="port-map" className="mt-2">
          {/* The map is the whole width: it has to show a 48-port switch without
              being scrolled, and a side panel took a third of that width. Details
              are a pop-up, opened from the right-click menu or by double-clicking a
              socket. */}
          <Card>
            <CardHeader className="pb-1">
              <div>
                <CardTitle className="flex items-center gap-1.5">
                  <IconNetwork className="size-4 text-primary" /> Port map
                </CardTitle>
                <CardDescription>
                  {detail.portSource === 'device'
                    ? 'Generated from the interfaces this switch reported.'
                    : 'No ports reported by the switch yet; read the device to collect them.'}
                </CardDescription>
              </div>
              <Button size="xs" variant="outline" onClick={() => setSelection(selectAll(order))} disabled={!order.length}>
                Select all
              </Button>
            </CardHeader>
            <CardContent className="pt-1">
              <PortMap
                interfaces={interfaces}
                selection={selection}
                onSelect={setSelection}
                onOpen={(entry) => setDetailsFor(entry.interfaceName)}
                onContextMenu={(entry, point) => {
                  setMenuSelection(entry.interfaceName);
                  setMenu(point);
                }}
              />
            </CardContent>
          </Card>
        </TabsContent>

        {/* -------------------------------------------------------- port list */}
        <TabsContent value="port-list" className="mt-2">
          <PortListTab
            interfaces={interfaces}
            selection={selection}
            onSelect={setSelection}
            onOpen={(entry) => setDetailsFor(entry.interfaceName)}
            onContextMenu={(point) => setMenu(point)}
            onAction={handleAction}
          />
        </TabsContent>

        {/* ------------------------------------------------------------ vlans */}
        <TabsContent value="vlans" className="mt-2">
          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-1.5">
                  <IconNetwork className="size-4 text-primary" /> VLANs
                </CardTitle>
                <CardDescription>Read from the device. A VLAN nobody reports is not listed.</CardDescription>
              </div>
              <div className="flex items-center gap-1.5">
                <Badge variant="secondary">{vlans.length} VLANs</Badge>
                {/* Create / edit / delete, as asked. A VLAN list nobody can change
                    is a report, not a management screen. */}
                <Button size="xs" variant="outline" onClick={() => setVlanDialog({ kind: 'create' })}>
                  <IconPlus className="size-3.5" /> New VLAN
                </Button>
              </div>
            </CardHeader>
            <CardContent className="px-2 pb-2 pt-0">
              {vlans.length === 0 ? (
                <p className="px-2 py-8 text-center text-[11px] text-muted-foreground">
                  No VLANs have been read from this switch. Use Refresh to collect them.
                </p>
              ) : (
                <Table>
                  <THead>
                    <TR>
                      <TH>VLAN</TH>
                      <TH>Name</TH>
                      <TH>Status</TH>
                      <TH>Interfaces</TH>
                      <TH className="text-right">Actions</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {vlans.map((vlan) => (
                      <TR key={vlan.id}>
                        <TD className="font-mono text-[11px]">{vlan.vlanId}</TD>
                        <TD className="text-[11px]">{vlan.name || '—'}</TD>
                        <TD>
                          <Badge variant="outline" className={cn('text-[10px]', vlan.status === 'active' ? 'text-success' : 'text-warning')}>
                            {vlan.status}
                          </Badge>
                        </TD>
                        <TD className="text-[11px] text-muted-foreground">
                          {vlan.interfaces.length ? vlan.interfaces.join(', ') : 'no member ports'}
                        </TD>
                        <TD className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={!capabilities.vlans || vlan.interfaces.length === 0}
                              title={vlan.interfaces.length ? 'Select this VLAN’s ports' : 'No ports to select'}
                              onClick={() => setSelection({ selected: vlan.interfaces, anchor: vlan.interfaces[0] ?? null })}
                            >
                              Select ports
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              title="Rename this VLAN on the switch"
                              onClick={() => setVlanDialog({ kind: 'rename', vlan })}
                            >
                              <IconPencil className="size-3.5" />
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              className="text-error"
                              title="Delete this VLAN from the switch"
                              onClick={() => setVlanDialog({ kind: 'delete', vlan })}
                            >
                              <IconTrash className="size-3.5" />
                            </Button>
                          </div>
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* -------------------------------------------------------- mac table */}
        <TabsContent value="mac-table" className="mt-2">
          <MacTableTab
            entries={macEntries}
            interfaces={interfaces}
            capability={detail.capabilities.detected.macTable}
            adapterLabel={detail.capabilities.adapterLabel}
            onSelectPort={(name) => {
              setDetailsFor(name);
              setActiveTab('port-map');
            }}
          />
        </TabsContent>

        {/* ------------------------------------------------------- statistics */}
        <TabsContent value="statistics" className="mt-2">
          <StatisticsTab
            snapshots={snapshots}
            interfaces={interfaces}
            capabilities={capabilities}
            collecting={busy === 'counters'}
            onRefresh={() => void api.switchManager.statistics(deviceId, undefined, 200).then(setSnapshots)}
            onCollect={collectCounters}
          />
        </TabsContent>

        {/* --------------------------------------------------------- settings */}
        <TabsContent value="settings" className="mt-2">
          <SettingsTab detail={detail} deviceId={deviceId} onSaved={load} notify={notify} />
        </TabsContent>

        {/* --------------------------------------------------------- activity */}
        <TabsContent value="activity" className="mt-2">
          <ActivityTab entries={activity} interfaces={interfaces} />
        </TabsContent>
      </Tabs>

      {menu && (
        <PortContextMenu
          x={menu.x}
          y={menu.y}
          capabilities={capabilities}
          adapterLabel={detail.capabilities.adapterLabel}
          selection={selectedEntries}
          onAction={handleAction}
          onClose={() => setMenu(null)}
        />
      )}

      {/* View details, as a pop-up: opened from the socket double-click, the port
          list, or the right-click menu while the details panel is gone. */}
      <PortDetailsDialog
        open={Boolean(detailsFor)}
        deviceId={deviceId}
        macCount={focused ? macSummary?.byInterface[focused.interfaceName] ?? 0 : 0}
        entry={focused && focused.interfaceName === detailsFor ? focused : interfaces.find((entry) => entry.interfaceName === detailsFor) ?? null}
        onClose={() => setDetailsFor(null)}
        onAction={() => setMenu({ x: window.innerWidth / 2 - 120, y: 160 })}
      />

      <VlanDialog
        open={Boolean(vlanDialog)}
        deviceId={deviceId}
        mode={vlanDialog}
        onClose={() => setVlanDialog(null)}
        onFinished={(result: VlanChangeResult) => {
          void load();
          notify(result.message || `VLAN ${result.vlanId} ${result.kind} complete.`);
        }}
      />

      <OperationDialog
        open={Boolean(dialogAction)}
        deviceId={deviceId}
        action={dialogAction}
        interfaces={selectedEntries.map((entry) => entry.interfaceName)}
        onClose={() => setDialogAction(null)}
        onFinished={onFinished}
      />
    </div>
  );
}

/* --------------------------------------------------------------- port list */

function PortListTab({
  interfaces,
  selection,
  onSelect,
  onOpen,
  onContextMenu,
  onAction,
}: {
  interfaces: ManagedInterface[];
  selection: Selection;
  onSelect: (selection: Selection) => void;
  onOpen: (entry: ManagedInterface) => void;
  onContextMenu: (point: { x: number; y: number }) => void;
  onAction: (action: ContextAction) => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'connected' | 'disconnected' | 'disabled'>('all');
  const [vlan, setVlan] = useState('all');
  const [type, setType] = useState('all');
  const [sort, setSort] = useState<'index' | 'name' | 'vlan' | 'speed'>('index');

  const vlanIds = useMemo(
    () => [...new Set(interfaces.map((entry) => entry.vlanId).filter((value): value is number => value !== null))].sort((a, b) => a - b),
    [interfaces],
  );
  const types = useMemo(() => [...new Set(interfaces.map((entry) => entry.interfaceType))], [interfaces]);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = interfaces.filter((entry) => {
      const state = portStateOf(entry);
      if (filter === 'connected' && state !== 'up') return false;
      if (filter === 'disconnected' && state !== 'down') return false;
      if (filter === 'disabled' && state !== 'disabled') return false;
      if (vlan !== 'all' && String(entry.vlanId ?? '') !== vlan) return false;
      if (type !== 'all' && entry.interfaceType !== type) return false;
      if (!needle) return true;
      return [entry.interfaceName, entry.description, entry.manual?.name ?? '', String(entry.vlanId ?? '')]
        .join(' ')
        .toLowerCase()
        .includes(needle);
    });
    const sorted = [...filtered];
    sorted.sort((left, right) => {
      switch (sort) {
        case 'name':
          return (
            groupKeyOf(left.interfaceName).localeCompare(groupKeyOf(right.interfaceName)) ||
            portNumberOf(left.interfaceName) - portNumberOf(right.interfaceName)
          );
        case 'vlan':
          return (left.vlanId ?? 0) - (right.vlanId ?? 0);
        case 'speed':
          return (right.speedMbps ?? 0) - (left.speedMbps ?? 0);
        default:
          // Port order means the order on the hardware: first by port group, then
          // by the port number in the name. Sorting by the device's index put the
          // ports in whatever order the CLI listed them, which is not the order an
          // operator reads a switch in.
          return (
            groupKeyOf(left.interfaceName).localeCompare(groupKeyOf(right.interfaceName)) ||
            portNumberOf(left.interfaceName) - portNumberOf(right.interfaceName) ||
            left.interfaceName.localeCompare(right.interfaceName)
          );
      }
    });
    return sorted;
  }, [interfaces, query, filter, vlan, type, sort]);

  const order = useMemo(() => rows.map((entry) => entry.interfaceName), [rows]);
  const selected = useMemo(() => new Set(selection.selected), [selection.selected]);

  return (
    <Card>
      <CardHeader className="gap-2 pb-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search ports…" className="h-8 w-48 pl-8 text-[11px]" />
          </div>
          <Select value={filter} onValueChange={(value) => setFilter(value as typeof filter)}>
            <SelectTrigger className="h-8 w-36 text-[11px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All states</SelectItem>
              <SelectItem value="connected">Connected</SelectItem>
              <SelectItem value="disconnected">Disconnected</SelectItem>
              <SelectItem value="disabled">Disabled</SelectItem>
            </SelectContent>
          </Select>
          <Select value={vlan} onValueChange={setVlan}>
            <SelectTrigger className="h-8 w-28 text-[11px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All VLANs</SelectItem>
              {vlanIds.map((id) => (
                <SelectItem key={id} value={String(id)}>
                  VLAN {id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={type} onValueChange={setType}>
            <SelectTrigger className="h-8 w-32 text-[11px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              {types.map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {entry}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={sort} onValueChange={(value) => setSort(value as typeof sort)}>
            <SelectTrigger className="h-8 w-32 text-[11px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="index">Port order</SelectItem>
              <SelectItem value="name">Name</SelectItem>
              <SelectItem value="vlan">VLAN</SelectItem>
              <SelectItem value="speed">Speed</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <CardDescription className="text-[11px]">
          {rows.length} of {interfaces.length} ports · {selection.selected.length} selected
        </CardDescription>
      </CardHeader>
      <CardContent className="px-2 pb-2 pt-0">
        <Table>
          <THead>
            <TR>
              <TH className="w-8" />
              <TH>Port</TH>
              <TH>Description</TH>
              <TH>Status</TH>
              <TH>VLAN</TH>
              <TH>Speed</TH>
              <TH>Duplex</TH>
              <TH>PoE</TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((entry) => {
              const state = portStateOf(entry);
              const isSelected = selected.has(entry.interfaceName);
              return (
                <TR
                  key={entry.id}
                  className={cn('cursor-pointer', isSelected && 'bg-primary/10')}
                  onClick={(event) => onSelect(clickSelection(selection, order, entry.interfaceName, event))}
                  onDoubleClick={() => onOpen(entry)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    onSelect(selection.selected.includes(entry.interfaceName) ? selection : { selected: [entry.interfaceName], anchor: entry.interfaceName });
                    onContextMenu({ x: event.clientX, y: event.clientY });
                  }}
                >
                  <TD>
                    <span
                      className={cn(
                        'inline-block size-2 rounded-full',
                        state === 'up' ? 'bg-success' : state === 'disabled' ? 'bg-warning' : state === 'down' ? 'bg-muted-foreground' : 'bg-border',
                      )}
                    />
                  </TD>
                  <TD className="font-mono text-[11px]">{entry.interfaceName}</TD>
                  <TD className="max-w-[220px] truncate text-[11px] text-muted-foreground">
                    {entry.description || entry.manual?.name || '—'}
                  </TD>
                  <TD className="text-[11px]">
                    <span className={cn(state === 'up' ? 'text-success' : state === 'disabled' ? 'text-warning' : 'text-muted-foreground')}>
                      {state === 'up' ? 'Connected' : state === 'disabled' ? 'Disabled' : state === 'down' ? 'Disconnected' : 'Unknown'}
                    </span>
                  </TD>
                  <TD className="text-[11px]">{entry.vlanId ?? '—'}</TD>
                  <TD className="text-[11px]">{entry.speedMbps === null ? '—' : entry.speedMbps >= 1000 ? `${entry.speedMbps / 1000}G` : `${entry.speedMbps}M`}</TD>
                  <TD className="text-[11px]">{entry.duplex || '—'}</TD>
                  <TD className="text-[11px]">{entry.poeSupported ? (entry.poeEnabled ? 'on' : 'off') : '—'}</TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
        {rows.length === 0 && <p className="py-8 text-center text-[11px] text-muted-foreground">No port matches the filter.</p>}
        {rows.length > 0 && (
          <div className="flex items-center justify-end gap-1 px-2 pt-2">
            <Button size="xs" variant="ghost" onClick={() => onSelect(selectAll(order))}>
              Select all {rows.length}
            </Button>
            <Button size="xs" variant="ghost" onClick={() => onSelect(clearSelection())}>
              Clear
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!selection.selected.length}
              onClick={() => onAction('vlan')}
            >
              Bulk action
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/* -------------------------------------------------------------- statistics */

function StatisticsTab({
  snapshots,
  interfaces,
  capabilities,
  onRefresh,
  onCollect,
  collecting,
}: {
  snapshots: SwitchSnapshot[];
  interfaces: ManagedInterface[];
  capabilities: Record<string, boolean>;
  onRefresh: () => void;
  onCollect: () => void;
  collecting: boolean;
}) {
  const byInterface = useMemo(() => {
    const map = new Map<string, SwitchSnapshot[]>();
    for (const snapshot of snapshots) {
      map.set(snapshot.interfaceName, [...(map.get(snapshot.interfaceName) ?? []), snapshot]);
    }
    return map;
  }, [snapshots]);

  const names = [...byInterface.keys()].sort(
    (left, right) =>
      (interfaces.findIndex((entry) => entry.interfaceName === left) ?? 0) -
      (interfaces.findIndex((entry) => entry.interfaceName === right) ?? 0),
  );

  const utilisation = (samples: SwitchSnapshot[]): string => {
    // Utilisation needs a time delta and a speed; without both it is unknown.
    if (samples.length < 2) return '—';
    const [latest, previous] = samples;
    const entry = interfaces.find((candidate) => candidate.interfaceName === latest.interfaceName);
    if (!entry?.speedMbps) return '—';
    const seconds = (Date.parse(latest.capturedAt) - Date.parse(previous.capturedAt)) / 1000;
    if (!Number.isFinite(seconds) || seconds <= 0) return '—';
    const rx = latest.rxBytes !== null && previous.rxBytes !== null ? latest.rxBytes - previous.rxBytes : null;
    const tx = latest.txBytes !== null && previous.txBytes !== null ? latest.txBytes - previous.txBytes : null;
    if (rx === null && tx === null) return '—';
    const bitsPerSecond = ((rx ?? 0) + (tx ?? 0)) * 8 / seconds;
    const percent = (bitsPerSecond / (entry.speedMbps * 1_000_000)) * 100;
    return `${percent.toFixed(2)}%`;
  };

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-1.5">
            <IconDeviceAnalytics className="size-4 text-primary" /> Interface statistics
          </CardTitle>
          <CardDescription>
            Packet and byte counters read from the switch, one row per port, kept as history. Utilisation is the change
            between the two newest samples over the port&apos;s speed, so it needs two collections and a known speed; when
            either is missing it is a dash rather than a guess. Reading the ports alone does <em>not</em> collect counters —
            use <span className="font-medium">Collect counters now</span>.
          </CardDescription>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="xs" variant="outline" onClick={onRefresh}>
            <IconRefresh className="size-3.5" /> Reload
          </Button>
          <Button size="xs" disabled={collecting || !capabilities.statistics} onClick={onCollect}>
            {collecting ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconDeviceAnalytics className="size-3.5" />} Collect counters now
          </Button>
        </div>
      </CardHeader>
      <CardContent className="px-2 pb-2 pt-0">
        {!capabilities.statistics && (
          <p className="mb-2 rounded border border-border bg-secondary/30 px-2 py-1 text-[11px] text-muted-foreground">
            This adapter has no verified counter command for this device, so no samples are expected.
          </p>
        )}
        {snapshots.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <p className="max-w-md text-[11px] text-muted-foreground">
              No counter samples yet: reading the ports does not read counters. This tab exists to answer one question —
              <span className="text-foreground"> is this port busy, erroring, or idle</span> — and it needs one collection
              to say anything. Press <span className="font-medium text-foreground">Collect counters now</span>: it reads
              every port once and stores the counters here. Collect twice, a minute apart, to also get utilisation.
            </p>
            <Button size="xs" disabled={collecting || !capabilities.statistics} onClick={onCollect}>
              {collecting ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconDeviceAnalytics className="size-3.5" />} Collect counters now
            </Button>
          </div>
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Port</TH>
                <TH>Last sample</TH>
                <TH>RX</TH>
                <TH>TX</TH>
                <TH>RX packets</TH>
                <TH>TX packets</TH>
                <TH>Errors</TH>
                <TH>Samples</TH>
                <TH>Utilisation</TH>
              </TR>
            </THead>
            <TBody>
              {names.map((name) => {
                const samples = byInterface.get(name) ?? [];
                const latest = samples[0];
                return (
                  <TR key={name}>
                    <TD className="font-mono text-[11px]">{name}</TD>
                    <TD className="text-[11px] text-muted-foreground">{new Date(latest.capturedAt).toLocaleTimeString()}</TD>
                    <TD className="text-[11px]">{latest.rxBytes ?? '—'}</TD>
                    <TD className="text-[11px]">{latest.txBytes ?? '—'}</TD>
                    <TD className="text-[11px]">{latest.rxPackets ?? '—'}</TD>
                    <TD className="text-[11px]">{latest.txPackets ?? '—'}</TD>
                    <TD className="text-[11px]">
                      {(latest.rxErrors ?? 0) + (latest.txErrors ?? 0) === 0 && latest.rxErrors === null ? '—' : (latest.rxErrors ?? 0) + (latest.txErrors ?? 0)}
                    </TD>
                    <TD className="text-[11px] text-muted-foreground">{samples.length}</TD>
                    <TD className="text-[11px]">{utilisation(samples)}</TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/* ---------------------------------------------------------------- settings */

function SettingsTab({
  detail,
  deviceId,
  onSaved,
  notify,
}: {
  detail: SwitchDetail;
  deviceId: string;
  onSaved: () => Promise<void>;
  notify: (message: string) => void;
}) {
  const [username, setUsername] = useState(detail.connection.username);
  const [password, setPassword] = useState('');
  const [sshPort, setSshPort] = useState(String(detail.connection.sshPort));
  // The transport the device is stored with. Telnet is offered because some switches
  // answer on 23 and nothing else; the port follows the protocol when it is switched.
  const [protocol, setProtocol] = useState(detail.connection.protocol === 'telnet' ? 'telnet' : 'ssh');
  const [vendor, setVendor] = useState(detail.connection.vendorChoice);
  const [execMode, setExecMode] = useState(detail.connection.execMode || 'auto');
  const [enableSecret, setEnableSecret] = useState('');
  const [busy, setBusy] = useState('');
  /**
   * The step-by-step connection test.
   *
   * Reported: "telnet still fails" left no way to tell whether the network, the login,
   * privileged mode or the command itself was the problem. The test reports each step with
   * the device's own words, so the failed step is the answer.
   */
  const [connectionTest, setConnectionTest] = useState<ConnectionTest | null>(null);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState('');
  // SNMP and FTP live on the device, not in this app, so they are recorded here
  // to be editable later rather than retyped for every discovery.
  const [services, setServices] = useState<SwitchServices | null>(null);
  const [snmpCommunity, setSnmpCommunity] = useState('');
  const [snmpPort, setSnmpPort] = useState('161');
  /**
   * How the addresses are found while reading the device.
   *
   * The read collects the IP addresses for the ports by itself; this only says where
   * they come from. `snmp` reads the switch's own ARP table (no broadcast, sees every
   * routed VLAN); `arp` sweeps the subnet from this machine and works without SNMP.
   */
  const [ipMethod, setIpMethod] = useState<'arp' | 'snmp'>('snmp');
  const [ipSubnet, setIpSubnet] = useState('');
  const [ipTargets, setIpTargets] = useState<string[]>([]);
  const [ftpUsername, setFtpUsername] = useState('');
  const [ftpPassword, setFtpPassword] = useState('');
  const [ftpPort, setFtpPort] = useState('21');

  useEffect(() => {
    void api.switchManager
      .services(deviceId)
      .then((loaded) => {
        setServices(loaded);
        setSnmpPort(String(loaded.snmp.port));
        setFtpUsername(loaded.ftp.username);
        setFtpPort(String(loaded.ftp.port));
      })
      .catch(() => setServices(null));
    void api.ipBindings
      .settings(deviceId)
      .then((loaded) => {
        setIpMethod(loaded.method);
        setIpSubnet(loaded.subnet || loaded.localSubnets[0] || '');
        setIpTargets(loaded.localSubnets);
      })
      .catch(() => setIpTargets([]));
  }, [deviceId]);

  const saveServices = async (clear?: 'snmp' | 'ftp') => {
    setBusy('services');
    setError('');
    try {
      const saved = await api.switchManager.saveServices(deviceId, {
        ...(clear === 'snmp' ? { clearSnmp: true } : snmpCommunity.trim() ? { snmpCommunity: snmpCommunity.trim() } : {}),
        ...(clear === 'ftp' ? { clearFtpPassword: true } : ftpPassword ? { ftpPassword } : {}),
        snmpPort: Number(snmpPort),
        ftpUsername,
        ftpPort: Number(ftpPort),
      });
      setServices(saved);
      setSnmpCommunity('');
      setFtpPassword('');
      // The address method belongs with the community it depends on.
      await api.ipBindings.saveSettings(deviceId, { method: ipMethod, subnet: ipSubnet.trim() });
      notify('SNMP and FTP settings saved. Secrets are stored encrypted and never shown again.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The service settings could not be saved.');
    } finally {
      setBusy('');
    }
  };

  /**
   * Ask the backend to walk the connection step by step.
   *
   * Reported: "telnet still fails" with no way to tell whether it was the network, the
   * login, privileged mode or the command. This runs the same steps a read runs and shows
   * each one with the device's own words, so the failed step is the answer.
   */
  const runConnectionTest = async () => {
    setTesting(true);
    setConnectionTest(null);
    try {
      setConnectionTest(await api.switchManager.testConnection(deviceId));
    } catch (cause) {
      /**
       * A failure with no step is still an answer: the request itself did not get through
       * (the password is missing, the switch is not registered, the session expired). Say
       * that, rather than an empty panel.
       */
      const text = cause instanceof Error ? cause.message : 'The test could not run.';
      setConnectionTest({
        deviceId,
        protocol,
        host: '',
        port: 0,
        ok: false,
        message: /paused|timeout|abort/i.test(text)
          ? `The test did not finish in time: ${text}`
          : text,
        steps: [],
      });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setBusy('save');
    setError('');
    try {
      await api.switchManager.saveCredentials(deviceId, {
        username,
        ...(password ? { password } : {}),
        protocol,
        // Telnet has no exec channel; sending a stale `exec` preference would be stored
        // and then ignored, so the honest value is `shell` for that transport.
        execMode: protocol === 'telnet' ? 'shell' : execMode,
        sshPort: Number(sshPort),
        vendor,
        ...(enableSecret ? { enableSecret } : {}),
      });
      setPassword('');
      setEnableSecret('');
      notify('Connection settings saved. Passwords are stored encrypted and never shown again.');
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The settings could not be saved.');
    } finally {
      setBusy('');
    }
  };

  const clearHostKey = async () => {
    setBusy('hostkey');
    try {
      await api.switchManager.saveCredentials(deviceId, { clearHostKey: true });
      notify('The pinned host key was cleared. The next connection will pin the key the device presents.');
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The host key could not be cleared.');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="grid gap-2 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5">
              <IconSettings className="size-4 text-primary" /> Device and connection
            </CardTitle>
            <CardDescription>The password is encrypted at rest and is never returned by the API.</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 pt-0">
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div>
              <p className="text-muted-foreground">Name</p>
              <p className="font-medium">{detail.device.name}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Branch</p>
              <p className="font-medium">{detail.device.branchName}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Address</p>
              <p className="font-mono font-medium">{detail.device.ipAddress || 'not set'}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Model</p>
              <p className="font-medium">{detail.device.model || 'unknown'}</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {/*
              The connection type is asked first, because it decides what the rest of the form
              is allowed to ask for.

              Reported: the form asked for a username and a password even when telnet was the
              chosen transport, which is not what a telnet login is. A telnet vty uses one of
              two shapes — `password …` / `login` (password only, no account) or a local
              account — so telnet asks for a **password** and offers the username as optional;
              SSH always needs the account, because ssh2 hands it to the server.
            */}
            <div className="flex flex-col gap-1 md:col-span-2">
              <Label className="text-[11px]">Connection type</Label>
              <Select
                value={protocol}
                onValueChange={(value) => {
                  setProtocol(value);
                  // The port follows the protocol: 22 for SSH, 23 for telnet. Leaving 22 on a
                  // telnet device connects to the wrong listener or to nothing.
                  setSshPort(value === 'telnet' ? '23' : '22');
                }}
              >
                <SelectTrigger className="h-8 text-[11px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ssh">SSH (encrypted, needs a username and password)</SelectItem>
                  <SelectItem value="telnet">Telnet (password only, or an account if the vty has one)</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[10px] text-muted-foreground">
                {protocol === 'telnet' ? (
                  <span className="text-warning">
                    Telnet is unencrypted: the password crosses the network in clear text. Use it only on a management
                    network you control.
                  </span>
                ) : (
                  <>SSH is encrypted and pins the device&apos;s host key on first use.</>
                )}
              </p>
            </div>

            {protocol === 'ssh' ? (
              <div className="flex flex-col gap-1">
                <Label className="text-[11px]">Username</Label>
                <Input
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  className="h-8 text-[11px]"
                  autoComplete="off"
                />
                <p className="text-[10px] text-muted-foreground">The account SSH logs in with.</p>
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <Label className="text-[11px]">Username (optional)</Label>
                <Input
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="leave empty for a password-only vty"
                  className="h-8 text-[11px]"
                  autoComplete="off"
                />
                <p className="text-[10px] text-muted-foreground">
                  Leave empty when the vty is <span className="font-mono">password …</span> and{' '}
                  <span className="font-mono">login</span>: nothing is sent at the username prompt, and the password is
                  the only credential.
                </p>
              </div>
            )}

            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">
                {protocol === 'telnet' ? 'Telnet password' : 'Password'} {detail.connection.hasPassword && '(stored)'}
              </Label>
              <Input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={detail.connection.hasPassword ? 'leave blank to keep' : 'required'}
                className="h-8 text-[11px]"
                autoComplete="new-password"
              />
              {protocol === 'telnet' && (
                <p className="text-[10px] text-muted-foreground">
                  The line password, or the account password when a username is given.
                </p>
              )}
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">
                Enable secret {detail.connection.hasEnableSecret && <span className="text-success">(stored)</span>}
              </Label>
              <Input
                type="password"
                value={enableSecret}
                onChange={(event) => setEnableSecret(event.target.value)}
                placeholder={detail.connection.hasEnableSecret ? 'leave blank to keep' : 'the password enable asks for'}
                className="h-8 text-[11px]"
                autoComplete="new-password"
              />
              <p className="text-[10px] text-muted-foreground">
                Needed when the switch asks for a password after <span className="font-mono">enable</span>. Without it the
                session stays unprivileged and every command is refused.
              </p>
            </div>
            {/*
              Reported: on a telnet connection this dropdown offered "SSH exec channel" —
              a channel telnet does not have. A telnet session is a single stream, so the
              only honest thing to show is that the transport is fixed for it.
            */}
            {protocol === 'telnet' ? (
              <div className="flex flex-col gap-1">
                <Label className="text-[11px]">Command transport</Label>
                <p className="rounded-md border border-border/70 bg-secondary/40 px-2 py-1.5 text-[10px] text-muted-foreground">
                  Telnet is a single interactive stream: there is no exec channel to choose, and the session is
                  always driven over its shell. Every command (including the port list) is read that way.
                </p>
              </div>
            ) : (
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">Command transport</Label>
              <Select value={execMode} onValueChange={setExecMode}>
                <SelectTrigger className="h-8 text-[11px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">Detect automatically (recommended)</SelectItem>
                  <SelectItem value="shell">Interactive shell (always works on Cisco)</SelectItem>
                  <SelectItem value="exec">SSH exec channel (only if the switch has no enable password)</SelectItem>
                </SelectContent>
              </Select>
              {/*
                Reported bug: this dropdown offered "SSH exec channel" as a plain
                choice, and a switch that rejects exec (or answers it with nothing)
                then returned empty output for every command while the app called it
                a success. The measured value is shown so a wrong choice is visible,
                and the warning names the consequence.
              */}
              <p className="text-[10px] text-muted-foreground">
                {detail.connection.execMode === 'exec' || execMode === 'exec' ? (
                  <span className="text-warning">
                    Exec cannot answer a password prompt, so a switch that needs <span className="font-mono">enable</span>{' '}
                    will refuse every command. Use “Detect automatically” unless you are sure it has no enable password.
                  </span>
                ) : (
                  <>The exec channel is measured on the first read and remembered. A switch whose session needs{' '}
                  <span className="font-mono">enable</span> must be driven over a shell.</>
                )}
              </p>
              <p className="text-[10px] text-muted-foreground">
                Measured on the last connection: <span className="font-mono">{detail.connection.execMode}</span>
              </p>
            </div>
            )}
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">{protocol === 'telnet' ? 'Telnet port' : 'SSH port'}</Label>
              <Input value={sshPort} onChange={(event) => setSshPort(event.target.value)} className="h-8 text-[11px]" inputMode="numeric" />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">Vendor</Label>
              <Select value={vendor} onValueChange={setVendor}>
                <SelectTrigger className="h-8 text-[11px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">Detect automatically</SelectItem>
                  <SelectItem value="cisco_ios">Cisco IOS</SelectItem>
                  <SelectItem value="cisco_iosxe">Cisco IOS-XE</SelectItem>
                  <SelectItem value="hp_comware">HPE Comware</SelectItem>
                  <SelectItem value="hp_procurve">HP ProCurve</SelectItem>
                  <SelectItem value="aruba_os">ArubaOS-Switch</SelectItem>
                  <SelectItem value="mikrotik_routeros">MikroTik RouterOS</SelectItem>
                  <SelectItem value="generic">Generic (read-only)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="rounded border border-border bg-secondary/20 p-2 text-[10px]">
            <p className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Host key</span>
              {detail.connection.hostKeyPinned ? (
                <span className="flex items-center gap-1 text-success">
                  <IconCheck className="size-3" /> pinned {detail.connection.hostKeyAlgorithm}
                </span>
              ) : (
                <span className="text-warning">not pinned yet</span>
              )}
            </p>
            {detail.connection.hostKeyPinned && (
              <>
                <p className="mt-1 break-all font-mono text-[9px] text-muted-foreground">{detail.connection.hostKeyFingerprint}</p>
                <Button size="xs" variant="ghost" className="mt-1 h-6 px-1 text-[10px]" onClick={() => void clearHostKey()} disabled={busy === 'hostkey'}>
                  Clear pin (only if the device was replaced)
                </Button>
              </>
            )}
          </div>

          {error && <p className="rounded border border-error/40 bg-error/10 px-2 py-1 text-[11px] text-error">{error}</p>}

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => void save()} disabled={busy === 'save'}>
              {busy === 'save' ? <IconLoader2 className="size-4 animate-spin" /> : <IconCheck className="size-4" />} Save settings
            </Button>
            {/*
              Reported: "telnet still fails" and there was no way to see which step failed.
              This runs the same steps a read runs — log in, privileged mode, one command,
              the port table — with the device's own words for each, and needs no SNMP.
            */}
            <Button size="sm" variant="outline" onClick={() => void runConnectionTest()} disabled={testing}>
              {testing ? <IconLoader2 className="size-4 animate-spin" /> : <IconStethoscope className="size-4" />} Test connection
            </Button>
          </div>

          {connectionTest && (
            <div
              className={cn(
                'rounded border px-2 py-1.5 text-[11px]',
                connectionTest.ok ? 'border-success/40 bg-success/10' : 'border-error/40 bg-error/10',
              )}
            >
              <p className={cn('font-semibold', connectionTest.ok ? 'text-success' : 'text-error')}>{connectionTest.message}</p>
              {connectionTest.steps.length > 0 && (
                <ul className="mt-1 space-y-0.5">
                  {connectionTest.steps.map((step) => (
                    <li key={step.step} className="flex gap-1.5">
                      <span className={step.ok ? 'text-success' : 'text-error'}>{step.ok ? '✓' : '✕'}</span>
                      <span className="min-w-0">
                        <span className="font-medium">{step.step}</span>
                        {step.durationMs ? <span className="text-muted-foreground"> · {step.durationMs} ms</span> : null}
                        <span className="block break-words text-muted-foreground">{step.detail}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5">
              <IconShieldCheck className="size-4 text-primary" /> Capabilities
            </CardTitle>
            <CardDescription>
              {detail.lastRead.result === 'incomplete' || detail.lastRead.result === 'failed'
                ? 'What this app supports on this vendor. The last read did not collect anything, so these are not evidence that the ports are unreadable.'
                : 'Measured when the device was last read; an operation is only offered when its entry is true.'}
            </CardDescription>
          </div>
          <Badge variant="outline" className={detail.capabilities.vendorDetected ? undefined : 'border-warning/40 text-warning'}>
            {detail.capabilities.adapterLabel}
          </Badge>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 pt-0">
          {!detail.capabilities.vendorDetected && detail.capabilities.detectedAt && (
            <div className="rounded border border-warning/40 bg-warning/10 px-2 py-1.5 text-[10px] text-warning">
              <p className="font-medium">The vendor was not recognised, so this device is read-only.</p>
              <p className="mt-0.5 text-warning/90">
                The device answered, but its banner matched no known adapter. Choose the vendor explicitly in
                Settings — the text the detection ran on is shown there so the choice is not a guess.
              </p>
              {detail.capabilities.detectionBanner && (
                <pre className="mt-1 max-h-20 overflow-auto whitespace-pre-wrap break-all rounded bg-background/60 p-1 font-mono text-[9px] text-muted-foreground">
                  {detail.capabilities.detectionBanner}
                </pre>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-1">
            {Object.entries(detail.capabilities.detected).map(([name, supported]) => (
              <span
                key={name}
                className={cn(
                  'rounded-full border px-2 py-0.5 text-[10px]',
                  supported ? 'border-success/30 bg-success/10 text-success' : 'border-border text-muted-foreground',
                )}
              >
                {name}
              </span>
            ))}
          </div>
          {detail.capabilities.detectedAt && (
            <span className="text-[10px] text-muted-foreground">
              read {new Date(detail.capabilities.detectedAt).toLocaleString()}
            </span>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5">
              <IconServer className="size-4 text-primary" /> SNMP and FTP
            </CardTitle>
            <CardDescription>
              What is configured on the device itself. Saving here records it for this application only — nothing is
              written to the switch.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 pt-0">
          <div className="grid grid-cols-2 gap-2">
            <div className="col-span-2 flex flex-col gap-1">
              <Label className="text-[11px]">
                SNMP community {services?.snmp.hasCommunity && <span className="text-success">(stored)</span>}
              </Label>
              <Input
                type="password"
                value={snmpCommunity}
                onChange={(event) => setSnmpCommunity(event.target.value)}
                placeholder={services?.snmp.hasCommunity ? 'leave blank to keep' : 'e.g. prtg'}
                className="h-8 font-mono text-[11px]"
                autoComplete="new-password"
              />
              <p className="text-[10px] text-muted-foreground">
                The read-only community from <span className="font-mono">snmp-server community &lt;name&gt; ro</span>.
                Port discovery uses it, so it does not have to be typed again.
              </p>
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">SNMP port</Label>
              <Input value={snmpPort} onChange={(event) => setSnmpPort(event.target.value)} className="h-8 text-[11px]" inputMode="numeric" />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">FTP username</Label>
              <Input value={ftpUsername} onChange={(event) => setFtpUsername(event.target.value)} placeholder="from ip ftp username" className="h-8 text-[11px]" autoComplete="off" />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">
                FTP password {services?.ftp.hasPassword && <span className="text-success">(stored)</span>}
              </Label>
              <Input
                type="password"
                value={ftpPassword}
                onChange={(event) => setFtpPassword(event.target.value)}
                placeholder={services?.ftp.hasPassword ? 'leave blank to keep' : 'from ip ftp password'}
                className="h-8 text-[11px]"
                autoComplete="new-password"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">FTP port</Label>
              <Input value={ftpPort} onChange={(event) => setFtpPort(event.target.value)} className="h-8 text-[11px]" inputMode="numeric" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 border-t border-border/60 pt-2">
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">IP address per port</Label>
              <Select value={ipMethod} onValueChange={(value) => setIpMethod(value as 'arp' | 'snmp')}>
                <SelectTrigger className="h-8 text-[11px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="snmp">Read the switch&apos;s ARP table (SNMP)</SelectItem>
                  <SelectItem value="arp">Sweep the subnet from this machine (ARP)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">Subnet to sweep</Label>
              <Input
                value={ipSubnet}
                onChange={(event) => setIpSubnet(event.target.value)}
                placeholder="192.168.10.0/24"
                disabled={ipMethod === 'snmp'}
                className="h-8 font-mono text-[11px]"
              />
            </div>
            <p className="col-span-2 text-[10px] text-muted-foreground">
              Used by <span className="font-medium">Read device</span>, which collects the addresses and ties them to the
              ports by itself. {ipMethod === 'snmp'
                ? 'The switch must have an SNMP community saved above; a layer-2-only switch has no ARP table, so the sweep is the alternative.'
                : 'Pings every address in the subnet and reads this machine&apos;s ARP cache; works without SNMP, but only for the subnet this machine is on.'}
              {ipTargets.length > 0 && ipMethod === 'arp' && (
                <>
                  {' '}This machine is on{' '}
                  {ipTargets.map((subnet) => (
                    <button
                      key={subnet}
                      type="button"
                      className="mr-1 underline decoration-dotted"
                      onClick={() => setIpSubnet(subnet)}
                    >
                      {subnet}
                    </button>
                  ))}
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <Button size="sm" onClick={() => void saveServices()} disabled={busy === 'services'}>
              {busy === 'services' ? <IconLoader2 className="size-4 animate-spin" /> : <IconCheck className="size-4" />} Save
            </Button>
            {services?.snmp.hasCommunity && (
              <Button size="xs" variant="ghost" className="h-6 px-1 text-[10px] text-destructive" onClick={() => void saveServices('snmp')} disabled={busy === 'services'}>
                Clear community
              </Button>
            )}
            {services?.ftp.hasPassword && (
              <Button size="xs" variant="ghost" className="h-6 px-1 text-[10px] text-destructive" onClick={() => void saveServices('ftp')} disabled={busy === 'services'}>
                Clear FTP password
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

    </div>
  );
}

/* ---------------------------------------------------------------- mac table */

/**
 * The forwarding table, which is what "MAC table" means: for every address the
 * switch has learned, the port and VLAN it was learned on.
 *
 * Reported for four releases as the one capability that would not go green. It is
 * read now, and this tab answers the two questions the table exists for: what is
 * plugged into this port, and where is this machine (by a partial address, which
 * is all an operator usually has).
 */
function MacTableTab({
  entries,
  interfaces,
  capability,
  adapterLabel,
  onSelectPort,
}: {
  entries: MacEntry[];
  interfaces: ManagedInterface[];
  capability: boolean;
  adapterLabel: string;
  onSelectPort: (name: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [vlan, setVlan] = useState('all');
  const [type, setType] = useState('all');

  const vlanIds = useMemo(
    () => [...new Set(entries.map((entry) => entry.vlanId).filter((value): value is number => value !== null))].sort((a, b) => a - b),
    [entries],
  );
  const knownPorts = useMemo(() => new Set(interfaces.map((entry) => entry.interfaceName)), [interfaces]);

  const rows = useMemo(() => {
    // A partial address is compared with its separators removed, so "1b2f" finds
    // 00:1b:2f:3a:4c:5d — an operator rarely has all twelve digits.
    const needle = query.trim().toLowerCase();
    const flat = needle.replace(/[^0-9a-z]/g, '');
    return entries.filter((entry) => {
      if (vlan !== 'all' && String(entry.vlanId ?? '') !== vlan) return false;
      if (type !== 'all' && entry.entryType !== type) return false;
      if (!needle) return true;
      return (
        entry.mac.includes(needle) ||
        (flat.length > 0 && entry.mac.replace(/[^0-9a-z]/g, '').includes(flat)) ||
        entry.interfaceName.toLowerCase().includes(needle)
      );
    });
  }, [entries, query, vlan, type]);

  const capturedAt = entries[0]?.capturedAt ?? '';

  return (
    <Card>
      <CardHeader className="gap-2 pb-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="MAC or port…"
              className="h-8 w-48 pl-8 font-mono text-[11px]"
            />
          </div>
          <Select value={vlan} onValueChange={setVlan}>
            <SelectTrigger className="h-8 w-28 text-[11px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All VLANs</SelectItem>
              {vlanIds.map((id) => (
                <SelectItem key={id} value={String(id)}>
                  VLAN {id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={type} onValueChange={setType}>
            <SelectTrigger className="h-8 w-28 text-[11px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              <SelectItem value="dynamic">Learned</SelectItem>
              <SelectItem value="static">Static</SelectItem>
              <SelectItem value="secure">Secure</SelectItem>
              <SelectItem value="self">Switch itself</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <CardDescription className="text-[11px]">
          {rows.length} of {entries.length} addresses{capturedAt ? ` · read ${new Date(capturedAt).toLocaleString()}` : ''}
        </CardDescription>
      </CardHeader>
      <CardContent className="px-2 pb-2 pt-0">
        {!capability ? (
          <p className="px-2 py-8 text-center text-[11px] text-muted-foreground">
            {adapterLabel} does not offer a forwarding table this app can read.
          </p>
        ) : entries.length === 0 ? (
          <p className="px-2 py-8 text-center text-[11px] text-muted-foreground">
            No addresses have been read yet. Use Refresh to read the device — the table is only as current as the last
            read, and a switch that has just been restarted may legitimately have learned nothing.
          </p>
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>MAC address</TH>
                <TH>Port</TH>
                <TH>VLAN</TH>
                <TH>Type</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((entry) => (
                <TR key={entry.id}>
                  <TD className="font-mono text-[11px]">{entry.mac}</TD>
                  <TD className="text-[11px]">
                    {entry.interfaceName ? (
                      <button
                        type="button"
                        className={cn(
                          'rounded px-1 font-mono hover:bg-accent',
                          knownPorts.has(entry.interfaceName) ? 'text-primary' : 'text-muted-foreground',
                        )}
                        title={knownPorts.has(entry.interfaceName) ? 'Open this port' : 'The port map does not list this interface'}
                        onClick={() => onSelectPort(entry.interfaceName)}
                      >
                        {entry.interfaceName}
                      </button>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TD>
                  <TD className="text-[11px]">{entry.vlanId ?? '—'}</TD>
                  <TD className="text-[11px] capitalize">{entry.entryType}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        {rows.length === 0 && entries.length > 0 && (
          <p className="py-8 text-center text-[11px] text-muted-foreground">No address matches the filter.</p>
        )}
      </CardContent>
    </Card>
  );
}

/* ---------------------------------------------------------------- activity */

function ActivityTab({ entries, interfaces }: { entries: ActivityEntry[]; interfaces: ManagedInterface[] }) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState('all');
  const [openId, setOpenId] = useState<string | null>(null);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (result !== 'all' && entry.result !== result) return false;
      if (!needle) return true;
      return [entry.action, entry.interfaces.join(' '), entry.message, entry.result].join(' ').toLowerCase().includes(needle);
    });
  }, [entries, query, result]);

  return (
    <Card>
      <CardHeader className="gap-2 pb-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search activity…" className="h-8 w-48 pl-8 text-[11px]" />
          </div>
          <Select value={result} onValueChange={setResult}>
            <SelectTrigger className="h-8 w-32 text-[11px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All results</SelectItem>
              <SelectItem value="succeeded">Succeeded</SelectItem>
              <SelectItem value="failed">Failed</SelectItem>
              <SelectItem value="partial">Partial</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <CardDescription className="text-[11px]">{rows.length} recorded operations, newest first.</CardDescription>
      </CardHeader>
      <CardContent className="px-2 pb-2 pt-0">
        {rows.length === 0 ? (
          <p className="py-8 text-center text-[11px] text-muted-foreground">No activity recorded for this switch yet.</p>
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>When</TH>
                <TH>Operation</TH>
                <TH>Ports</TH>
                <TH>Change</TH>
                <TH>Result</TH>
                <TH />
              </TR>
            </THead>
            <TBody>
              {rows.map((entry) => {
                const known = entry.interfaces.filter((name) => interfaces.some((candidate) => candidate.interfaceName === name));
                return (
                  <Fragment key={entry.id}>
                    <TR key={entry.id} className="cursor-pointer" onClick={() => setOpenId((current) => (current === entry.id ? null : entry.id))}>
                      <TD className="whitespace-nowrap text-[11px] text-muted-foreground">{new Date(entry.createdAt).toLocaleString()}</TD>
                      <TD className="text-[11px]">{ACTION_TITLES[entry.action] ?? entry.action}</TD>
                      <TD className="max-w-[160px] truncate font-mono text-[10px] text-muted-foreground">
                        {entry.interfaces.length ? entry.interfaces.join(', ') : entry.action === 'probe' ? '(none read)' : '—'}
                        {known.length !== entry.interfaces.length && <span className="text-warning"> (removed)</span>}
                      </TD>
                      {/*
                        The reason is shown before the change: for a failed read the
                        message is the only useful cell, and it used to be the last
                        fallback of this column, so a failed operation looked blank.
                      */}
                      <TD
                        className={cn(
                          'max-w-[260px] truncate text-[10px]',
                          entry.result === 'failed' ? 'text-error' : 'text-muted-foreground',
                        )}
                        title={entry.message || entry.newValue || entry.previousValue || ''}
                      >
                        {entry.result === 'failed'
                          ? entry.message || 'No reason was recorded.'
                          : entry.newValue || entry.previousValue || entry.message || '—'}
                      </TD>
                      <TD className={cn('text-[11px] capitalize', resultTone[entry.result] ?? 'text-muted-foreground')}>{entry.result}</TD>
                      <TD className="text-right text-[10px] text-muted-foreground">{openId === entry.id ? 'hide' : 'details'}</TD>
                    </TR>
                    {openId === entry.id && (
                      <TR>
                        <TD colSpan={6} className="bg-secondary/20">
                          <div className="flex flex-col gap-2 py-1">
                            {entry.commands.length > 0 && (
                              <div>
                                <p className="text-[10px] font-semibold text-muted-foreground">Commands sent</p>
                                <pre className="mt-1 overflow-auto rounded border border-border bg-background p-2 text-[10px]">{entry.commands.join('\n')}</pre>
                              </div>
                            )}
                            {entry.details.length > 0 && (
                              <div>
                                <p className="text-[10px] font-semibold text-muted-foreground">Per-port result</p>
                                <ul className="mt-1 flex flex-col gap-0.5">
                                  {entry.details.map((detail) => (
                                    <li key={detail.interfaceName} className="text-[10px]">
                                      <span className="font-mono">{detail.interfaceName}</span>{' '}
                                      <span className={detail.status === 'succeeded' ? 'text-success' : 'text-error'}>{detail.status}</span>
                                      {detail.verified && <span className="text-muted-foreground"> · device reports {detail.verified}</span>}
                                      {detail.message && <span className="text-muted-foreground"> · {detail.message}</span>}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {entry.message && <p className="text-[10px] text-muted-foreground">{entry.message}</p>}
                          </div>
                        </TD>
                      </TR>
                    )}
                  </Fragment>
                );
              })}
            </TBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCircleDot,
  IconDeviceAnalytics,
  IconKeyboard,
  IconLoader2,
  IconNetwork,
  IconPlugConnected,
  IconPlugConnectedX,
  IconPower,
  IconRefresh,
  IconSearch,
  IconServer,
  IconSettings,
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  api,
  type ActivityEntry,
  type MacEntry,
  type MacSummary,
  type ManagedInterface,
  type ManagedVlan,
  type OperationResult,
  type SwitchDetail,
  type SwitchSnapshot,
  type SwitchServices,
  type SwitchSnmpRead,
  type TerminalRead,
  type TerminalSession,
  type VlanChangeResult,
} from '@/lib/api';
import { describeProbe } from '@/lib/switch-privilege';
import { useConsole } from '@/state/use-console';
import { useTerminal } from '@/state/terminal-provider';
import { cn } from '@/lib/utils';
import {
  clearSelection,
  pruneSelection,
  selectAll,
  type Selection,
} from '@/lib/port-selection';
import { PortMap } from './switch-details/port-map';
import { PortContextMenu, type ContextAction } from './switch-details/port-context-menu';
import { ConnectionDialog, type ConnectionInput } from './switch-details/connection-dialog';
import { SwitchTerminalSidebar } from './switch-details/switch-terminal-sidebar';
import { OperationDialog } from './switch-details/operation-dialog';
import { PortDetailsDialog } from './switch-details/port-details';
import { PortComparisonDialog } from './switch-details/port-comparison-dialog';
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

/**
 * The tabs the page has.
 *
 * Two were removed on request: **Port list** (the port map's inspection grid already lists every
 * port, and now carries the MAC address as well, so a second table of the same ports was a second
 * place for the same facts to disagree) and **Settings** (the connection is a pop-up on the switch
 * card, and the only other thing there — an FTP account nothing used — is gone).
 */
type TabId = 'port-map' | 'vlans' | 'mac-table' | 'statistics' | 'activity';

const TAB_LABELS: Record<TabId, string> = {
  'port-map': 'Port map',
  vlans: 'VLANs',
  'mac-table': 'MAC table',
  statistics: 'Statistics',
  activity: 'Activity',
};

const ACTION_TITLES: Record<string, string> = {
  enable: 'Enable port',
  disable: 'Disable port',
  restart: 'Restart port',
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

/**
 * A typed login waiting for *this* page.
 *
 * The Switch Manager's connection pop-up has a *Read switch* that uses a login typed in that
 * pop-up. That read belongs on the switch's own page — the one with the terminal that prints
 * every command — so the list page queues the login here, navigates, and this page runs the
 * read on arrival. One terminal, one place to watch it.
 */
let pendingTypedRead: ConnectionInput | null = null;

/** The Switch Manager hands its typed login over; call before navigating to this page. */
export function queueTypedRead(login: ConnectionInput): void {
  pendingTypedRead = login;
}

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
  /**
   * The tab is whitelisted, and a request for one that no longer exists lands on the port map.
   *
   * Two tabs were removed on request (Port list, Settings). A link or a bookmark that still names
   * one of them must open the page, not an empty panel — and the port map is what that link was
   * actually for.
   */
  const [activeTab, setActiveTab] = useState<TabId>(() => {
    const requested = (tab as TabId | undefined) ?? 'port-map';
    return (Object.keys(TAB_LABELS) as TabId[]).includes(requested) ? requested : 'port-map';
  });
  /** The connection pop-up, opened from the switch card in Switch Manager or from this page. */
  const [connectionOpen, setConnectionOpen] = useState(false);
  /**
   * A read the header's or the port map's *Read device* asked for.
   *
   * Reported requirement: *Read device* sits above the port map and every command it sends is
   * visible. The pop-up that used to open is gone: there is one terminal on this page, the
   * sidebar's, and these buttons simply ask *it* to read — whenever its screen is ready.
   */
  const [sidebarReadRequest, setSidebarReadRequest] = useState(0);
  /** The sidebar opened with a hand-typed login — the fallback when nothing is stored. */
  const [sidebarManual, setSidebarManual] = useState(false);

  const [selection, setSelection] = useState<Selection>(clearSelection());
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  const [portComparisonOpen, setPortComparisonOpen] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** The port the open context menu was raised on, so "View details" names it. */
  const [menuSelection, setMenuSelection] = useState<string | null>(null);
  const [dialogAction, setDialogAction] = useState<ContextAction | null>(null);
  /**
   * A port change opened from the right-click menu **or the selection bar**: the sidebar's
   * form, Send afterwards.
   *
   * Reported requirement: right-clicking a port to send a command has to bring the terminal up,
   * log in, run `en`, and only then — on an explicit **Send** — do the thing. The sidebar opens
   * with the port and the action already chosen, and its Send button is gated on the switch's own
   * prompt; the commands print on the session the page is already holding. Reported again: the
   * selection bar's Enable/Disable/VLAN used to open a dialog that could run on a session of its
   * own — *both* routes now land in the side terminal, so every port operation is on the one
   * screen, with every port the selection carries.
   */
  const [commandFor, setCommandFor] = useState<{ ports: string[]; action: 'enable' | 'disable' | 'restart' | 'description' | 'vlan' } | null>(null);
  /**
   * The switch's own terminal: a sidebar on the right, **closed by default**.
   *
   * Reported requirement: clicking a switch in Switch Manager opens a session to that switch and
   * shows it as a terminal in a right-hand sidebar, openable and closable with one click. The
   * session is opened with the page (and closed when the page is left) even while the sidebar is
   * closed — the sidebar is its screen, not its owner — and because there is only one session,
   * everything on this page that talks to the switch runs on it: the read pop-up, a port change,
   * the counters collection, and a hand-typed line in the sidebar itself.
   */
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarSession, setSidebarSession] = useState<TerminalSession | null>(null);
  const [sidebarError, setSidebarError] = useState('');
  /** Bumped to open a fresh session (a retry after a failure, or after the old one ended). */
  const [sidebarAttempt, setSidebarAttempt] = useState(0);
  /** The session id, kept outside React state so the cleanup closes exactly what was opened. */
  const sidebarIdRef = useRef<string | null>(null);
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

  /**
   * The session behind the terminal sidebar: opened with the page, closed when the page is left.
   *
   * One session per switch page, opened as a *watching* one: the console performs the login and
   * the `en` (SSH: the stored account, then `en` and the enable password; telnet: username,
   * password, `en`, enable password) and writes every step into the transcript, so the sidebar
   * shows how it got in the moment it is opened. Hand-typed lines then go through the deliberate
   * one-line door (`typeLine`), which a watching session accepts.
   *
   * No session is opened for a switch with nothing stored to log in with: the sidebar says so and
   * offers the connection pop-up instead of hanging on a login that cannot happen.
   */
  /** A read the Switch Manager queued with a typed login: run it on arrival, once. */
  useEffect(() => {
    const login = pendingTypedRead;
    if (!login) return;
    pendingTypedRead = null;
    setSidebarOpen(true);
    void runTypedRead(login);
    // Runs once on arrival: the queue is emptied before StrictMode's second pass.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    /** A hand-typed session is the way in when nothing is stored to log in with. */
    const manualMode = sidebarManual;
    if (!detail?.connection.hasPassword && !manualMode) return;
    let cancelled = false;
    setSidebarError('');
    (async () => {
      try {
        const session = await api.terminal.create({
          kind: 'ssh',
          deviceId,
          columns: 110,
          rows: 40,
          watch: true,
          ...(manualMode ? { manual: true } : {}),
        });
        if (cancelled) {
          // The page was left (or the attempt superseded) while the login was still running.
          void api.terminal.close(session.id).catch(() => undefined);
          return;
        }
        sidebarIdRef.current = session.id;
        setSidebarSession(session);
      } catch (cause) {
        if (!cancelled) {
          setSidebarError(cause instanceof Error ? cause.message : 'The switch session could not be opened.');
        }
      }
    })();
    return () => {
      cancelled = true;
      const id = sidebarIdRef.current;
      sidebarIdRef.current = null;
      if (id) void api.terminal.close(id).catch(() => undefined);
      setSidebarSession(null);
    };
    // `sidebarAttempt` is the retry door: bumping it closes whatever is open and starts again.
  }, [deviceId, detail?.connection.hasPassword, sidebarAttempt, sidebarManual]);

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

  /**
   * *Read device* — from the header or the port map — reads over the sidebar's session.
   *
   * There is one terminal on this page now: whatever was sent shows up in the sidebar, in order,
   * with the switch's answers. The request is a number, so pressing Read twice reads twice, and
   * the sidebar runs it as soon as its screen is attached (a request made while it is still
   * opening waits rather than being lost).
   */
  const openRead = () => {
    setSidebarOpen(true);
    setSidebarReadRequest((count) => count + 1);
  };

  /**
   * A read with a login typed in the connection pop-up — the one command that does *not* run on
   * the sidebar's session.
   *
   * Those credentials exist only inside that pop-up (that pop-up exists to try *them*), so this
   * opens a short-lived session for that one read and closes it afterwards. Everything else on
   * this page — the header's and the port map's *Read device*, every right-click change, the
   * counters, every hand-typed line — runs on the sidebar session and prints in its transcript.
   */
  const runTypedRead = async (login: ConnectionInput) => {
    setBusy('typed-read');
    let session: TerminalSession | null = null;
    try {
      session = await api.terminal.create({
        kind: 'ssh',
        deviceId,
        columns: 120,
        rows: 28,
        watch: true,
        protocol: login.protocol,
        username: login.username,
        ...(login.password ? { password: login.password } : {}),
        ...(login.enableSecret ? { enableSecret: login.enableSecret } : {}),
      });
      const result = await api.terminal.readSession(session.id);
      await onReadFinished(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The read could not be completed.');
    } finally {
      if (session) await api.terminal.close(session.id).catch(() => undefined);
      setBusy('');
    }
  };

  /** The read finished inside the pop-up: say what happened and reload everything behind it. */
  const onReadFinished = async (result: TerminalRead) => {
    if (result.problem) setError(result.problem);
    else notify(describeProbe(result as never, Boolean(detail?.connection.hasEnableSecret)));
    await load();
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
      /**
       * Counters over the sidebar's session when there is one — a probe of its own would be a
       * second connection to the switch, sending commands the sidebar never shows. The read
       * announces every command onto the session first, so the collection is visible there too.
       */
      const result = await api.switchManager.probe(deviceId, true, sidebarSession?.id ?? undefined);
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
  const openTerminal = async (manual = false) => {
    if (!detail) return;
    setBusy(manual ? 'terminal-manual' : 'terminal');
    /**
     * A hand-typed login is a telnet idea: SSH authenticates before a shell exists, so there is
     * no prompt on this screen to type into. Say that instead of opening a session that could
     * never log in.
     */
    if (manual && detail.connection.protocol !== 'telnet') {
      setBusy('');
      setError(
        'A hand-typed login needs telnet: SSH authenticates before the terminal exists. Switch this device\'s connection type to telnet in Settings, or use the saved credentials.',
      );
      return;
    }
    /**
     * The terminal is this page's destination either way.
     *
     * Reported requirement: if the connection is telnet, the terminal page opens, and a hand-typed
     * login must be available when the automatic one fails. So the operator is taken to the
     * Terminal page whether the session opened or not — a failure there is a screen with the
     * *Log in by hand* button on it, which is where the account gets typed. A message over the port
     * map would leave them with nothing to type into.
     */
    const pane = await terminal.openSwitchSession(deviceId, { silent: true, manual });
    setBusy('');
    if (pane) {
      notify(
        manual
          ? `Session opened for ${detail.device.name}: type the username, the password and enable, then press Read switch in the terminal.`
          : `Session opened for ${detail.device.name}. It is on the Terminal page.`,
      );
    } else if (detail.connection.protocol === 'telnet') {
      notify(
        `The switch did not accept the automatic login: ${terminal.error || 'see the terminal'}. The Terminal page is open — press Log in by hand on the tab and type the account there.`,
      );
    }
    navigate({ page: 'Terminal' });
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
    if (action === 'history' || action === 'statistics') {
      setActiveTab('statistics');
      return;
    }
    /**
     * A single command needs the connection settings, which are a pop-up now — the tab that held
     * them is gone. Rather than run a command with a login the operator cannot see, open the
     * pop-up, where the account and the secrets are.
     */
    if (action === 'command') {
      setConnectionOpen(true);
      return;
    }
    /**
     * Port changes an operator can send — enable, disable, description, VLAN — go through the mini
     * terminal, not a dialog of their own.
     *
     * Reported requirement, verbatim: right-clicking a port to send a command brings up the mini
     * terminal, logs in, enables `en`, and only then does the Send button perform the operation. So
     * the pop-up is opened on the port that was right-clicked and the button inside it is the last
     * step; the write still runs over that session, never a new connection.
     */
    if (action === 'enable' || action === 'disable' || action === 'restart' || action === 'description' || action === 'vlan') {
      /**
       * The right-clicked port when there is one, otherwise the whole selection — the
       * selection bar's Enable/Disable/VLAN arrives here too, and every port it carries
       * goes to the sidebar's form so the change runs on the one session, on screen.
       */
      const ports = menuSelection ? [menuSelection] : selectedEntries.map((entry) => entry.interfaceName);
      setMenuSelection(null);
      if (!ports.length || !ports[0]) {
        setConnectionOpen(false);
        setError('Choose a port first: the terminal sends the command for the selected port(s).');
        return;
      }
      /**
       * The change happens in the sidebar terminal: its form opens preloaded with these ports
       * and this action, the switch's own prompt gates *Send*, and the commands print on the
       * session the page is already holding.
       */
      setCommandFor({ ports, action });
      setSidebarOpen(true);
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
          {/*
            The probe needs a login, not a username: a telnet vty with only a password is a valid
            device (that is what `password …` means), and it used to leave Refresh disabled with no
            explanation. Only a device with nothing stored is unreadable.
          */}
          {/*
            One button, and it asks the sidebar's terminal to read — not a probe behind a
            spinner. Reported requirement: every command the read sends is visible, on the one
            terminal this page has, in order, with the switch's answers.
          */}
          <Button size="sm" variant="outline" onClick={() => openRead()}>
            <IconRefresh className="size-4" />
            Read device
          </Button>
          <Button size="sm" variant="outline" onClick={() => setConnectionOpen(true)} title="Connection type, username, password and enable password">
            <IconSettings className="size-4" />
            Connection
          </Button>
          {/*
            Two ways in, because they answer two different situations. "Open terminal" uses the
            stored credentials, which is what an operator wants once they are known to be right.
            "Log in by hand" opens the switch with the console taking no part in the login: the
            username, the password and `enable` are typed on the screen, and *Read switch* then
            collects everything from that same session — the only way in when the stored password
            is wrong, the account is unknown, or the vty has just been reconfigured. The sidebar
            offers the same hand-typed door itself, when nothing is stored to log in with.
          */}
          <Button
            size="sm"
            variant="outline"
            onClick={() => void openTerminal(true)}
            disabled={busy === 'terminal-manual' || detail.connection.protocol !== 'telnet'}
            title={
              detail.connection.protocol === 'telnet'
                ? 'Open a terminal and log in by hand: type the username, the password and enable, then read the switch'
                : 'A hand-typed login needs telnet — SSH authenticates before the terminal exists'
            }
          >
            {busy === 'terminal-manual' ? <IconLoader2 className="size-4 animate-spin" /> : <IconKeyboard className="size-4" />}
            Log in by hand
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

      {/*
        A warning only where it is one. A telnet switch may legitimately have no account stored — a
        `password …` vty takes none — and an empty account on telnet is exactly the situation
        "Log in by hand" exists for, so telling the operator it "cannot be read" would be wrong twice
        over.
      */}
      {!detail.connection.username && detail.connection.protocol !== 'telnet' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] text-warning">
          <span>
            This switch has no SSH account, so it cannot log in by itself. Type the connection once and read the switch, or
            log in by hand in the terminal.
          </span>
          <Button size="xs" variant="outline" onClick={() => setConnectionOpen(true)}>
            Set the connection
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
            <Button size="xs" variant="outline" onClick={() => openRead()}>
              Read again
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
        <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-stretch">
          <div ref={tabStripRef} className="min-w-0 max-w-full overflow-x-auto sm:shrink-0">
            <TabsList className="flex w-max min-w-full flex-nowrap">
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
                  {/* Port operations go through the side terminal — the same route the
                      right-click menu takes — so the commands are on the screen the
                      operator is watching, never on a session of their own. */}
                  <Button size="xs" variant="outline" onClick={() => handleAction('enable')} disabled={!capabilities.portEnable}>
                    Enable
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => handleAction('disable')} disabled={!capabilities.portDisable}>
                    Disable
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => handleAction('restart')}
                    disabled={!capabilities.portDisable || !capabilities.portEnable}
                    title="Disable the port, wait 5 seconds, then enable it again"
                  >
                    Restart
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => handleAction('vlan')} disabled={!capabilities.vlans}>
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
              <div className="flex flex-wrap items-center gap-1">
                {/*
                  Reported requirement: *Read device* belongs above the port map — this is the
                  screen the read is for, and it used to live on a card in Switch Manager, one page
                  away from the ports it fills.
                */}
                <Button size="xs" variant="outline" onClick={() => setPortComparisonOpen(true)} disabled={!interfaces.length}>
                  <IconAlertTriangle className="size-3.5" /> Compare manual vs SNMP
                </Button>
                <Button size="xs" onClick={() => openRead()}>
                  {busy === 'probe' ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconRefresh className="size-3.5" />}
                  Read device
                </Button>
                <Button size="xs" variant="outline" onClick={() => setSelection(selectAll(order))} disabled={!order.length}>
                  Select all
                </Button>
              </div>
            </CardHeader>
            <CardContent className="pt-1">
              <PortMap
                interfaces={interfaces}
                /**
                 * The MAC addresses per port, from the summary the page already loads.
                 *
                 * Reported requirement: a column for the MAC address in the port map, and a port
                 * with more than one shows the rest on hover. The summary carries them so this
                 * does not need a second request for a table that can hold thousands of rows.
                 */
                macsByInterface={macSummary?.macsByInterface}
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

        {/*
          The *Port list* tab lived here. Reported: remove it, and put a MAC address column in the
          port map's own list instead — two tables of the same ports are two places for the same
          facts to disagree, and the map's inspection grid already lists every port.
        */}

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
          <SwitchSnmpCard
            deviceId={deviceId}
            onCollected={async () => {
              const samples = await api.switchManager.statistics(deviceId, undefined, 200);
              setSnapshots(samples);
              await load();
            }}
            notify={notify}
          />
          <StatisticsTab
            snapshots={snapshots}
            interfaces={interfaces}
            capabilities={capabilities}
            collecting={busy === 'counters'}
            onRefresh={() => void api.switchManager.statistics(deviceId, undefined, 200).then(setSnapshots)}
            onCollect={collectCounters}
          />
        </TabsContent>

        {/*
          The *Settings* tab lived here. Reported: remove it. The connection is now a pop-up opened
          from the switch card (protocol, username, password, enable password), and the only other
          thing on the tab — an FTP account nothing transferred over — is gone entirely.
        */}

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
      <PortComparisonDialog
        open={portComparisonOpen}
        deviceId={deviceId}
        onClose={() => setPortComparisonOpen(false)}
      />

      <PortDetailsDialog
        open={Boolean(detailsFor)}
        deviceId={deviceId}
        macCount={focused ? macSummary?.byInterface[focused.interfaceName] ?? 0 : 0}
        entry={focused && focused.interfaceName === detailsFor ? focused : interfaces.find((entry) => entry.interfaceName === detailsFor) ?? null}
        onClose={() => setDetailsFor(null)}
        onAction={() => setMenu({ x: window.innerWidth / 2 - 120, y: 160 })}
      />

      {/*
        The connection pop-up: four fields and two exits. *Read switch* uses them once (nothing is
        stored); *Save* stores them. It is opened from the switch card in Switch Manager, from the
        header here, and by a context action that needs the login.
      */}
      <ConnectionDialog
        open={connectionOpen}
        deviceId={deviceId}
        deviceName={detail.device.name}
        address={detail.device.ipAddress}
        connection={detail.connection}
        onClose={() => setConnectionOpen(false)}
        onRead={(input) => {
          setConnectionOpen(false);
          void runTypedRead(input);
        }}
        onSaved={async () => {
          setConnectionOpen(false);
          await load();
          /**
           * A hand-typed session was the fallback for a switch with nothing stored; now that
           * something is stored, the next session is the ordinary automatic one.
           */
          if (sidebarManual) {
            setSidebarManual(false);
            setSidebarAttempt((count) => count + 1);
          }
        }}
        notify={notify}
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
        // Over the sidebar's session when there is one: the selection bar's changes are commands
        // to this switch like any other, and they belong in the same transcript.
        terminalSessionId={sidebarSession?.id ?? undefined}
        onClose={() => setDialogAction(null)}
        onFinished={onFinished}
      />

      {/*
        The switch's terminal, as a right sidebar — closed by default, one click to open or close.
        It is the screen of the session this page opened; the read pop-up, the port changes and the
        counters collection all run on that same session, so everything sent to this switch prints
        here, in order, with the switch's answers.
      */}
      <SwitchTerminalSidebar
        open={sidebarOpen}
        onToggle={() => setSidebarOpen((value) => !value)}
        session={sidebarSession}
        error={sidebarError}
        canCreate={detail.connection.hasPassword}
        manualAvailable={detail.connection.protocol === 'telnet'}
        onRetry={() => setSidebarAttempt((value) => value + 1)}
        onSetConnection={() => setConnectionOpen(true)}
        onLogInByHand={() => setSidebarManual(true)}
        deviceName={detail.device.name}
        address={detail.device.ipAddress}
        interfaces={interfaces}
        onReadFinished={onReadFinished}
        readRequest={sidebarReadRequest}
        initialAction={commandFor}
        onChanged={() => void load()}
      />
    </div>
  );
}

/* -------------------------------------------------------------- statistics */

function SwitchSnmpCard({
  deviceId,
  onCollected,
  notify,
}: {
  deviceId: string;
  onCollected: () => Promise<void>;
  notify: (message: string) => void;
}) {
  const [config, setConfig] = useState<SwitchServices['snmp'] | null>(null);
  const [version, setVersion] = useState<'3' | '2c'>('3');
  const [port, setPort] = useState('161');
  const [username, setUsername] = useState('');
  const [pollEnabled, setPollEnabled] = useState(false);
  const [pollIntervalSeconds, setPollIntervalSeconds] = useState('60');
  const [community, setCommunity] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [privacyPassword, setPrivacyPassword] = useState('');
  const [busy, setBusy] = useState<'save' | 'read' | ''>('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<SwitchSnmpRead | null>(null);

  useEffect(() => {
    let active = true;
    void api.switchManager.services(deviceId).then((response) => {
      if (!active) return;
      setConfig(response.snmp);
      setVersion(response.snmp.version);
      setPort(String(response.snmp.port));
      setUsername(response.snmp.username);
      setPollEnabled(response.snmp.pollEnabled);
      setPollIntervalSeconds(String(response.snmp.pollIntervalSeconds));
    }).catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : 'SNMP settings could not be loaded.');
    });
    // Refresh only last-result metadata; do not overwrite unsaved form edits.
    const pollStatusTimer = window.setInterval(() => {
      void api.switchManager.services(deviceId).then((response) => {
        if (!active) return;
        setConfig((current) => current ? {
          ...current,
          lastPollAt: response.snmp.lastPollAt,
          lastPollError: response.snmp.lastPollError,
        } : current);
      }).catch(() => undefined);
    }, 15000);
    return () => {
      active = false;
      window.clearInterval(pollStatusTimer);
    };
  }, [deviceId]);

  const save = async () => {
    setBusy('save');
    setError('');
    try {
      const saved = await api.switchManager.saveServices(deviceId, {
        snmpVersion: version,
        snmpPort: Number(port),
        snmpPollEnabled: pollEnabled,
        snmpPollIntervalSeconds: Number(pollIntervalSeconds),
        ...(version === '3'
          ? {
              snmpUsername: username,
              snmpSecurityLevel: 'authPriv',
              snmpAuthProtocol: 'sha',
              snmpPrivacyProtocol: 'aes',
              ...(authPassword ? { snmpAuthPassword: authPassword } : {}),
              ...(privacyPassword ? { snmpPrivacyPassword: privacyPassword } : {}),
            }
          : { snmpCommunity: community }),
      });
      setConfig(saved.snmp);
      setPollEnabled(saved.snmp.pollEnabled);
      setPollIntervalSeconds(String(saved.snmp.pollIntervalSeconds));
      setAuthPassword('');
      setPrivacyPassword('');
      setCommunity('');
      notify('SNMP settings saved. Credentials are encrypted at rest.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'SNMP settings could not be saved.');
    } finally {
      setBusy('');
    }
  };

  const read = async () => {
    setBusy('read');
    setError('');
    try {
      const next = await api.switchManager.snmpRead(deviceId);
      setResult(next);
      await onCollected();
      notify('SNMP read completed: ' + next.interfaces.length + ' interfaces returned by SNMPv' + next.protocol + '.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'SNMP read failed.');
    } finally {
      setBusy('');
    }
  };

  return (
    <Card className="mb-2">
      <CardHeader className="flex flex-col items-start justify-between gap-2 pb-2 sm:flex-row">
        <div>
          <CardTitle className="flex items-center gap-1.5 text-sm">
            <IconNetwork className="size-4 text-primary" /> SNMP monitoring
          </CardTitle>
          <CardDescription className="text-[11px]">
            Read-only IF-MIB and IF-X-MIB polling. SNMPv3 authPriv is recommended.
          </CardDescription>
        </div>
        <div className="flex w-full flex-wrap gap-1 sm:w-auto">
          <Button size="xs" variant="outline" onClick={() => void save()} disabled={busy !== ''}>
            {busy === 'save' ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconSettings className="size-3.5" />} Save
          </Button>
          <Button size="xs" onClick={() => void read()} disabled={busy !== '' || !config?.configured}>
            {busy === 'read' ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconRefresh className="size-3.5" />} Read SNMP
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 pt-0">
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
            Version
            <select className="h-8 rounded border border-border bg-background px-2 text-[11px] text-foreground" value={version} onChange={(event) => setVersion(event.target.value as '3' | '2c')}>
              <option value="3">SNMPv3</option>
              <option value="2c">SNMPv2c (legacy)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
            UDP port
            <Input className="h-8 text-[11px]" value={port} onChange={(event) => setPort(event.target.value)} inputMode="numeric" />
          </label>
          {version === '3' ? (
            <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
              SNMPv3 username
              <Input className="h-8 text-[11px]" value={username} onChange={(event) => setUsername(event.target.value)} />
            </label>
          ) : (
            <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
              Read community
              <Input className="h-8 text-[11px]" type="password" value={community} onChange={(event) => setCommunity(event.target.value)} placeholder={config?.hasCommunity ? 'leave blank to keep' : 'required'} />
            </label>
          )}
          {version === '3' && (
            <>
              <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
                Authentication (SHA)
                <Input className="h-8 text-[11px]" type="password" value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} placeholder={config?.hasAuthPassword ? 'leave blank to keep' : 'at least 8 characters'} />
              </label>
              <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
                Privacy (AES)
                <Input className="h-8 text-[11px]" type="password" value={privacyPassword} onChange={(event) => setPrivacyPassword(event.target.value)} placeholder={config?.hasPrivacyPassword ? 'leave blank to keep' : 'at least 8 characters'} />
              </label>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-3 rounded border border-border bg-secondary/20 p-2">
          <label className="flex items-center gap-2 text-[11px] text-foreground">
            <input
              type="checkbox"
              checked={pollEnabled}
              onChange={(event) => setPollEnabled(event.target.checked)}
              disabled={busy !== '' || !config?.configured}
              className="size-3.5 accent-primary"
            />
            Enable automatic SNMP polling
          </label>
          <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
            Poll interval
            <select
              className="h-8 min-w-32 rounded border border-border bg-background px-2 text-[11px] text-foreground"
              value={pollIntervalSeconds}
              onChange={(event) => setPollIntervalSeconds(event.target.value)}
              disabled={busy !== '' || !pollEnabled || !config?.configured}
            >
              <option value="30">30 seconds</option>
              <option value="60">1 minute</option>
              <option value="120">2 minutes</option>
              <option value="300">5 minutes</option>
              <option value="600">10 minutes</option>
              <option value="900">15 minutes</option>
              <option value="1800">30 minutes</option>
              <option value="3600">60 minutes</option>
            </select>
          </label>
          <div className="min-w-0 flex-1 text-[10px] text-muted-foreground">
            <p>{config?.pollEnabled ? `Automatic polling enabled every ${config.pollIntervalSeconds}s.` : 'Automatic polling is off until explicitly enabled and saved.'}</p>
            <p>Last poll: {config?.lastPollAt ? new Date(config.lastPollAt).toLocaleString() : 'Never'}</p>
            {config?.lastPollError && <p className="mt-1 text-error">{config.lastPollError}</p>}
          </div>
        </div>

        {version === '2c' && (
          <p className="rounded border border-warning/40 bg-warning/10 px-2 py-1 text-[10px] text-warning">
            SNMPv2c Community is transmitted without encryption. Prefer SNMPv3 authPriv.
          </p>
        )}
        {version === '3' && (
          <p className="text-[10px] text-muted-foreground">
            Security level: authPriv · Authentication: SHA · Privacy: AES. Secret fields are never returned by the API.
          </p>
        )}
        {error && <p className="rounded border border-error/40 bg-error/10 px-2 py-1 text-[11px] text-error">{error}</p>}
        {result && (
          <div className="flex flex-col gap-1">
            <p className="text-[11px] text-muted-foreground">
              {result.system.name || result.deviceName} · {result.system.description || 'No sysDescr'} · {new Date(result.capturedAt).toLocaleString()}
            </p>
            <div className="max-h-44 max-w-full overflow-auto rounded border border-border">
              <Table>
                <THead><TR><TH>Interface</TH><TH>Admin</TH><TH>Oper</TH><TH>SNMP PVID</TH><TH>Speed</TH><TH>RX bytes</TH><TH>TX bytes</TH></TR></THead>
                <TBody>
                  {result.interfaces.map((entry) => (
                    <TR key={entry.ifIndex}>
                      <TD className="font-mono text-[10px]">{entry.interfaceName}</TD>
                      <TD className="text-[10px]">{entry.adminStatus}</TD>
                      <TD className="text-[10px]">{entry.operStatus}</TD>
                      <TD className="text-[10px]">{entry.vlanId ?? '—'}</TD>
                      <TD className="text-[10px]">{entry.speedMbps === null ? '—' : String(entry.speedMbps) + ' Mbps'}</TD>
                      <TD className="text-[10px]">{entry.rxBytes ?? '—'}</TD>
                      <TD className="text-[10px]">{entry.txBytes ?? '—'}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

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

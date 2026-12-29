import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconBroadcast, IconDeviceDesktop, IconKey, IconPlus, IconRefresh, IconShieldCheck, IconWifi, IconX, IconSettings, IconMonitor } from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api, deviceTypeLabel, launchTeamViewerDevice, type DeviceAccessRecord, type GuacamoleSettings, type GuacamoleRdpSession } from '@/lib/api';
import { useConsole } from '@/state/use-console';
import { PageActions, PageTabs } from '@/components/layout/page-frame';

type TargetType = 'ilo' | 'device';
type RemoteTab = {
  key: string;
  row: DeviceAccessRecord;
  frameUrl: string;
  frameLoading: boolean;
  expiresAt: string;
  busy: boolean;
  error: string;
  notice: string;
  allowInvalidTls: boolean;
  rdpSession?: GuacamoleRdpSession;
};
type TargetGroup = { branchName: string; rows: DeviceAccessRecord[] };

type GuacClient = {
  getDisplay: () => { getElement: () => HTMLElement };
  connect: (data?: string) => void;
  disconnect: () => void;
  sendSize: (width: number, height: number, dpi: number) => void;
  sendMouseState: (state: unknown, applyDisplayScale?: boolean) => void;
  sendKeyEvent: (pressed: boolean, keysym: number) => void;
  onstatechange?: (state: number) => void;
  onerror?: (status: unknown) => void;
};
type GuacLibrary = {
  Client: (new (tunnel: unknown) => GuacClient) & { State?: { CONNECTED?: number } };
  WebSocketTunnel: new (url: string) => unknown;
  Mouse: new (element: HTMLElement) => { onEach?: (events: string[], callback: (event: { state: unknown }) => void) => void };
  Keyboard: new (element: HTMLElement) => { onkeydown?: (keysym: number) => void; onkeyup?: (keysym: number) => void };
};
declare global {
  interface Window { Guacamole?: GuacLibrary }
}

let guacamoleScriptPromise: Promise<GuacLibrary> | null = null;
function loadGuacamoleLibrary(): Promise<GuacLibrary> {
  if (window.Guacamole) return Promise.resolve(window.Guacamole);
  if (!guacamoleScriptPromise) {
    guacamoleScriptPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>('script[data-hyperfamily-guacamole]');
      const script = existing ?? document.createElement('script');
      script.dataset.hyperfamilyGuacamole = 'true';
      script.src = '/api/v1/device-access/guacamole/client.js';
      script.async = true;
      script.onload = () => window.Guacamole ? resolve(window.Guacamole) : reject(new Error('Guacamole client library did not initialize.'));
      script.onerror = () => {
        script.remove();
        guacamoleScriptPromise = null;
        reject(new Error('Unable to load the Guacamole browser client. Check the configured Guacamole server.'));
      };
      if (!existing) document.head.appendChild(script);
    });
  }
  return guacamoleScriptPromise;
}

function GuacamoleRdpDisplay({ session }: { session: GuacamoleRdpSession }) {
  const displayRef = useRef<HTMLDivElement | null>(null);
  const [connectionState, setConnectionState] = useState('Starting Guacamole client…');
  const [failure, setFailure] = useState('');

  useEffect(() => {
    let disposed = false;
    let client: GuacClient | null = null;
    let connected = false;
    let resizeObserver: ResizeObserver | null = null;

    void loadGuacamoleLibrary().then(Guacamole => {
      if (disposed || !displayRef.current) return;
      const tunnel = new Guacamole.WebSocketTunnel(session.tunnelUrl);
      client = new Guacamole.Client(tunnel);
      const display = client.getDisplay().getElement();
      display.style.width = '100%';
      display.style.height = '100%';
      display.style.minHeight = '560px';
      display.tabIndex = 0;
      displayRef.current.replaceChildren(display);

      const mouse = new Guacamole.Mouse(display);
      mouse.onEach?.(['mousedown', 'mouseup', 'mousemove'], event => client?.sendMouseState(event.state, true));
      const keyboard = new Guacamole.Keyboard(display);
      keyboard.onkeydown = keysym => client?.sendKeyEvent(true, keysym);
      keyboard.onkeyup = keysym => client?.sendKeyEvent(false, keysym);

      client.onstatechange = state => {
        if (disposed || !client) return;
        connected = state === (Guacamole.Client.State?.CONNECTED ?? 3);
        setConnectionState(connected ? 'Connected' : state === 0 || state === 1 ? 'Connecting…' : 'Session state ' + state);
      };
      client.onerror = status => {
        if (disposed) return;
        const message = status && typeof status === 'object' && 'message' in status
          ? String((status as {message: unknown}).message)
          : 'Guacamole could not establish the RDP connection.';
        setFailure(message);
        setConnectionState('Connection error');
      };

      resizeObserver = new ResizeObserver(entries => {
        const rect = entries[0]?.contentRect;
        if (!rect || rect.width < 160 || rect.height < 160 || !connected || !client) return;
        client.sendSize(Math.max(800, Math.floor(rect.width)), Math.max(560, Math.floor(rect.height)));
      });
      resizeObserver.observe(displayRef.current);

      const query = new URLSearchParams({
        GUAC_DATA_SOURCE: session.dataSource,
        GUAC_ID: session.connectionId,
        GUAC_TYPE: 'rdp',
        GUAC_WIDTH: String(Math.max(1024, Math.floor(displayRef.current.clientWidth))),
        GUAC_HEIGHT: '700',
        GUAC_DPI: '96',
        GUAC_TOKEN: session.authToken,
      });
      client.connect(query.toString());
    }).catch(cause => {
      if (disposed) return;
      setFailure(cause instanceof Error ? cause.message : 'Guacamole client could not be loaded.');
      setConnectionState('Client unavailable');
    });

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      client?.disconnect();
      if (displayRef.current) displayRef.current.replaceChildren();
    };
  }, [session.authToken, session.connectionId, session.dataSource, session.tunnelUrl]);

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-[#111827]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary/60 px-3 py-2">
        <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
          <span className={'size-2 rounded-full ' + (connectionState === 'Connected' ? 'bg-success' : failure ? 'bg-error' : 'bg-warning')} />
          <span>{connectionState}</span>
          <span>· Guacamole RDP</span>
        </div>
        <span className="text-[10px] text-muted-foreground">Temporary access token · expires {new Date(session.expiresAt).toLocaleTimeString()}</span>
      </div>
      {failure && <div role="alert" className="border-b border-error/30 bg-error/10 px-3 py-2 text-xs text-error">{failure}</div>}
      <div ref={displayRef} className="min-h-[560px] w-full overflow-auto bg-[#111827]" aria-label="Remote Windows desktop" />
    </div>
  );
}

const targetKey = (row: DeviceAccessRecord) => row.assignment_type + ':' + row.target_id;
const targetLabel = (row: DeviceAccessRecord) => row.assignment_type === 'ilo' ? 'iLO' : deviceTypeLabel(row.device_type);
const isBrowserTarget = (row: DeviceAccessRecord) => row.assignment_type === 'ilo' || row.device_type === 'nvr';
const isWindowsTarget = (row: DeviceAccessRecord) => row.assignment_type === 'device' && ['checkout', 'client', 'server'].includes(row.device_type);

export function RemoteDesktopView({ targetType, targetId }: { targetType?: TargetType; targetId?: string }) {
  const { navigate } = useConsole();
  const [rows, setRows] = useState<DeviceAccessRecord[]>([]);
  const [settings, setSettings] = useState({ launcherReady: false, teamviewerConfigured: false });
  const [guacamoleSettings, setGuacamoleSettings] = useState<GuacamoleSettings>({configured:false,baseUrl:'',secretConfigured:false});
  const [guacSettingsOpen, setGuacSettingsOpen] = useState(false);
  const [guacDraft, setGuacDraft] = useState({baseUrl:'',sharedSecret:''});
  const [guacSaving, setGuacSaving] = useState(false);
  const [guacError, setGuacError] = useState('');
  const [tabs, setTabs] = useState<RemoteTab[]>([]);
  const [activeKey, setActiveKey] = useState('workspace');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const initialTargetOpened = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [deviceRows, accessSettings, guacSettings] = await Promise.all([api.deviceAccess.devices(), api.deviceAccess.settings(), api.deviceAccess.guacamoleSettings()]);
      setRows(deviceRows);
      setSettings({ launcherReady: accessSettings.launcherReady, teamviewerConfigured: accessSettings.teamviewerConfigured });
      setGuacamoleSettings(guacSettings);
      setGuacDraft(current => ({...current,baseUrl:guacSettings.baseUrl || current.baseUrl}));
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Remote access targets could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const targets = useMemo(
    () => rows.filter((row) => row.assignment_type === 'ilo' || (row.assignment_type === 'device' && (row.device_type === 'nvr' || isWindowsTarget(row)))),
    [rows],
  );

  const groups = useMemo<TargetGroup[]>(() => {
    const grouped = new Map<string, DeviceAccessRecord[]>();
    for (const row of targets) {
      const branchName = row.branch_name || 'Unassigned branch';
      grouped.set(branchName, [...(grouped.get(branchName) ?? []), row]);
    }
    return [...grouped.entries()].map(([branchName, groupedRows]) => ({ branchName, rows: groupedRows }));
  }, [targets]);

  const updateTab = useCallback((key: string, patch: Partial<RemoteTab>) => {
    setTabs((current) => current.map((tab) => tab.key === key ? { ...tab, ...patch } : tab));
  }, []);

  const connectTab = useCallback(async (tab: RemoteTab) => {
    if (!isBrowserTarget(tab.row)) return;
    if (!tab.row.management_ip || !tab.row.credential_id) {
      updateTab(tab.key, { error: !tab.row.management_ip ? 'Set a management IP in Devices first.' : 'Assign a credential in Credential Manager first.' });
      return;
    }
    updateTab(tab.key, { busy: true, error: '', notice: '', frameUrl: '', frameLoading: false, expiresAt: '' });
    try {
      const type = tab.row.assignment_type === 'ilo' ? 'ilo' : 'device';
      const session = await api.deviceAccess.startRemoteSession(type, tab.row.target_id, tab.allowInvalidTls);
      updateTab(tab.key, {
        frameUrl: session.url,
        expiresAt: session.expiresAt,
        frameLoading: true,
        notice: 'Secure in-app management session started.',
      });
    } catch (cause) {
      updateTab(tab.key, { error: cause instanceof Error ? cause.message : 'Could not start the internal remote session.' });
    } finally {
      updateTab(tab.key, { busy: false });
    }
  }, [updateTab]);

  const openTarget = useCallback(async (row: DeviceAccessRecord) => {
    const key = targetKey(row);
    const existing = tabs.find((tab) => tab.key === key);
    if (existing) {
      setActiveKey(key);
      return;
    }
    const tab: RemoteTab = {
      key,
      row,
      frameUrl: '',
      frameLoading: false,
      expiresAt: '',
      busy: false,
      error: '',
      notice: '',
      allowInvalidTls: false,
    };
    setTabs((current) => [...current, tab]);
    setActiveKey(key);
    if (isBrowserTarget(row) && row.management_ip && row.credential_id) {
      await connectTab(tab);
    }
  }, [tabs, connectTab]);

  useEffect(() => {
    if (loading || initialTargetOpened.current || !targetType || !targetId) return;
    const target = rows.find((row) => row.assignment_type === targetType && row.target_id === targetId);
    if (target) {
      initialTargetOpened.current = true;
      void openTarget(target);
    }
  }, [loading, rows, targetType, targetId, openTarget]);

  useEffect(() => {
    if (!pickerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setPickerOpen(false); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pickerOpen]);

  const closeTab = (key: string) => {
    const index = tabs.findIndex((tab) => tab.key === key);
    const next = tabs.filter((tab) => tab.key !== key);
    setTabs(next);
    if (activeKey === key) setActiveKey(next[index - 1]?.key ?? next[0]?.key ?? 'workspace');
  };

  const connectRdp = useCallback(async (tab: RemoteTab) => {
    if (!tab.row.management_ip || !tab.row.credential_id) {
      updateTab(tab.key, { error: !tab.row.management_ip ? 'Add a management IP in Devices first.' : 'Assign a Windows credential in Credential Manager first.' });
      return;
    }
    if (!guacamoleSettings.configured) {
      setGuacSettingsOpen(true);
      updateTab(tab.key, { error: 'Configure the Guacamole server and JSON authentication key before connecting.' });
      return;
    }
    updateTab(tab.key, { busy: true, error: '', notice: '', rdpSession: undefined });
    try {
      const session = await api.deviceAccess.startGuacamoleRdpSession(tab.row.id);
      updateTab(tab.key, { rdpSession: session, notice: 'Guacamole RDP session created. The desktop is opening inside this tab.' });
    } catch (cause) {
      updateTab(tab.key, { error: cause instanceof Error ? cause.message : 'Could not create the Guacamole RDP session.' });
    } finally {
      updateTab(tab.key, { busy: false });
    }
  }, [guacamoleSettings.configured, updateTab]);

  const saveGuacamoleSettings = async () => {
    setGuacSaving(true);
    setGuacError('');
    try {
      const saved = await api.deviceAccess.saveGuacamoleSettings(guacDraft);
      setGuacamoleSettings(saved);
      setGuacDraft({baseUrl:saved.baseUrl,sharedSecret:''});
      setGuacSettingsOpen(false);
    } catch (cause) {
      setGuacError(cause instanceof Error ? cause.message : 'Guacamole settings could not be saved.');
    } finally {
      setGuacSaving(false);
    }
  };

  const launchTeamViewer = (tab: RemoteTab) => {
    launchTeamViewerDevice(tab.row.id);
    updateTab(tab.key, { notice: 'TeamViewer LAN launch request sent to the HyperFamily Windows launcher.', error: '' });
  };

  const activeTab = tabs.find((tab) => tab.key === activeKey);
  const onlineCredentialCount = targets.filter((row) => Boolean(row.management_ip && row.credential_id)).length;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <PageActions>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5" aria-label="Remote desktop summary">
          <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/70 px-2 py-1 text-[10px]"><span className="text-muted-foreground">Remote targets</span><b className="tabular-nums">{targets.length}</b></span>
          <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/70 px-2 py-1 text-[10px]"><span className="text-muted-foreground">Browser targets</span><b className="tabular-nums">{targets.filter(isBrowserTarget).length}</b></span>
          <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/70 px-2 py-1 text-[10px]"><span className="text-muted-foreground">Windows endpoints</span><b className="tabular-nums">{targets.filter(isWindowsTarget).length}</b></span>
          <span className="inline-flex items-center gap-1 rounded-md border border-success/20 bg-success/5 px-2 py-1 text-[10px]"><span className="text-muted-foreground">Ready</span><b className="tabular-nums text-success">{onlineCredentialCount}</b></span>
        </div>
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}><IconRefresh className={'size-3.5 ' + (loading ? 'animate-spin' : '')} /> Refresh devices</Button>
        <Button size="sm" variant="outline" onClick={() => setGuacSettingsOpen(true)}><IconSettings className="size-3.5" /> Configure Guacamole</Button>
        <Button size="sm" variant="outline" onClick={() => navigate({ page: 'Credentials' })}><IconKey className="size-3.5" /> Credential Manager</Button>
      </PageActions>

      {error && <div role="alert" className="rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">{error}</div>}

      <PageTabs>
        <div className="flex w-full min-w-0 items-center gap-2">
          <div role="tablist" aria-label="Remote desktop workspace tabs" className="flex min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto overflow-y-hidden whitespace-nowrap rounded-lg border border-border bg-secondary/50 p-1">
            <button type="button" role="tab" aria-selected={activeKey === 'workspace'} onClick={() => setActiveKey('workspace')} className={'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-2 text-xs font-medium transition-colors ' + (activeKey === 'workspace' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
              <IconBroadcast className="size-3.5" /> Workspace
            </button>
            {tabs.map((tab) => {
              const active = activeKey === tab.key;
              return (
                <div key={tab.key} className={'group inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ' + (active ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
                  <IconWifi className={'size-3 shrink-0 ' + (tab.frameUrl || tab.rdpSession ? 'text-success' : tab.busy ? 'text-warning' : 'text-muted-foreground')} />
                  <button type="button" role="tab" aria-selected={active} aria-label={'Switch to ' + tab.row.name} className="max-w-[180px] truncate" onClick={() => setActiveKey(tab.key)}>{tab.row.name}</button>
                  <button type="button" aria-label={'Close ' + tab.row.name} className="grid size-7 place-items-center rounded opacity-60 hover:bg-error/20 hover:text-error hover:opacity-100" onClick={() => closeTab(tab.key)}><IconX className="size-3" /></button>
                </div>
              );
            })}
          </div>
          <button type="button" onClick={() => setPickerOpen(true)} title="Open a new remote tab" className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-border bg-card px-3 py-2 text-xs font-semibold text-foreground shadow-sm hover:bg-accent">
            <IconPlus className="size-3.5" /> New Tab
          </button>
        </div>
      </PageTabs>

      {pickerOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" role="presentation" onMouseDown={() => setPickerOpen(false)}>
          <section role="dialog" aria-modal="true" aria-labelledby="remote-new-tab-title" className="flex max-h-[82vh] w-[min(94vw,680px)] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
            <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
              <div className="flex items-center gap-2"><div className="grid size-9 place-items-center rounded-lg bg-primary/10 text-primary"><IconBroadcast className="size-5" /></div><div><h2 id="remote-new-tab-title" className="text-sm font-semibold">Open a remote desktop tab</h2><p className="text-[10px] text-muted-foreground">Choose a registered device to open it in a new tab.</p></div></div>
              <button type="button" aria-label="Close dialog" onClick={() => setPickerOpen(false)} className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><IconX className="size-4" /></button>
            </header>
            <div className="space-y-3 overflow-y-auto p-4">
              {loading ? <p className="py-5 text-center text-xs text-muted-foreground">Loading remote devices…</p> : groups.length === 0 ? <p className="rounded-lg border border-dashed border-border p-5 text-center text-xs text-muted-foreground">No supported remote devices are registered.</p> : groups.map((group) => (
                <div key={group.branchName} className="overflow-hidden rounded-lg border border-border/70">
                  <div className="border-b border-border/70 bg-secondary/30 px-3 py-2 text-xs font-semibold">{group.branchName}<span className="ml-2 text-[10px] font-normal text-muted-foreground">{group.rows.length} devices</span></div>
                  <div className="grid gap-1 p-2 sm:grid-cols-2">
                    {group.rows.map((row) => (
                      <button key={targetKey(row)} type="button" onClick={() => { setPickerOpen(false); void openTarget(row); }} className="flex min-w-0 items-center gap-2 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-accent">
                        <IconDeviceDesktop className="size-4 shrink-0 text-primary" />
                        <span className="min-w-0 flex-1"><b className="block truncate text-xs">{row.name}</b><span className="block truncate text-[10px] text-muted-foreground">{targetLabel(row)} · {row.management_ip || 'No IP address'}</span></span>
                        <IconPlus className="size-3.5 shrink-0 text-muted-foreground" />
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <footer className="flex justify-end border-t border-border px-4 py-2.5"><Button size="sm" variant="outline" onClick={() => setPickerOpen(false)}>Cancel</Button></footer>
          </section>
        </div>
      )}

      {guacSettingsOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" role="presentation" onMouseDown={() => setGuacSettingsOpen(false)}>
          <section role="dialog" aria-modal="true" aria-labelledby="guac-settings-title" className="w-[min(94vw,560px)] overflow-hidden rounded-xl border border-border bg-card shadow-2xl" onMouseDown={event => event.stopPropagation()}>
            <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
              <div className="flex items-center gap-2"><div className="grid size-8 place-items-center rounded-lg bg-primary/10 text-primary"><IconMonitor className="size-4"/></div><div><h2 id="guac-settings-title" className="text-sm font-semibold">Configure Apache Guacamole</h2><p className="text-[10px] text-muted-foreground">Connect the browser workspace to your Guacamole server.</p></div></div>
              <button type="button" aria-label="Close Guacamole settings" onClick={() => setGuacSettingsOpen(false)} className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-accent"><IconX className="size-4"/></button>
            </header>
            <form className="space-y-3 p-4" onSubmit={event => {event.preventDefault();void saveGuacamoleSettings();}}>
              {guacError && <div role="alert" className="rounded-md border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">{guacError}</div>}
              <div>
                <label className="mb-1 block text-xs font-medium" htmlFor="guac-base-url">Guacamole base URL</label>
                <input id="guac-base-url" value={guacDraft.baseUrl} onChange={event => setGuacDraft(current => ({...current,baseUrl:event.target.value}))} placeholder="https://guac.example.local/guacamole" className="h-9 w-full rounded-md border border-border bg-input px-3 text-xs outline-none focus:border-primary/60" required />
                <p className="mt-1 text-[10px] text-muted-foreground">Use the base application URL, including /guacamole when that is the configured context path.</p>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium" htmlFor="guac-shared-secret">JSON authentication shared key (128-bit)</label>
                <input id="guac-shared-secret" type="password" autoComplete="new-password" value={guacDraft.sharedSecret} onChange={event => setGuacDraft(current => ({...current,sharedSecret:event.target.value}))} placeholder={guacamoleSettings.secretConfigured ? 'Saved securely — leave empty to keep it' : '32 hexadecimal characters'} className="h-9 w-full rounded-md border border-border bg-input px-3 text-xs outline-none focus:border-primary/60" />
                <p className="mt-1 text-[10px] text-muted-foreground">{guacamoleSettings.secretConfigured ? 'A shared key is already stored encrypted. Enter a new value only to rotate it.' : 'Paste the same 32-character hexadecimal key configured as json-secret-key in Guacamole.'}</p>
              </div>
              <div className="rounded-md border border-border/70 bg-secondary/30 p-2.5 text-[10px] leading-relaxed text-muted-foreground">
                Guacamole must have the JSON authentication extension enabled, use HTTPS, and allow this HyperFamily origin for WebSocket connections. The RDP account password stays on the backend and is never sent to the browser.
              </div>
              <div className="flex justify-end gap-2 border-t border-border pt-3">
                <Button type="button" size="sm" variant="outline" onClick={() => setGuacSettingsOpen(false)}>Cancel</Button>
                <Button type="submit" size="sm" disabled={guacSaving || !guacDraft.baseUrl.trim() || (!guacamoleSettings.secretConfigured && !guacDraft.sharedSecret.trim())}>{guacSaving ? 'Saving…' : 'Save Guacamole settings'}</Button>
              </div>
            </form>
          </section>
        </div>
      )}

      {activeKey === 'workspace' || !activeTab ? (
        <div className="flex min-w-0 flex-col gap-3">
          <section className="overflow-hidden rounded-xl border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2.5"><div><h2 className="text-xs font-semibold">Available devices</h2><p className="text-[10px] text-muted-foreground">Select a device to open a dedicated tab. Each tab keeps its own remote session.</p></div><Badge variant="secondary">{targets.length} available</Badge></div>
            <div className="space-y-3 p-3">
              {loading && <p className="py-5 text-center text-xs text-muted-foreground">Loading remote devices…</p>}
              {!loading && groups.map((group) => (
                <div key={group.branchName} className="overflow-hidden rounded-lg border border-border/70">
                  <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-secondary/30 px-3 py-2"><p className="text-xs font-semibold">{group.branchName}</p><Badge variant="outline">{group.rows.length} devices</Badge></div>
                  <div className="grid gap-2 p-2 sm:grid-cols-2 xl:grid-cols-3">
                    {group.rows.map((row) => (
                      <button key={targetKey(row)} type="button" onClick={() => void openTarget(row)} className="flex min-w-0 items-center gap-3 rounded-lg border border-border/70 bg-background/60 p-3 text-left transition-colors hover:border-primary/40 hover:bg-primary/5">
                        <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><IconDeviceDesktop className="size-4" /></div>
                        <span className="min-w-0 flex-1"><b className="block truncate text-xs">{row.name}</b><span className="mt-0.5 block truncate text-[10px] text-muted-foreground">{targetLabel(row)} · {row.management_ip || 'No IP address'}</span><span className="mt-0.5 block truncate text-[10px] text-muted-foreground">{row.credential_name || 'Credential not assigned'}</span></span>
                        <span className="shrink-0"><Badge variant={row.credential_id && row.management_ip ? 'success' : 'warning'}>{row.credential_id && row.management_ip ? 'Ready' : 'Needs setup'}</Badge></span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {!loading && targets.length === 0 && <div className="rounded-lg border border-dashed border-border p-8 text-center"><IconBroadcast className="mx-auto size-7 text-muted-foreground" /><p className="mt-2 text-xs font-semibold">No remote devices yet</p><p className="mt-1 text-[10px] text-muted-foreground">Add iLO details in Devices or register NVR, Checkout, Client and Server devices in the inventory.</p></div>}
            </div>
          </section>
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-2">
          {tabs.map((tab) => (
            <div key={tab.key} style={{display:activeKey===tab.key?'block':'none'}} className="min-w-0 space-y-2">

        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
            <div className="min-w-0"><p className="truncate text-xs font-semibold">{tab.row.name}</p><p className="truncate text-[10px] text-muted-foreground">{targetLabel(tab.row)} · {tab.row.branch_name} · {tab.row.management_ip || 'No IP address'}</p></div>
            <div className="flex items-center gap-1.5"><Badge variant={tab.frameUrl || tab.rdpSession ? 'success' : tab.busy ? 'warning' : 'secondary'}>{tab.frameUrl || tab.rdpSession ? 'Connected' : tab.busy ? 'Connecting' : 'Not connected'}</Badge><Button size="sm" variant="outline" onClick={() => closeTab(tab.key)}>Close tab</Button></div>
          </div>

          {tab.error && <div role="alert" className="rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">{tab.error}</div>}
          {tab.notice && <div role="status" className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">{tab.notice}</div>}

          {isBrowserTarget(tab.row) ? (
            <Card className="min-w-0 overflow-hidden">
              <CardHeader>
                <div><CardTitle className="flex items-center gap-2"><IconShieldCheck className="size-4 text-success" /> Embedded management session</CardTitle><CardDescription>HyperFamily opens this iLO or NVR management page inside the current tab and uses the credential assigned in Credential Manager.</CardDescription></div>
                {tab.frameUrl && <Button size="sm" variant="outline" onClick={() => updateTab(tab.key, { frameUrl: '', frameLoading: false, expiresAt: '', notice: 'Remote view closed.' })}>Close session</Button>}
              </CardHeader>
              <CardContent className="space-y-2 pt-2">
                {Boolean(tab.row.secure) && <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border/70 bg-secondary/20 p-2 text-[10px] leading-relaxed"><input type="checkbox" className="mt-0.5" checked={tab.allowInvalidTls} onChange={(event) => updateTab(tab.key, { allowInvalidTls: event.target.checked })} /><span><b>Allow self-signed / untrusted TLS certificate</b><br />Enable only for this known LAN management device when its certificate is self-signed or expired. Reconnect after changing this option.</span></label>}
                {!tab.frameUrl ? (
                  <div className="grid min-h-[420px] place-items-center rounded-lg border border-dashed border-border bg-secondary/10 p-8 text-center">
                    <div className="max-w-md"><div className="mx-auto grid size-14 place-items-center rounded-2xl bg-primary/10 text-primary"><IconBroadcast className="size-7" /></div><p className="mt-3 text-sm font-semibold">{tab.busy ? 'Connecting to device…' : 'Management session is ready'}</p><p className="mt-1 text-xs leading-relaxed text-muted-foreground">Start or retry the embedded session. The connection is restricted to this registered device and expires after 20 minutes.</p><Button className="mt-4" size="sm" onClick={() => void connectTab(tab)} disabled={tab.busy || !tab.row.management_ip || !tab.row.credential_id}><IconWifi className="size-3.5" />{tab.busy ? 'Connecting…' : 'Connect inside HyperFamily'}</Button></div>
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-lg border border-border bg-background">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary/30 px-3 py-2"><div className="flex items-center gap-2 text-[10px] text-muted-foreground"><span className="size-2 rounded-full bg-success" /><span>Embedded management session</span>{tab.expiresAt && <span>· Expires {new Date(tab.expiresAt).toLocaleTimeString()}</span>}</div><Badge variant="success">Inside app</Badge></div>
                    {tab.frameLoading && <p className="px-3 py-1 text-[10px] text-muted-foreground">Loading device interface…</p>}
                    <iframe key={tab.frameUrl} title={tab.row.name + ' management interface'} src={tab.frameUrl} sandbox="allow-scripts allow-forms allow-downloads" referrerPolicy="no-referrer" onLoad={() => updateTab(tab.key, { frameLoading: false })} className="h-[72vh] min-h-[520px] w-full border-0 bg-white" />
                  </div>
                )}
              </CardContent>
            </Card>
          ) : (
            <Card className="min-w-0 overflow-hidden">
              <CardHeader><div><CardTitle className="flex items-center gap-2"><IconDeviceDesktop className="size-4 text-primary" /> Windows remote endpoint</CardTitle><CardDescription>Connect through Apache Guacamole. The remote desktop is rendered inside HyperFamily and remains isolated to this device tab.</CardDescription></div></CardHeader>
              <CardContent className="space-y-3 pt-2">
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-secondary/10 p-3"><div className="min-w-0 flex-1"><p className="text-xs font-semibold">{tab.row.name}</p><p className="text-[10px] text-muted-foreground">{deviceTypeLabel(tab.row.device_type)} · {tab.row.branch_name} · {tab.row.management_ip || 'No IP address'}</p></div><Badge variant={tab.row.credential_id ? 'success' : 'warning'}>{tab.row.credential_name || 'No credential assigned'}</Badge></div>
                {!guacamoleSettings.configured && <p className="rounded-md border border-warning/30 bg-warning/10 p-2 text-[10px] text-warning">Guacamole is not configured. Use Configure Guacamole in the page header.</p>}
                {tab.rdpSession ? (
                  <div className="space-y-2">
                    <GuacamoleRdpDisplay session={tab.rdpSession} />
                    <div className="flex justify-end"><Button size="sm" variant="outline" onClick={() => updateTab(tab.key,{rdpSession:undefined,notice:'RDP session closed.'})}>Close RDP session</Button></div>
                  </div>
                ) : (
                  <div className="grid min-h-[220px] place-items-center rounded-lg border border-dashed border-border bg-secondary/10 p-6 text-center">
                    <div className="max-w-md"><div className="mx-auto grid size-12 place-items-center rounded-xl bg-primary/10 text-primary"><IconMonitor className="size-6"/></div><p className="mt-3 text-sm font-semibold">Remote desktop is ready</p><p className="mt-1 text-xs text-muted-foreground">Start a secure, temporary Guacamole RDP connection. Credentials are retrieved from Credential Manager and are not exposed to the browser.</p><Button className="mt-4" size="sm" onClick={() => void connectRdp(tab)} disabled={!guacamoleSettings.configured || tab.busy || !tab.row.management_ip || !tab.row.credential_id}><IconDeviceDesktop className="size-3.5"/>{tab.busy ? 'Connecting…' : 'Connect with Guacamole'}</Button></div>
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  {tab.row.device_type === 'client' && <Button size="sm" variant="outline" onClick={() => launchTeamViewer(tab)} disabled={!settings.launcherReady || !settings.teamviewerConfigured || !tab.row.management_ip}><IconBroadcast className="size-3.5" /> TeamViewer LAN</Button>}
                  <Button size="sm" variant="ghost" onClick={() => navigate({ page: 'Credentials' })}><IconKey className="size-3.5" /> Manage credentials</Button>
                </div>
                {(!tab.row.management_ip || !tab.row.credential_id) && <p className="text-[10px] text-warning">{!tab.row.management_ip ? 'Add a management IP in Devices.' : 'Assign a credential in Credential Manager.'}</p>}
                {tab.row.device_type === 'client' && !settings.teamviewerConfigured && <p className="text-[10px] text-muted-foreground">TeamViewer is not configured on this workstation.</p>}
              </CardContent>
            </Card>
          )}
          <p className="text-[10px] text-muted-foreground">Note: devices using ActiveX, native browser plugins, WebSockets on nonstandard ports, or multi-host redirection may not be fully compatible with the embedded HTTP session.</p>
        </div>

            </div>
          ))}
        </div>
      )}
    </div>
  );
}

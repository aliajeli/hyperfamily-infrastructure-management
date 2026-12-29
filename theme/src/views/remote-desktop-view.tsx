import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconBroadcast, IconDeviceDesktop, IconKey, IconPlus, IconRefresh, IconShieldCheck, IconWifi, IconX } from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api, deviceTypeLabel, launchTeamViewerDevice, type DeviceAccessRecord, type RdpConnectionSession } from '@/lib/api';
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
  rdpSession?: RdpConnectionSession;
};
type TargetGroup = { branchName: string; rows: DeviceAccessRecord[] };

const RDP_SCANCODES: Record<string, number> = {
  Escape:0x01,Digit1:0x02,Digit2:0x03,Digit3:0x04,Digit4:0x05,Digit5:0x06,Digit6:0x07,Digit7:0x08,Digit8:0x09,Digit9:0x0a,Digit0:0x0b,Minus:0x0c,Equal:0x0d,Backspace:0x0e,Tab:0x0f,
  KeyQ:0x10,KeyW:0x11,KeyE:0x12,KeyR:0x13,KeyT:0x14,KeyY:0x15,KeyU:0x16,KeyI:0x17,KeyO:0x18,KeyP:0x19,BracketLeft:0x1a,BracketRight:0x1b,Enter:0x1c,ControlLeft:0x1d,
  KeyA:0x1e,KeyS:0x1f,KeyD:0x20,KeyF:0x21,KeyG:0x22,KeyH:0x23,KeyJ:0x24,KeyK:0x25,KeyL:0x26,Semicolon:0x27,Quote:0x28,Backquote:0x29,ShiftLeft:0x2a,Backslash:0x2b,
  KeyZ:0x2c,KeyX:0x2d,KeyC:0x2e,KeyV:0x2f,KeyB:0x30,KeyN:0x31,KeyM:0x32,Comma:0x33,Period:0x34,Slash:0x35,ShiftRight:0x36,NumpadMultiply:0x37,AltLeft:0x38,Space:0x39,CapsLock:0x3a,
  F1:0x3b,F2:0x3c,F3:0x3d,F4:0x3e,F5:0x3f,F6:0x40,F7:0x41,F8:0x42,F9:0x43,F10:0x44,NumLock:0x45,ScrollLock:0x46,
  Numpad7:0x47,Numpad8:0x48,Numpad9:0x49,NumpadSubtract:0x4a,Numpad4:0x4b,Numpad5:0x4c,Numpad6:0x4d,NumpadAdd:0x4e,Numpad1:0x4f,Numpad2:0x50,Numpad3:0x51,Numpad0:0x52,NumpadDecimal:0x53,F11:0x57,F12:0x58,
  NumpadEnter:0xe01c,ControlRight:0xe01d,NumpadDivide:0xe035,PrintScreen:0xe037,AltRight:0xe038,Home:0xe047,ArrowUp:0xe048,PageUp:0xe049,ArrowLeft:0xe04b,ArrowRight:0xe04d,End:0xe04f,ArrowDown:0xe050,PageDown:0xe051,Insert:0xe052,Delete:0xe053,MetaLeft:0xe05b,MetaRight:0xe05c,ContextMenu:0xe05d,Pause:0xe11d45,
};

let ironRdpPromise: Promise<typeof import('ironrdp-wasm')> | null = null;
function loadIronRdp(): Promise<typeof import('ironrdp-wasm')> {
  if (!ironRdpPromise) {
    ironRdpPromise = import('ironrdp-wasm').then(async runtime => {
      await runtime.default();
      runtime.setup('info');
      return runtime;
    }).catch(error => {
      ironRdpPromise = null;
      throw error;
    });
  }
  return ironRdpPromise;
}

/** Browser RDP desktop backed by the in-process HyperFamily RDCleanPath gateway. */
function IronRdpDisplay({ session, onCredentialsConsumed }: { session: RdpConnectionSession; onCredentialsConsumed: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const [connectionState, setConnectionState] = useState('Loading IronRDP WebAssembly…');
  const [failure, setFailure] = useState('');

  useEffect(() => {
    let disposed = false;
    let activeSession: import('ironrdp-wasm').Session | null = null;
    let password = '';
    let removeInputHandlers = () => {};

    const start = async () => {
      try {
        const wasm = await loadIronRdp();
        if (disposed || !canvasRef.current) return;
        const canvas = canvasRef.current;
        const config = sessionRef.current;
        setConnectionState('Preparing secure RDP session…');

        const proxyUrl = new URL(config.proxyPath, window.location.origin);
        proxyUrl.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const destination = config.host + ':' + config.port;
        const builder = new wasm.SessionBuilder();
        builder.username(config.domain ? config.domain + '\\' + config.username : config.username);
        password = config.password;
        builder.password(password);
        password = '';
        builder.destination(destination);
        builder.proxyAddress(proxyUrl.toString());
        builder.authToken(config.authToken);
        builder.desktopSize(new wasm.DesktopSize(1280, 720));
        builder.renderCanvas(canvas);
        builder.extension(new wasm.Extension('enable_credssp', true));
        builder.setCursorStyleCallbackContext(canvas);
        builder.setCursorStyleCallback((style: string) => { canvas.style.cursor = style || 'default'; });

        setConnectionState('Connecting to ' + destination + '…');
        const connectedSession = await builder.connect();
        if (disposed) {
          connectedSession.shutdown();
          return;
        }
        activeSession = connectedSession;
        const desktop = connectedSession.desktopSize();
        canvas.width = desktop.width;
        canvas.height = desktop.height;
        canvas.focus();
        setConnectionState('Connected · ' + desktop.width + ' × ' + desktop.height);
        onCredentialsConsumed();

        const sendInput = (event: import('ironrdp-wasm').DeviceEvent) => {
          if (!activeSession) return;
          const transaction = new wasm.InputTransaction();
          transaction.addEvent(event);
          activeSession.applyInputs(transaction);
        };
        const keyDown = (event: KeyboardEvent) => {
          const code = RDP_SCANCODES[event.code];
          if (code === undefined) return;
          event.preventDefault();
          event.stopPropagation();
          sendInput(wasm.DeviceEvent.keyPressed(code));
        };
        const keyUp = (event: KeyboardEvent) => {
          const code = RDP_SCANCODES[event.code];
          if (code === undefined) return;
          event.preventDefault();
          event.stopPropagation();
          sendInput(wasm.DeviceEvent.keyReleased(code));
        };
        const mouseMove = (event: MouseEvent) => {
          const rect = canvas.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const x = Math.max(0, Math.min(canvas.width - 1, Math.round((event.clientX - rect.left) * canvas.width / rect.width)));
          const y = Math.max(0, Math.min(canvas.height - 1, Math.round((event.clientY - rect.top) * canvas.height / rect.height)));
          sendInput(wasm.DeviceEvent.mouseMove(x, y));
        };
        const mouseDown = (event: MouseEvent) => {
          event.preventDefault();
          canvas.focus();
          sendInput(wasm.DeviceEvent.mouseButtonPressed(event.button));
        };
        const mouseUp = (event: MouseEvent) => {
          event.preventDefault();
          sendInput(wasm.DeviceEvent.mouseButtonReleased(event.button));
        };
        const wheel = (event: WheelEvent) => {
          event.preventDefault();
          if (event.deltaY !== 0) sendInput(wasm.DeviceEvent.wheelRotations(true, event.deltaY > 0 ? -1 : 1, 1));
          if (event.deltaX !== 0) sendInput(wasm.DeviceEvent.wheelRotations(false, event.deltaX > 0 ? -1 : 1, 1));
        };
        const contextMenu = (event: MouseEvent) => event.preventDefault();
        canvas.addEventListener('keydown', keyDown);
        canvas.addEventListener('keyup', keyUp);
        canvas.addEventListener('mousemove', mouseMove);
        canvas.addEventListener('mousedown', mouseDown);
        canvas.addEventListener('mouseup', mouseUp);
        canvas.addEventListener('wheel', wheel, { passive: false });
        canvas.addEventListener('contextmenu', contextMenu);
        removeInputHandlers = () => {
          canvas.removeEventListener('keydown', keyDown);
          canvas.removeEventListener('keyup', keyUp);
          canvas.removeEventListener('mousemove', mouseMove);
          canvas.removeEventListener('mousedown', mouseDown);
          canvas.removeEventListener('mouseup', mouseUp);
          canvas.removeEventListener('wheel', wheel);
          canvas.removeEventListener('contextmenu', contextMenu);
        };

        void connectedSession.run().then(info => {
          if (!disposed) setConnectionState('Disconnected · ' + info.reason());
        }).catch(error => {
          if (!disposed) {
            setFailure(error instanceof Error ? error.message : 'The RDP session ended unexpectedly.');
            setConnectionState('Connection error');
          }
        });
      } catch (error) {
        if (!disposed) {
          setFailure(error instanceof Error ? error.message : 'IronRDP could not establish the connection.');
          setConnectionState('Connection failed');
        }
      } finally {
        password = '';
      }
    };
    void start();

    return () => {
      disposed = true;
      password = '';
      removeInputHandlers();
      activeSession?.shutdown();
      activeSession = null;
    };
    // Password is intentionally excluded: the parent clears it after the WASM
    // session is established. Changing that value must not reconnect the tab.
  }, [session.authToken, session.host, session.port, session.proxyPath]);

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-[#111827]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary/60 px-3 py-2">
        <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
          <span className={'size-2 rounded-full ' + (connectionState.startsWith('Connected') ? 'bg-success' : failure ? 'bg-error' : 'bg-warning')} />
          <span>{connectionState}</span>
          <span>· IronRDP WebAssembly</span>
        </div>
        <span className="text-[10px] text-muted-foreground">One-time access ticket · expires {new Date(session.expiresAt).toLocaleTimeString()}</span>
      </div>
      {failure && <div role="alert" className="border-b border-error/30 bg-error/10 px-3 py-2 text-xs text-error">{failure}</div>}
      <div className="bg-[#111827] p-2">
        <canvas ref={canvasRef} tabIndex={0} aria-label="Remote Windows desktop" className="block h-auto min-h-[420px] w-full outline-none" />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-secondary/20 px-3 py-2">
        <p className="text-[10px] text-muted-foreground">Click the desktop to send keyboard and mouse input.</p>
        <Button size="sm" variant="outline" onClick={() => { const canvas = canvasRef.current; if (canvas?.requestFullscreen) void canvas.requestFullscreen(); }}>Fullscreen</Button>
      </div>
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
  const [tabs, setTabs] = useState<RemoteTab[]>([]);
  const [activeKey, setActiveKey] = useState('workspace');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const initialTargetOpened = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [deviceRows, accessSettings] = await Promise.all([api.deviceAccess.devices(), api.deviceAccess.settings()]);
      setRows(deviceRows);
      setSettings({ launcherReady: accessSettings.launcherReady, teamviewerConfigured: accessSettings.teamviewerConfigured });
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
      // Probe the upstream root before rendering the iframe. A self-signed TLS
      // failure or an unreachable IP must be visible in the HyperFamily page,
      // not hidden inside a blank cross-origin frame.
      const probe = await fetch(session.url, { credentials: 'same-origin', cache: 'no-store', redirect: 'follow' });
      if (!probe.ok) {
        const detail = (await probe.text().catch(() => '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 360);
        await probe.body?.cancel().catch(() => {});
        const certificateHint = /certificate|self.signed|unable to verify|issuer/i.test(detail)
          ? ' Enable the self-signed TLS option above and reconnect.'
          : '';
        throw new Error((detail || ('Management device returned HTTP ' + probe.status + '.')) + certificateHint);
      }
      await probe.body?.cancel().catch(() => {});
      updateTab(tab.key, {
        frameUrl: session.url,
        expiresAt: session.expiresAt,
        frameLoading: true,
        notice: 'The management device responded. Opening its interface inside HyperFamily.',
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not start the internal remote session.';
      const certificateHint = !tab.allowInvalidTls
        ? ' When the device uses HTTPS with a self-signed certificate (or redirects from HTTP to HTTPS), enable the self-signed TLS option above and reconnect.'
        : '';
      updateTab(tab.key, { error: message + certificateHint });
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
    updateTab(tab.key, { busy: true, error: '', notice: '', rdpSession: undefined });
    try {
      const session = await api.deviceAccess.startRdpSession(tab.row.id);
      updateTab(tab.key, { rdpSession: session, notice: 'Internal RDP session issued. The desktop is opening inside this tab.' });
    } catch (cause) {
      updateTab(tab.key, { error: cause instanceof Error ? cause.message : 'Could not start the internal RDP session.' });
    } finally {
      updateTab(tab.key, { busy: false });
    }
  }, [updateTab]);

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
                <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border/70 bg-secondary/20 p-2 text-[10px] leading-relaxed"><input type="checkbox" className="mt-0.5" checked={tab.allowInvalidTls} onChange={(event) => updateTab(tab.key, { allowInvalidTls: event.target.checked })} /><span><b>Allow self-signed / untrusted TLS certificate</b><br />Use only for this known management IP when it has a self-signed or expired certificate. This exception applies to this session only.</span></label>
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
              <CardHeader><div><CardTitle className="flex items-center gap-2"><IconDeviceDesktop className="size-4 text-primary" /> Windows remote endpoint</CardTitle><CardDescription>Connect through the built-in HyperFamily RDP gateway. The remote desktop is rendered inside this tab.</CardDescription></div></CardHeader>
              <CardContent className="space-y-3 pt-2">
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-secondary/10 p-3"><div className="min-w-0 flex-1"><p className="text-xs font-semibold">{tab.row.name}</p><p className="text-[10px] text-muted-foreground">{deviceTypeLabel(tab.row.device_type)} · {tab.row.branch_name} · {tab.row.management_ip || 'No IP address'}</p></div><Badge variant={tab.row.credential_id ? 'success' : 'warning'}>{tab.row.credential_name || 'No credential assigned'}</Badge></div>
                {tab.rdpSession ? (
                  <div className="space-y-2">
                    <IronRdpDisplay session={tab.rdpSession} onCredentialsConsumed={() => updateTab(tab.key, { rdpSession: tab.rdpSession ? { ...tab.rdpSession, password: '' } : undefined })} />
                    <div className="flex justify-end"><Button size="sm" variant="outline" onClick={() => updateTab(tab.key,{rdpSession:undefined,notice:'RDP session closed.'})}>Close RDP session</Button></div>
                  </div>
                ) : (
                  <div className="grid min-h-[220px] place-items-center rounded-lg border border-dashed border-border bg-secondary/10 p-6 text-center">
                    <div className="max-w-md"><div className="mx-auto grid size-12 place-items-center rounded-xl bg-primary/10 text-primary"><IconDeviceDesktop className="size-6"/></div><p className="mt-3 text-sm font-semibold">Remote desktop is ready</p><p className="mt-1 text-xs text-muted-foreground">Start an in-app RDP connection using the credential assigned in Credential Manager. The connection ticket is short-lived and restricted to this device.</p><Button className="mt-4" size="sm" onClick={() => void connectRdp(tab)} disabled={tab.busy || !tab.row.management_ip || !tab.row.credential_id}><IconDeviceDesktop className="size-3.5"/>{tab.busy ? 'Connecting…' : 'Connect with HyperFamily'}</Button></div>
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

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconBroadcast, IconDeviceDesktop, IconKey, IconPlus, IconRefresh, IconShieldCheck, IconWifi, IconX } from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api, deviceTypeLabel, launchRemoteDesktopDevice, launchTeamViewerDevice, type DeviceAccessRecord } from '@/lib/api';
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
};
type TargetGroup = { branchName: string; rows: DeviceAccessRecord[] };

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
    setTabs((current) => {
      const index = current.findIndex((tab) => tab.key === key);
      const next = current.filter((tab) => tab.key !== key);
      if (activeKey === key) setActiveKey(next[index - 1]?.key ?? next[0]?.key ?? 'workspace');
      return next;
    });
  };

  const launchRdp = (tab: RemoteTab) => {
    launchRemoteDesktopDevice(tab.row.id);
    updateTab(tab.key, { notice: 'RDP launch request sent to the HyperFamily Windows launcher.', error: '' });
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
        <Badge variant="outline">{targets.length} remote targets</Badge>
        <Badge variant="secondary">{tabs.length} open tabs</Badge>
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
                  <IconWifi className={'size-3 shrink-0 ' + (tab.frameUrl ? 'text-success' : tab.busy ? 'text-warning' : 'text-muted-foreground')} />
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
          <section className="relative overflow-hidden rounded-xl border border-border bg-card shadow-sm">
            <div aria-hidden className="pointer-events-none absolute inset-0 opacity-70" style={{ background: 'radial-gradient(1100px 280px at 8% -10%, color-mix(in srgb, var(--primary) 22%, transparent), transparent 60%), radial-gradient(800px 240px at 100% 0%, color-mix(in srgb, #22d3ee 15%, transparent), transparent 60%)' }} />
            <div className="relative flex flex-wrap items-center justify-between gap-4 p-4">
              <div className="flex min-w-0 items-center gap-3"><div className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><IconBroadcast className="size-6" /></div><div><p className="text-sm font-bold tracking-wide">HYPER<span className="text-primary">FAMILY</span></p><p className="text-[10px] tracking-[0.16em] text-muted-foreground">REMOTE DESKTOP WORKSPACE</p></div></div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-lg border border-border/70 bg-background/70 px-3 py-2"><p className="text-[10px] text-muted-foreground">Remote targets</p><p className="text-lg font-semibold tabular-nums">{targets.length}</p></div>
                <div className="rounded-lg border border-border/70 bg-background/70 px-3 py-2"><p className="text-[10px] text-muted-foreground">Browser targets</p><p className="text-lg font-semibold tabular-nums">{targets.filter(isBrowserTarget).length}</p></div>
                <div className="rounded-lg border border-border/70 bg-background/70 px-3 py-2"><p className="text-[10px] text-muted-foreground">Windows endpoints</p><p className="text-lg font-semibold tabular-nums">{targets.filter(isWindowsTarget).length}</p></div>
                <div className="rounded-lg border border-border/70 bg-background/70 px-3 py-2"><p className="text-[10px] text-muted-foreground">Ready with IP + credential</p><p className="text-lg font-semibold tabular-nums">{onlineCredentialCount}</p></div>
              </div>
              <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}><IconRefresh className={'size-3.5 ' + (loading ? 'animate-spin' : '')} /> Refresh devices</Button>
            </div>
          </section>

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
      ) : activeTab ? (
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
            <div className="min-w-0"><p className="truncate text-xs font-semibold">{activeTab.row.name}</p><p className="truncate text-[10px] text-muted-foreground">{targetLabel(activeTab.row)} · {activeTab.row.branch_name} · {activeTab.row.management_ip || 'No IP address'}</p></div>
            <div className="flex items-center gap-1.5"><Badge variant={activeTab.frameUrl ? 'success' : activeTab.busy ? 'warning' : 'secondary'}>{activeTab.frameUrl ? 'Connected' : activeTab.busy ? 'Connecting' : 'Not connected'}</Badge><Button size="sm" variant="outline" onClick={() => closeTab(activeTab.key)}>Close tab</Button></div>
          </div>

          {activeTab.error && <div role="alert" className="rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">{activeTab.error}</div>}
          {activeTab.notice && <div role="status" className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">{activeTab.notice}</div>}

          {isBrowserTarget(activeTab.row) ? (
            <Card className="min-w-0 overflow-hidden">
              <CardHeader>
                <div><CardTitle className="flex items-center gap-2"><IconShieldCheck className="size-4 text-success" /> Embedded management session</CardTitle><CardDescription>HyperFamily opens this iLO or NVR management page inside the current tab and uses the credential assigned in Credential Manager.</CardDescription></div>
                {activeTab.frameUrl && <Button size="sm" variant="outline" onClick={() => updateTab(activeTab.key, { frameUrl: '', frameLoading: false, expiresAt: '', notice: 'Remote view closed.' })}>Close session</Button>}
              </CardHeader>
              <CardContent className="space-y-2 pt-2">
                {Boolean(activeTab.row.secure) && <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border/70 bg-secondary/20 p-2 text-[10px] leading-relaxed"><input type="checkbox" className="mt-0.5" checked={activeTab.allowInvalidTls} onChange={(event) => updateTab(activeTab.key, { allowInvalidTls: event.target.checked })} /><span><b>Allow self-signed / untrusted TLS certificate</b><br />Enable only for this known LAN management device when its certificate is self-signed or expired. Reconnect after changing this option.</span></label>}
                {!activeTab.frameUrl ? (
                  <div className="grid min-h-[420px] place-items-center rounded-lg border border-dashed border-border bg-secondary/10 p-8 text-center">
                    <div className="max-w-md"><div className="mx-auto grid size-14 place-items-center rounded-2xl bg-primary/10 text-primary"><IconBroadcast className="size-7" /></div><p className="mt-3 text-sm font-semibold">{activeTab.busy ? 'Connecting to device…' : 'Management session is ready'}</p><p className="mt-1 text-xs leading-relaxed text-muted-foreground">Start or retry the embedded session. The connection is restricted to this registered device and expires after 20 minutes.</p><Button className="mt-4" size="sm" onClick={() => void connectTab(activeTab)} disabled={activeTab.busy || !activeTab.row.management_ip || !activeTab.row.credential_id}><IconWifi className="size-3.5" />{activeTab.busy ? 'Connecting…' : 'Connect inside HyperFamily'}</Button></div>
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-lg border border-border bg-background">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary/30 px-3 py-2"><div className="flex items-center gap-2 text-[10px] text-muted-foreground"><span className="size-2 rounded-full bg-success" /><span>Embedded management session</span>{activeTab.expiresAt && <span>· Expires {new Date(activeTab.expiresAt).toLocaleTimeString()}</span>}</div><Badge variant="success">Inside app</Badge></div>
                    {activeTab.frameLoading && <p className="px-3 py-1 text-[10px] text-muted-foreground">Loading device interface…</p>}
                    <iframe key={activeTab.frameUrl} title={activeTab.row.name + ' management interface'} src={activeTab.frameUrl} sandbox="allow-scripts allow-forms allow-downloads" referrerPolicy="no-referrer" onLoad={() => updateTab(activeTab.key, { frameLoading: false })} className="h-[72vh] min-h-[520px] w-full border-0 bg-white" />
                  </div>
                )}
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader><div><CardTitle className="flex items-center gap-2"><IconDeviceDesktop className="size-4 text-primary" /> Windows remote endpoint</CardTitle><CardDescription>RDP and TeamViewer use the installed HyperFamily Windows launcher; this tab keeps the device context and connection actions together.</CardDescription></div></CardHeader>
              <CardContent className="space-y-3 pt-2">
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-secondary/10 p-3"><div className="min-w-0 flex-1"><p className="text-xs font-semibold">{activeTab.row.name}</p><p className="text-[10px] text-muted-foreground">{deviceTypeLabel(activeTab.row.device_type)} · {activeTab.row.branch_name} · {activeTab.row.management_ip || 'No IP address'}</p></div><Badge variant={activeTab.row.credential_id ? 'success' : 'warning'}>{activeTab.row.credential_name || 'No credential assigned'}</Badge></div>
                {!settings.launcherReady && <p className="rounded-md border border-warning/30 bg-warning/10 p-2 text-[10px] text-warning">The HyperFamily Windows launcher is not ready on this workstation.</p>}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => launchRdp(activeTab)} disabled={!settings.launcherReady || !activeTab.row.management_ip || !activeTab.row.credential_id}><IconDeviceDesktop className="size-3.5" /> Remote Desktop (RDP)</Button>
                  {activeTab.row.device_type === 'client' && <Button size="sm" variant="outline" onClick={() => launchTeamViewer(activeTab)} disabled={!settings.launcherReady || !settings.teamviewerConfigured || !activeTab.row.management_ip}><IconBroadcast className="size-3.5" /> TeamViewer LAN</Button>}
                  <Button size="sm" variant="ghost" onClick={() => navigate({ page: 'Credentials' })}><IconKey className="size-3.5" /> Manage credentials</Button>
                </div>
                {(!activeTab.row.management_ip || !activeTab.row.credential_id) && <p className="text-[10px] text-warning">{!activeTab.row.management_ip ? 'Add a management IP in Devices.' : 'Assign a credential in Credential Manager.'}</p>}
                {activeTab.row.device_type === 'client' && !settings.teamviewerConfigured && <p className="text-[10px] text-muted-foreground">TeamViewer is not configured on this workstation.</p>}
              </CardContent>
            </Card>
          )}
          <p className="text-[10px] text-muted-foreground">Note: devices using ActiveX, native browser plugins, WebSockets on nonstandard ports, or multi-host redirection may not be fully compatible with the embedded HTTP session.</p>
        </div>
      ) : null}
    </div>
  );
}

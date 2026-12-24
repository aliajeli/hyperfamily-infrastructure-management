import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconBell, IconCloudDownload, IconDownload, IconLoader2, IconRefresh, IconSearch, IconSettings, IconShieldCheck, IconUserCircle, IconX } from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { api, type InstalledRelease, type SystemStatus, type UpdateStatus } from '@/lib/api';
import { isAttention } from '@/lib/status';
import { cn } from '@/lib/utils';
import { useConsole } from '@/state/use-console';
import type { Route } from '@/state/use-console';
import { navGroups } from './nav-config';

type SearchHit = { key: string; label: string; sub: string; route: Route };
type UpdateChannel = 'develop' | 'beta' | 'stable';

const fmtBytes = (value?: number) => value == null ? '—'
  : value >= 1_073_741_824 ? (value / 1_073_741_824).toFixed(2) + ' GB'
  : value >= 1_048_576 ? (value / 1_048_576).toFixed(1) + ' MB'
  : Math.round(value / 1024) + ' KB';

function storedUpdateChannel(): UpdateChannel {
  try {
    const value = localStorage.getItem('hf-update-channel');
    if (value === 'beta' || value === 'stable') return value;
  } catch { /* use the default channel */ }
  return 'develop';
}

function useServiceStatus() {
  const [state, setState] = useState<'checking' | 'online' | 'offline'>('checking');
  const [applicationVersion, setApplicationVersion] = useState('');
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const status: SystemStatus = await api.system.status();
        if (!alive) return;
        setApplicationVersion(status.applicationVersion);
        setState(status.database.ready ? 'online' : 'offline');
      } catch {
        if (alive) setState('offline');
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 30_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);
  return { state, applicationVersion };
}

function SidebarUpdates() {
  const [channel] = useState<UpdateChannel>(storedUpdateChannel);
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [installed, setInstalled] = useState<InstalledRelease | null>(null);
  const [busy, setBusy] = useState<'' | 'check' | 'download' | 'cancel' | 'install'>('');
  const [error, setError] = useState('');
  const reloading = useRef(false);

  const percent = status && (status.state === 'downloaded' || status.state === 'completed') ? 100
    : typeof status?.percent === 'number' ? status.percent
    : status?.transferredBytes && status.totalBytes
      ? Math.min(99, Math.floor(status.transferredBytes / status.totalBytes * 100))
      : 0;
  const currentVersion = installed?.current ?? '—';
  const updateVersion = ['available', 'downloading', 'downloaded', 'installing', 'completed'].includes(status?.state ?? '')
    ? status?.version ?? '—'
    : '—';

  const finishInstall = useCallback(async (version: string) => {
    if (reloading.current) return;
    reloading.current = true;
    try { await api.updates.acknowledge(); } catch { /* service may already have cleared the notice */ }
    let previous = '';
    try { previous = localStorage.getItem('hf-update-reloaded-version') ?? ''; } catch { /* non-fatal */ }
    if (previous === version) {
      reloading.current = false;
      setStatus((current) => current ? { ...current, state: 'idle' } : current);
      return;
    }
    try { localStorage.setItem('hf-update-reloaded-version', version); } catch { /* non-fatal */ }
    window.setTimeout(() => window.location.reload(), 900);
  }, []);

  const checkNow = useCallback(async () => {
    setError('');
    setBusy('check');
    try {
      const result = await api.updates.check(channel);
      setStatus((current) => ({
        ...(current ?? { state: result.state }),
        state: result.state,
        channel: result.channel,
        version: result.state === 'available' ? result.version : undefined,
        message: result.message,
        packageType: result.packageType ?? undefined,
        totalBytes: result.size,
        releaseUrl: result.releaseUrl,
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Update check failed.');
    } finally { setBusy(''); }
  }, [channel]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const results = await Promise.allSettled([api.updates.status(), api.updates.installed()]);
      if (!active) return;
      const snapshot = results[0];
      const local = results[1];
      if (local.status === 'fulfilled') setInstalled(local.value);
      if (snapshot.status === 'fulfilled') {
        setStatus(snapshot.value);
        if (snapshot.value.state === 'completed') {
          void finishInstall(snapshot.value.version ?? '');
          return;
        }
        const state = snapshot.value.state;
        const running = ['downloading', 'downloaded', 'installing'].includes(state);
        const fresh = ['available', 'current'].includes(state) && snapshot.value.channel === channel;
        const resumable = state === 'error' && snapshot.value.phase === 'download';
        if (!running && !fresh && !resumable) void checkNow();
      } else {
        void checkNow();
      }
    })();
    return () => { active = false; };
  }, [channel, checkNow, finishInstall]);

  useEffect(() => {
    let active = true;
    const source = new EventSource('/api/v1/updates/events');
    source.onmessage = (event) => {
      if (!active) return;
      try {
        const next = JSON.parse(event.data) as UpdateStatus;
        setStatus(next);
        if (next.state === 'completed') void finishInstall(next.version ?? '');
      } catch { /* the next valid update will recover */ }
    };
    return () => { active = false; source.close(); };
  }, [finishInstall]);

  useEffect(() => {
    if (status?.state !== 'installing') return;
    let active = true;
    const poll = async () => {
      try {
        const next = await api.updates.status();
        if (!active) return;
        setStatus((current) => {
          if (!current) return next;
          const previousAt = Date.parse(current.updatedAt ?? '');
          const nextAt = Date.parse(next.updatedAt ?? '');
          return !Number.isFinite(previousAt) || !Number.isFinite(nextAt) || nextAt >= previousAt ? next : current;
        });
        if (next.state === 'completed') void finishInstall(next.version ?? '');
      } catch { /* expected while the Windows Service restarts */ }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [status?.state, finishInstall]);

  const download = async () => {
    setError('');
    setBusy('download');
    try { setStatus(await api.updates.download(channel)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The update download could not start.'); }
    finally { setBusy(''); }
  };
  const cancel = async () => {
    setError('');
    setBusy('cancel');
    try { setStatus(await api.updates.cancel()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The download could not be cancelled.'); }
    finally { setBusy(''); }
  };
  const install = async () => {
    setError('');
    setBusy('install');
    try {
      setStatus((current) => ({ ...(current ?? { state: 'installing' }), state: 'installing', percent: 2, message: 'Starting installer…' }));
      setStatus(await api.updates.install());
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The installer could not be started.'); }
    finally { setBusy(''); }
  };

  const state = status?.state ?? 'checking';
  const busyAny = busy !== '';
  const downloading = state === 'downloading';
  const installing = state === 'installing';
  const hasUpdate = state === 'available' || (state === 'error' && status?.phase === 'download');
  const progressVisible = downloading || installing || state === 'downloaded';

  return (
    <div className="rounded-xl border border-sidebar-border/80 bg-gradient-to-br from-sidebar-accent/45 via-sidebar-accent/20 to-transparent p-2.5 shadow-inner">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="grid size-6 shrink-0 place-items-center rounded-lg border border-primary/20 bg-primary/10 text-primary"><IconCloudDownload className="size-3.5" /></span>
          <span className="text-[10px] font-bold text-foreground">Application update</span>
        </div>
        <button type="button" className="rounded-md p-1 text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground disabled:opacity-40" title="Check for updates" aria-label="Check for updates" onClick={() => void checkNow()} disabled={busyAny || downloading || installing}>
          {busy === 'check' ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconRefresh className="size-3.5" />}
        </button>
      </div>
      <div className="space-y-1 text-[9px]">
        <div className="flex items-center justify-between gap-2"><span className="text-sidebar-foreground/70">Installed</span><span className="max-w-[8rem] truncate font-semibold text-foreground" title={installed?.current}>{currentVersion}</span></div>
        <div className="flex items-center justify-between gap-2"><span className="text-sidebar-foreground/70">Update available</span><span className={cn('max-w-[8rem] truncate font-semibold', updateVersion !== '—' ? 'text-primary' : 'text-sidebar-foreground/80')} title={updateVersion}>{updateVersion}</span></div>
      </div>
      {progressVisible && (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[9px] text-sidebar-foreground/75">
            <span className="truncate">{status?.phase ?? state}</span>
            <span className="shrink-0 tabular-nums">{percent}%{downloading && status?.transferredBytes !== undefined ? ' · ' + fmtBytes(status.transferredBytes) + '/' + fmtBytes(status.totalBytes) : ''}</span>
          </div>
          <Progress value={percent} className="h-2 overflow-hidden bg-sidebar-border/70 [&>div]:bg-gradient-to-r [&>div]:from-primary [&>div]:to-cyan-300 [&>div]:shadow-[0_0_10px_color-mix(in_srgb,var(--primary)_35%,transparent)]" />
        </div>
      )}
      {status?.state === 'completed' && <p className="mt-2 text-[9px] font-semibold text-success">Update installed. Reloading…</p>}
      {state === 'current' && <p className="mt-2 text-[9px] text-success">This version is up to date.</p>}
      {state === 'error' && !error && status?.message && <p className="mt-2 line-clamp-2 text-[9px] text-warning" title={status.message}>{status.message}</p>}
      {error && <p className="mt-2 line-clamp-2 text-[9px] text-error" role="alert">{error}</p>}
      {status?.deltaFallback && <p className="mt-1 line-clamp-2 text-[8px] text-warning" title={status.deltaFallback}>{status.deltaFallback}</p>}
      <div className="mt-2 flex gap-1.5">
        {hasUpdate && <Button size="sm" className="h-7 flex-1 px-2 text-[10px]" onClick={() => void download()} disabled={busyAny}>
          {busy === 'download' ? <IconLoader2 className="size-3 animate-spin" /> : <IconDownload className="size-3" />}{state === 'error' ? 'Resume' : 'Update'}
        </Button>}
        {downloading && <Button size="sm" variant="outline" className="h-7 flex-1 px-2 text-[10px]" onClick={() => void cancel()} disabled={busyAny}>
          {busy === 'cancel' ? <IconLoader2 className="size-3 animate-spin" /> : <IconX className="size-3" />}Cancel
        </Button>}
        {state === 'downloaded' && <Button size="sm" className="h-7 flex-1 px-2 text-[10px]" onClick={() => void install()} disabled={busyAny}>
          {busy === 'install' ? <IconLoader2 className="size-3 animate-spin" /> : <IconDownload className="size-3" />}Install
        </Button>}
        {installing && <Button size="sm" variant="outline" className="h-7 flex-1 px-2 text-[10px]" disabled><IconLoader2 className="size-3 animate-spin" />Installing…</Button>}
        {!hasUpdate && !downloading && state !== 'downloaded' && !installing && <Button size="sm" variant="outline" className="h-7 flex-1 px-2 text-[10px]" onClick={() => void checkNow()} disabled={busyAny}>
          {busy === 'check' ? <IconLoader2 className="size-3 animate-spin" /> : <IconRefresh className="size-3" />}{state === 'current' ? 'Check again' : 'Check updates'}
        </Button>}
      </div>
    </div>
  );
}

export function Sidebar({
  current,
  onNavigate,
  showLabels,
  mobileOpen,
  onCloseMobile,
  user,
  onSignOut,
}: {
  current: string;
  onNavigate: (page: string) => void;
  showLabels: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  user: string;
  onSignOut: () => void;
}) {
  const { branches, devices, navigate } = useConsole();
  const service = useServiceStatus();
  const attention = devices.filter((device) => isAttention(device.status)).length;
  const [query, setQuery] = useState('');
  const [resultsOpen, setResultsOpen] = useState(false);
  const [activeResult, setActiveResult] = useState(0);
  const searchRef = useRef<HTMLDivElement>(null);

  const hits = useMemo<SearchHit[]>(() => {
    const value = query.trim().toLowerCase();
    if (!value) return [];
    const branchHits: SearchHit[] = branches
      .filter((branch) => branch.name.toLowerCase().includes(value) || branch.warehouseId.toLowerCase().includes(value))
      .slice(0, 4)
      .map((branch) => ({
        key: 'b:' + branch.id, label: branch.name,
        sub: branch.warehouseId ? 'Branch · warehouse ' + branch.warehouseId : 'Branch',
        route: { page: 'Branch', branchId: branch.id } as Route,
      }));
    const deviceHits: SearchHit[] = devices
      .filter((device) => device.name.toLowerCase().includes(value) || device.ip.toLowerCase().includes(value) ||
        device.type.toLowerCase().includes(value) || device.branch.toLowerCase().includes(value))
      .slice(0, 5)
      .map((device) => ({
        key: 'd:' + device.id, label: device.name,
        sub: device.type + ' · ' + device.branch + (device.ip ? ' · ' + device.ip : ''),
        route: device.type.toLowerCase() === 'switch'
          ? { page: 'SwitchDetails', deviceId: device.id } as Route
          : { page: 'Devices' } as Route,
      }));
    return [...branchHits, ...deviceHits].slice(0, 8);
  }, [query, branches, devices]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onCloseMobile(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen, onCloseMobile]);

  useEffect(() => {
    if (!resultsOpen) return;
    const closeOutside = (event: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(event.target as Node)) setResultsOpen(false);
    };
    document.addEventListener('mousedown', closeOutside);
    return () => document.removeEventListener('mousedown', closeOutside);
  }, [resultsOpen]);

  useEffect(() => setActiveResult(0), [query]);

  const pick = (hit: SearchHit) => {
    navigate(hit.route);
    setQuery('');
    setResultsOpen(false);
    onCloseMobile();
  };

  return (
    <>
      {mobileOpen && <button type="button" className="fixed inset-0 z-30 cursor-default bg-black/60 backdrop-blur-[2px] lg:hidden" onClick={onCloseMobile} aria-label="Close navigation" tabIndex={-1} />}
      <aside
        aria-label="Main navigation"
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-[15.5rem] flex-col overflow-hidden border-r border-sidebar-border bg-gradient-to-b from-sidebar via-sidebar to-sidebar-accent/20 shadow-[8px_0_30px_rgba(0,0,0,0.10)] transition-transform duration-200',
          mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0',
        )}
      >
        <div className="flex h-16 shrink-0 items-center gap-2 border-b border-sidebar-border/80 bg-gradient-to-r from-sidebar-accent/30 via-transparent to-primary/5 px-3">
          <div className="grid size-8 shrink-0 place-items-center rounded-xl border border-primary/20 bg-gradient-to-br from-cyan-400 via-teal-500 to-teal-700 text-sm font-extrabold text-slate-950 shadow-[0_4px_14px_rgba(0,165,181,0.25)]">H</div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[11px] font-extrabold tracking-[0.06em] text-foreground">HYPER<span className="text-primary">FAMILY</span></p>
            <p className="mt-0.5 truncate text-[8px] font-medium tracking-[0.16em] text-sidebar-foreground/65">INFRASTRUCTURE</p>
          </div>
          <Button variant="ghost" size="iconSm" className="relative size-8 shrink-0 p-0 hover:bg-sidebar-accent" aria-label="Notifications" title={attention ? attention + ' device(s) need attention' : 'No devices need attention'} onClick={() => { onNavigate('Notifications'); onCloseMobile(); }}>
            <IconBell className="size-4" />
            {attention > 0 && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-error ring-2 ring-sidebar" />}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="grid size-8 shrink-0 place-items-center rounded-lg text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground" aria-label="Account" title={user}>
                <span className="grid size-6 place-items-center rounded-full border border-primary/30 bg-primary/10 text-[9px] font-bold text-primary">{(user.slice(0, 2) || 'HF').toUpperCase()}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuLabel className="truncate">{user}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled><IconUserCircle /> Profile</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => { onNavigate('Settings'); onCloseMobile(); }}><IconSettings /> Settings</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-error focus:text-error" onSelect={onSignOut}>Sign out</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="ghost" size="iconSm" className="size-7 shrink-0 p-0 text-sidebar-foreground lg:hidden" onClick={onCloseMobile} aria-label="Close menu"><IconX className="size-4" /></Button>
        </div>
        <div ref={searchRef} className="relative z-20 shrink-0 px-3 pb-2.5 pt-2.5">
          <div className="relative">
            <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-sidebar-foreground/65" />
            <Input
              value={query}
              onChange={(event) => { setQuery(event.target.value); setResultsOpen(true); }}
              onFocus={() => setResultsOpen(true)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') { setResultsOpen(false); event.currentTarget.blur(); }
                else if (event.key === 'ArrowDown' && hits.length) { event.preventDefault(); setActiveResult((value) => Math.min(value + 1, hits.length - 1)); setResultsOpen(true); }
                else if (event.key === 'ArrowUp' && hits.length) { event.preventDefault(); setActiveResult((value) => Math.max(value - 1, 0)); }
                else if (event.key === 'Enter' && resultsOpen && hits[activeResult]) { event.preventDefault(); pick(hits[activeResult]); }
              }}
              placeholder="Search inventory…"
              role="combobox"
              aria-expanded={resultsOpen && query.trim().length > 0}
              aria-controls="sidebar-search-results"
              aria-autocomplete="list"
              aria-label="Search branches and devices"
              className="h-9 rounded-lg border-sidebar-border bg-sidebar-accent/35 pl-8 pr-8 text-[10px] placeholder:text-sidebar-foreground/55 focus-visible:border-primary/50"
            />
            {query && <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-sidebar-foreground/60 hover:text-foreground" aria-label="Clear search" onMouseDown={(event) => event.preventDefault()} onClick={() => { setQuery(''); setResultsOpen(false); }}><IconX className="size-3" /></button>}
          </div>
          {resultsOpen && query.trim().length > 0 && (
            <div id="sidebar-search-results" role="listbox" aria-label="Search results" className="absolute left-3 right-3 top-[calc(100%-2px)] z-50 max-h-64 overflow-y-auto rounded-lg border border-sidebar-border bg-popover shadow-2xl">
              {hits.length === 0 ? <p className="px-3 py-3 text-[10px] text-muted-foreground">No matching branches or devices.</p> : hits.map((hit, index) => (
                <button key={hit.key} type="button" role="option" aria-selected={index === activeResult} onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setActiveResult(index)} onClick={() => pick(hit)} className={cn('flex w-full flex-col items-start gap-0.5 border-b border-border/60 px-3 py-2 text-left last:border-0', index === activeResult ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60')}>
                  <span className="w-full truncate text-[10px] font-semibold">{hit.label}</span>
                  <span className="w-full truncate text-[9px] text-muted-foreground">{hit.sub}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <nav aria-label="Workspace navigation" className="min-h-0 flex-1 overflow-hidden px-3 py-3">
          {navGroups.map((group, groupIndex) => {
            const workspace = group.title === 'Workspace';
            return (
              <section key={group.title} className={cn('min-w-0', groupIndex > 0 && 'mt-3 border-t border-sidebar-border/70 pt-3')}>
                {workspace ? (
                  <>
                    <div className="mb-2 flex items-center gap-2 px-1.5">
                      <span className="h-4 w-[3px] rounded-full bg-primary shadow-[0_0_8px_color-mix(in_srgb,var(--primary)_45%,transparent)]" />
                      <span className="text-[9px] font-extrabold uppercase tracking-[0.18em] text-sidebar-foreground/75">Workspace</span>
                      <span className="h-px flex-1 bg-gradient-to-r from-sidebar-border/80 to-transparent" />
                    </div>
                    <ul className="space-y-1.5">
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        const active = current === item.id;
                        return (
                          <li key={item.id} className="min-w-0">
                            <button
                              type="button"
                              onClick={() => { onNavigate(item.id); onCloseMobile(); }}
                              title={item.label}
                              aria-label={item.label}
                              aria-current={active ? 'page' : undefined}
                              className={cn(
                                'group relative flex h-[clamp(2.35rem,4.7vh,2.85rem)] w-full items-center gap-2.5 overflow-hidden rounded-xl border px-2.5 text-left transition-[background,border-color,box-shadow,transform] duration-200 ease-out focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:scale-[0.985]',
                                active
                                  ? 'border-primary/35 bg-gradient-to-r from-primary/15 via-primary/8 to-sidebar-accent/70 text-sidebar-accent-foreground shadow-[0_3px_14px_color-mix(in_srgb,var(--primary)_12%,transparent)]'
                                  : 'border-transparent bg-sidebar-accent/20 text-sidebar-foreground hover:translate-x-0.5 hover:border-sidebar-border/80 hover:bg-sidebar-accent/55 hover:text-foreground',
                              )}
                            >
                              {active && <span aria-hidden="true" className="absolute inset-y-1.5 left-0 w-[3px] rounded-r-full bg-primary shadow-[0_0_10px_var(--primary)]" />}
                              <span className={cn(
                                'grid size-7 shrink-0 place-items-center rounded-lg border transition-all duration-200',
                                active
                                  ? 'border-primary/30 bg-primary/15 text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                                  : 'border-sidebar-border/60 bg-sidebar-accent/55 text-sidebar-foreground group-hover:border-primary/25 group-hover:bg-primary/10 group-hover:text-primary',
                              )}>
                                <Icon className="size-[17px]" stroke={1.9} />
                              </span>
                              {showLabels && <span className="min-w-0 flex-1 truncate text-[10px] font-semibold tracking-[0.01em]">{item.label}</span>}
                              {showLabels && item.badge && <Badge variant="outline" className="min-h-0 border-warning/40 bg-sidebar px-1 py-0 text-[7px] font-bold uppercase leading-3 text-warning">{item.badge}</Badge>}
                              {active && <span aria-hidden="true" className="mr-1 size-1.5 shrink-0 rounded-full bg-primary shadow-[0_0_8px_var(--primary)]" />}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                ) : (
                  <ul className="grid grid-cols-2 gap-2">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const active = current === item.id;
                      return (
                        <li key={item.id} className="min-w-0">
                          <button
                            type="button"
                            onClick={() => { onNavigate(item.id); onCloseMobile(); }}
                            title={item.label}
                            aria-label={item.label}
                            aria-current={active ? 'page' : undefined}
                            className={cn(
                              'group relative grid h-[clamp(2.65rem,5.5vh,3.2rem)] w-full place-items-center overflow-hidden rounded-xl border transition-[background,border-color,box-shadow,transform] duration-200 ease-out focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:scale-[0.96]',
                              active
                                ? 'border-primary/45 bg-gradient-to-br from-primary/20 via-primary/10 to-sidebar-accent/80 text-primary shadow-[0_4px_16px_color-mix(in_srgb,var(--primary)_18%,transparent)] ring-1 ring-primary/15'
                                : 'border-sidebar-border/55 bg-sidebar-accent/25 text-sidebar-foreground hover:-translate-y-0.5 hover:border-primary/35 hover:bg-sidebar-accent/75 hover:text-primary hover:shadow-[0_5px_14px_rgba(0,0,0,0.12)]',
                            )}
                          >
                            {active && <span aria-hidden="true" className="absolute inset-x-3 bottom-0 h-[2px] rounded-full bg-primary shadow-[0_0_9px_var(--primary)]" />}
                            {item.badge && <span aria-hidden="true" className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-warning shadow-[0_0_6px_var(--warning)]" />}
                            <span className={cn(
                              'grid size-8 place-items-center rounded-xl transition-all duration-200',
                              active
                                ? 'scale-105 bg-primary/15 text-primary'
                                : 'bg-sidebar-accent/55 text-sidebar-foreground group-hover:scale-110 group-hover:bg-primary/10 group-hover:text-primary',
                            )}>
                              <Icon className="size-[19px]" stroke={1.85} />
                            </span>
                            <span className="sr-only">{item.label}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </nav>
        <div className="shrink-0 space-y-2 border-t border-sidebar-border/80 bg-gradient-to-t from-sidebar-accent/20 to-transparent p-2.5">
          <div className="flex min-w-0 items-center gap-1.5 rounded-lg border border-sidebar-border/70 bg-sidebar-accent/25 px-2 py-1.5" title="The application API responded and the SQLite database reports ready.">
            <span className={cn('size-1.5 shrink-0 rounded-full', service.state === 'online' ? 'bg-success shadow-[0_0_7px_var(--success)]' : service.state === 'offline' ? 'bg-error' : 'animate-pulse bg-muted-foreground')} />
            <span className="min-w-0 flex-1 truncate text-[9px] font-semibold text-sidebar-foreground">{service.state === 'online' ? 'Service online' : service.state === 'offline' ? 'Service unavailable' : 'Checking service…'}</span>
            <div className="ml-auto flex shrink-0 items-center gap-0.5 border-l border-sidebar-border/70 pl-1">
              <button type="button" className={cn('grid size-7 shrink-0 place-items-center rounded-lg transition-all duration-200 hover:-translate-y-0.5 hover:bg-primary/10 hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary active:scale-95', current === 'Settings' ? 'bg-primary/15 text-primary ring-1 ring-primary/25 shadow-[0_0_12px_color-mix(in_srgb,var(--primary)_12%,transparent)]' : 'text-sidebar-foreground') } aria-label="Settings" title="Settings" aria-current={current === 'Settings' ? 'page' : undefined} onClick={() => { onNavigate('Settings'); onCloseMobile(); }}>
                <IconSettings className="size-4" />
              </button>
              <button type="button" className={cn('grid size-7 shrink-0 place-items-center rounded-lg transition-all duration-200 hover:-translate-y-0.5 hover:bg-primary/10 hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary active:scale-95', current === 'Diagnostics' ? 'bg-primary/15 text-primary ring-1 ring-primary/25 shadow-[0_0_12px_color-mix(in_srgb,var(--primary)_12%,transparent)]' : 'text-sidebar-foreground') } aria-label="Diagnostics" title="Diagnostics" aria-current={current === 'Diagnostics' ? 'page' : undefined} onClick={() => { onNavigate('Diagnostics'); onCloseMobile(); }}>
                <IconShieldCheck className="size-4" />
              </button>
            </div>
          </div>
          <SidebarUpdates />
        </div>
      </aside>
    </>
  );
}

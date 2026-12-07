import { useCallback, useEffect, useRef, useState } from 'react';
import {
  IconAlertTriangle,
  IconCheck,
  IconCloudDownload,
  IconDownload,
  IconLoader2,
  IconPlayerPlay,
  IconRefresh,
  IconReload,
  IconRocket,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, isUnauthorized, type UpdateCheck, type UpdateStatus } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useConsole } from '@/state/use-console';

const CHANNELS = [
  { value: 'develop', label: 'develop — prerelease builds', hint: 'Newest development prerelease. Rollback data is retained.' },
  { value: 'beta', label: 'beta — prerelease builds', hint: 'Beta prerelease, released after develop validation.' },
  { value: 'stable', label: 'stable — production', hint: 'Only full releases published on main.' },
] as const;

const ACTIVE = ['downloading', 'installing', 'completed'];

const fmtBytes = (value?: number) =>
  value === undefined || value === null
    ? '—'
    : value >= 1073741824
      ? `${(value / 1073741824).toFixed(2)} GB`
      : value >= 1048576
        ? `${(value / 1048576).toFixed(1)} MB`
        : `${Math.round(value / 1024)} KB`;

const percentOf = (update: UpdateStatus | null) => {
  if (!update) return 0;
  if (update.state === 'downloaded' || update.state === 'completed') return 100;
  if (typeof update.percent === 'number') return update.percent;
  if (update.transferredBytes && update.totalBytes) {
    return Math.min(99, Math.floor((update.transferredBytes / update.totalBytes) * 100));
  }
  return 0;
};

/**
 * Software updates: check, download, verify and install.
 *
 * The page polls the service while an operation runs, because installation is
 * performed by a detached Windows task that survives the service restart. When
 * the service comes back with a newer build the page reloads itself once, so the
 * operator never has to guess whether the install worked.
 */
export function UpdatesSettings() {
  const { notify } = useConsole();
  const [channel, setChannel] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('hf-update-channel');
      if (saved === 'develop' || saved === 'beta' || saved === 'stable' || saved === 'main') {
        return saved === 'main' ? 'stable' : saved;
      }
    } catch {
      /* storage can be blocked; the default below is safe */
    }
    return 'develop';
  });
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [installed, setInstalled] = useState<{ current: string; active: { version: string; path: string; activatedAtUtc: string } | null } | null>(null);
  const [busy, setBusy] = useState<'' | 'check' | 'download' | 'install'>('');
  const [error, setError] = useState('');
  const installStartedAt = useRef(0);
  /**
   * The percentage the bar is allowed to show.
   *
   * Reported progress arrives in steps (a copy of the status file, or a poll), so the
   * bar used to sit at 0 and then leap to 100. Two rules fix that: the shown value
   * only ever increases during one operation, and it eases towards the reported value
   * a few points per tick, so the bar moves on every tick even when the transfer is
   * momentarily quiet. `shownPercent` is never allowed to overtake reality.
   */
  const [progress, setProgress] = useState(0);
  const reloading = useRef(false);

  const loadInstalled = useCallback(async () => {
    try {
      setInstalled(await api.updates.installed());
    } catch {
      /* the version panel is informative only */
    }
  }, []);

  /**
   * A finished installation is acknowledged *before* the service is asked to
   * clear it, and the reload marker is written to localStorage first.
   *
   * The service used to keep `completed` in its status file for ever. Every visit
   * to this page therefore read a finished installation, said "Installed —
   * reloading" and reloaded, and the marker lived in a ref that the reload threw
   * away, so the loop repeated indefinitely and the operator could never reach
   * Check or Download. Three things now stop that: the service clears the notice
   * when acknowledged, the marker survives the reload, and a reload is performed
   * at most once per installed version.
   */
  const finishInstall = useCallback(async (version: string) => {
    if (reloading.current) return;
    reloading.current = true;
    let alreadyReloaded = '';
    try {
      alreadyReloaded = localStorage.getItem('hf-update-reloaded-version') ?? '';
    } catch {
      /* storage can be blocked; the worst case is one extra reload */
    }
    try {
      // Clearing first means that even if the page is closed now, the loop is
      // already broken for the next visit.
      await api.updates.acknowledge();
    } catch {
      /* the reload below is still worth attempting */
    }
    if (alreadyReloaded === version) {
      // This version already triggered its one reload; stay on the page so the
      // operator can actually check for the next update.
      setStatus((current) => (current ? { ...current, state: 'idle' } : current));
      return;
    }
    try {
      localStorage.setItem('hf-update-reloaded-version', version);
    } catch {
      /* non-fatal */
    }
    window.setTimeout(() => window.location.reload(), 800);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const current = await api.updates.status();
        setStatus(current);
        // A stale "installed - reloading" from an earlier visit must not trap the
        // page: acknowledge it and show the update controls instead.
        if (current.state === 'completed') await finishInstall(current.version ?? '');
      } catch (cause) {
        if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'The update service did not answer.');
      }
      await loadInstalled();
    })();
  }, [loadInstalled, finishInstall]);

  useEffect(() => {
    try {
      localStorage.setItem('hf-update-channel', channel);
    } catch {
      /* non-fatal */
    }
  }, [channel]);

  /* Poll while downloading or installing; installation restarts the service. */
  useEffect(() => {
    if (!status || !ACTIVE.includes(status.state)) return;
    let active = true;
    const tick = async () => {
      try {
        const next = await api.updates.status();
        if (!active) return;
        setStatus(next);
        if (next.state === 'completed') {
          await finishInstall(next.version ?? '');
        } else if (next.state === 'idle' || next.state === 'error') {
          installStartedAt.current = 0;
        }
      } catch {
        if (!active) return;
        // During a restart the API is legitimately unreachable for a while.
        if (status.state === 'installing' && installStartedAt.current > 0 &&
            Date.now() - installStartedAt.current > 8 * 60_000) {
          setError('The service did not come back within 8 minutes. Check the Windows Service and the updater helper log; the previous release is still installed for rollback.');
        }
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [status, finishInstall]);

  /**
   * The bar eases towards the reported percentage instead of jumping to it.
   *
   * Samples arrive in steps (a poll every two seconds, and a status write only when a
   * point changes), so a bar bound directly to them sat still and then leapt. The
   * shown value therefore only ever moves forward, at most a few points per tick, and
   * is pinned to 100 only once the service says the package is verified.
   */
  useEffect(() => {
    if (!status) {
      setProgress(0);
      return;
    }
    if (status.state === 'downloaded' || status.state === 'completed') {
      setProgress(100);
      return;
    }
    if (status.state === 'available' || status.state === 'idle') {
      setProgress(0);
      return;
    }
    const reported = percentOf(status);
    setProgress((current) => {
      if (reported <= current) return current;
      return Math.min(reported, current + (status.state === 'downloading' ? 3 : 10));
    });
  }, [status]);

  const guard = async (action: () => Promise<void>) => {
    setError('');
    try {
      await action();
    } catch (cause) {
      if (isUnauthorized(cause)) return;
      setError(cause instanceof Error ? cause.message : 'The update operation failed.');
    }
  };

  const checkNow = () => guard(async () => {
    setBusy('check');
    try {
      const result = await api.updates.check(channel);
      setCheck(result);
      setStatus((current) => ({
        ...current,
        state: result.state,
        channel,
        version: result.version,
        message: result.message,
        packageType: result.packageType ?? undefined,
        releaseUrl: result.releaseUrl,
      }));
      notify(result.message || 'Update check completed.');
    } finally {
      setBusy('');
    }
  });

  const download = (forceFull = false) => guard(async () => {
    setBusy('download');
    try {
      setStatus(await api.updates.download(channel, forceFull));
      notify(forceFull
        ? 'Downloading the full package. The page follows its progress.'
        : 'Update download started. The page follows its progress.');
    } finally {
      setBusy('');
    }
  });

  /**
   * Stop a download. The service keeps the partial transfer, so starting again
   * resumes from the byte it reached instead of re-downloading everything.
   */
  const cancel = () => guard(async () => {
    setBusy('download');
    try {
      setStatus(await api.updates.cancel());
      notify('Download cancelled. The partial transfer is kept and will resume.');
    } finally {
      setBusy('');
    }
  });

  const install = () => guard(async () => {
    setBusy('install');
    installStartedAt.current = Date.now();
    setStatus((current) => ({ ...(current ?? { state: 'installing' }), state: 'installing', percent: 2, message: 'Starting the update helper…' }));
    try {
      setStatus(await api.updates.install());
      notify('Installer started. The service restarts and this page reconnects by itself.');
    } finally {
      setBusy('');
    }
  });

  const state = status?.state ?? 'unknown';
  const canCheck = busy === '' && !['downloading', 'installing'].includes(state);
  const canDownload = busy === '' && state === 'available';
  const canInstall = busy === '' && state === 'downloaded';
  // While a download is in flight the bar is animated on every frame, so a slow
  // sample still looks like progress instead of a frozen bar.
  const animate = state === 'downloading' || state === 'installing';
  const channelHint = CHANNELS.find((item) => item.value === channel)?.hint ?? '';

  return (
    <div className="flex flex-col gap-3">
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5">
              <IconCloudDownload className="size-4 text-cyan-300" /> Software updates
            </CardTitle>
            <CardDescription>
              Updates are downloaded from GitHub Releases, verified with SHA-256 and applied by a detached Windows task.
            </CardDescription>
          </div>
          <Badge
            variant={
              state === 'error'
                ? 'error'
                : state === 'current' || state === 'completed'
                  ? 'success'
                  : state === 'available' || state === 'downloaded'
                    ? 'warning'
                    : 'secondary'
            }
          >
            {state === 'current' ? 'up to date' : state}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-3 pt-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="update-channel">Release channel</Label>
              <Select value={channel} onValueChange={setChannel} disabled={['downloading', 'installing'].includes(state)}>
                <SelectTrigger id="update-channel" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CHANNELS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">{channelHint}</p>
            </div>
            <div className="space-y-1">
              <Label>Installed</Label>
              <div className="rounded-md border border-border/70 bg-secondary/40 px-2 py-1.5 text-[11px]">
                <p>Build: <span className="font-semibold text-foreground">{installed?.current ?? 'unknown'}</span></p>
                <p className="text-muted-foreground">Active release: {installed?.active?.version ?? '—'}</p>
                {installed?.active?.activatedAtUtc && (
                  <p className="text-muted-foreground">Activated {new Date(installed.active.activatedAtUtc).toLocaleString()}</p>
                )}
              </div>
            </div>
          </div>

          {(status?.message || check?.version) && (
            <div className="space-y-1 rounded-md border border-border/70 bg-secondary/40 p-2 text-[11px]">
              {check?.version && (
                <p className="text-muted-foreground">
                  Available: <span className="font-semibold text-foreground">{check.version}</span>
                  {' · '}
                  {check.packageType === 'delta' ? 'incremental package' : 'full package'}
                  {' · '}
                  {fmtBytes(check.size)}
                </p>
              )}
              {status?.version && <p className="text-muted-foreground">Target: <span className="font-semibold text-foreground">{status.version}</span></p>}
              {(status?.deltaFallback || check?.deltaFallback) && (
                <p className="text-warning">
                  {status?.deltaFallback ?? check?.deltaFallback}
                </p>
              )}
              {status?.message && <p>{status.message}</p>}
              {status?.releaseUrl && (
                <a className="block truncate text-primary underline" href={status.releaseUrl} target="_blank" rel="noreferrer">
                  {status.releaseUrl}
                </a>
              )}
            </div>
          )}

          {(state === 'downloading' || state === 'installing' || state === 'downloaded') && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  {['downloading', 'installing'].includes(state) && <IconLoader2 className="size-3.5 animate-spin" />}
                  {status?.phase ?? state}
                </span>
                <span>
                  {progress}%
                  {status?.transferredBytes !== undefined && state === 'downloading'
                    ? ` · ${fmtBytes(status.transferredBytes)} / ${fmtBytes(status.totalBytes)}`
                    : ''}
                  {status?.bytesPerSecond ? ` · ${fmtBytes(status.bytesPerSecond)}/s` : ''}
                  {state === 'downloading' && status?.downloadAttempt && (status.downloadMaxAttempts ?? 1) > 1
                    ? ` · attempt ${status.downloadAttempt}/${status.downloadMaxAttempts}`
                    : ''}
                  {state === 'downloading' && status?.downloadResumed ? ' · resumed' : ''}
                </span>
              </div>
              <Progress value={progress} className={animate ? 'transition-[transform] duration-700 ease-out' : undefined} />
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-md border border-error/30 bg-error/10 px-2 py-1.5 text-[11px] text-error" role="alert">
              <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void checkNow()} disabled={!canCheck}>
              <IconRefresh className={cn('size-4', busy === 'check' && 'animate-spin')} />
              {busy === 'check' ? 'Checking…' : 'Check for updates'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => void download()} disabled={!canDownload}>
              {busy === 'download' ? <IconLoader2 className="size-4 animate-spin" /> : <IconDownload className="size-4" />} Download
            </Button>
            {state === 'downloading' && (
              <Button size="sm" variant="ghost" onClick={() => void cancel()} disabled={busy !== ''}>
                Cancel download
              </Button>
            )}
            {canDownload && check?.packageType === 'delta' && (
              <Button size="sm" variant="ghost" onClick={() => void download(true)} disabled={busy !== ''}>
                Download the full package instead
              </Button>
            )}
            <Button size="sm" onClick={() => void install()} disabled={!canInstall}>
              {busy === 'install' ? <IconLoader2 className="size-4 animate-spin" /> : state === 'installing' ? <IconReload className="size-4" /> : <IconPlayerPlay className="size-4" />}
              {state === 'installing' ? 'Installing…' : 'Install and restart'}
            </Button>
            {state === 'completed' && (
              <span className="flex items-center gap-1 text-[11px] font-semibold text-success">
                <IconCheck className="size-3.5" /> Installed — reloading
              </span>
            )}
          </div>

          {state === 'downloaded' && (
            <p className="text-[11px] text-muted-foreground">
              The package is verified. Installation restarts the Windows Service, so this page will drop offline for a
              few seconds and reload on its own.
            </p>
          )}

          {state === 'error' && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-error/30 bg-error/10 px-2 py-1.5 text-[11px] text-error">
              <span className="min-w-0 flex-1">
                {status?.phase === 'download'
                  ? 'The transfer stopped. The bytes already received were kept, so starting again resumes from there.'
                  : 'The last operation failed. The previous release is still installed.'}
              </span>
              {status?.phase === 'download' && (
                <Button size="xs" variant="outline" onClick={() => void download()} disabled={busy !== ''}>
                  <IconRefresh className="size-3.5" /> Resume download
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-200">
        <p className="flex items-center gap-1.5 font-semibold"><IconRocket className="size-3.5" /> How an install proceeds</p>
        <p className="mt-1">
          The running service cannot replace its own files. It registers a one-shot Windows task that runs as SYSTEM,
          stops the service, installs the new immutable release, restarts it and checks <code>/health</code>. If that
          check fails the previous release is restored automatically.
        </p>
      </div>
    </div>
  );
}

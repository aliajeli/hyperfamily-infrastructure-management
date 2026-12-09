import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconAlertTriangle,
  IconCheck,
  IconDeviceCctv,
  IconKey,
  IconLoader2,
  IconRefresh,
  IconServer,
  IconVideo,
  IconWifiOff,
  IconX,
  IconStethoscope,
  IconInfoCircle,
  IconBuildingWarehouse,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { api, isUnauthorized, type CameraDiagnosis, type CameraProbe, type CameraSource, type StoredCamera } from '@/lib/api';
import { cn } from '@/lib/utils';

/** One camera as the page renders it, from a live probe or from memory. */
type DisplayChannel = {
  id: string;
  name: string;
  ip: string;
  port: string;
  state: 'online' | 'offline' | 'unknown';
  detectResult: string;
  streaming: boolean;
  /** The camera's own hardware address, when the device published one. */
  mac?: string;
};

type Counts = { total: number; online: number; offline: number; unknown: number };

const countOf = (channels: DisplayChannel[]): Counts => ({
  total: channels.length,
  online: channels.filter((channel) => channel.state === 'online').length,
  offline: channels.filter((channel) => channel.state === 'offline').length,
  unknown: channels.filter((channel) => channel.state === 'unknown').length,
});

/**
 * Cameras attached to each NVR, read from the device with Hikvision ISAPI.
 *
 * The page is grouped by branch so an operator sees one site at a time. Each
 * recorder shows its camera counts large and its model/serial/firmware small:
 * the counts are what you look for, the hardware strings are what you quote when
 * something breaks. Every visit re-checks all recorders (a manual re-check is
 * always available), and a recorder that cannot be reached keeps showing the
 * cameras it reported last time instead of blanking out.
 */
export function CamerasView() {
  const [sources, setSources] = useState<CameraSource[]>([]);
  const [probes, setProbes] = useState<Record<string, CameraProbe>>({});
  const [stored, setStored] = useState<StoredCamera[]>([]);
  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<CameraSource | null>(null);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [diagnosis, setDiagnosis] = useState<Record<string, CameraDiagnosis>>({});
  const [diagnosing, setDiagnosing] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<string>('');
  /** Guards the automatic first check against React's double effect run. */
  const autoChecked = useRef(false);

  const loadSources = useCallback(async () => {
    setLoading(true);
    try {
      const [sourceList, remembered] = await Promise.all([api.cameras.sources(), api.cameras.stored()]);
      setSources(sourceList);
      setStored(remembered);
      setError('');
    } catch (cause) {
      if (!isUnauthorized(cause)) {
        setError(cause instanceof Error ? cause.message : 'Camera devices could not be loaded.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const probe = async (deviceId: string) => {
    setProbing(deviceId);
    try {
      const result = await api.cameras.probe(deviceId);
      setProbes((current) => ({ ...current, [deviceId]: result }));
      if (result.reachable) {
        setStored(await api.cameras.stored());
        setCheckedAt(new Date().toISOString());
      }
    } catch (cause) {
      if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'The camera request failed.');
    } finally {
      setProbing(null);
    }
  };

  const probeAll = useCallback(async () => {
    setProbing('all');
    try {
      const results = await api.cameras.probeAll();
      setProbes(Object.fromEntries(results.map((result) => [result.source.deviceId, result])));
      setStored(await api.cameras.stored());
      setCheckedAt(new Date().toISOString());
    } catch (cause) {
      if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'The camera request failed.');
    } finally {
      setProbing(null);
    }
  }, []);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  /* Every visit re-checks the recorders once the device list is known. */
  useEffect(() => {
    if (autoChecked.current || loading || sources.length === 0) return;
    if (!sources.some((source) => source.hasCredentials)) return;
    autoChecked.current = true;
    void probeAll();
  }, [loading, sources, probeAll]);

  /**
   * Ask the device what it actually offers. This is the answer to "the model is
   * detected but no cameras are listed": one row per ISAPI document with the
   * device's own reply.
   */
  const runDiagnosis = async (deviceId: string) => {
    setDiagnosing(deviceId);
    try {
      const result = await api.cameras.diagnose(deviceId);
      setDiagnosis((current) => ({ ...current, [deviceId]: result }));
    } catch (cause) {
      if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'The device could not be queried.');
    } finally {
      setDiagnosing(null);
    }
  };

  const saveCredentials = async () => {
    if (!editing) return;
    setSaving(true);
    setFormError('');
    try {
      await api.cameras.saveCredentials(editing.deviceId, username.trim(), password);
      setEditing(null);
      setPassword('');
      await loadSources();
      await probe(editing.deviceId);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : 'The credentials could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  const clearCredentials = async (source: CameraSource) => {
    if (!window.confirm(`Remove the stored camera password for ${source.deviceName}?`)) return;
    try {
      await api.cameras.clearCredentials(source.deviceId);
      setProbes((current) => {
        const next = { ...current };
        delete next[source.deviceId];
        return next;
      });
      await loadSources();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The credentials could not be removed.');
    }
  };

  /** Cameras to show for one recorder: the live answer, else the last one. */
  const channelsFor = useCallback(
    (deviceId: string): { channels: DisplayChannel[]; fromMemory: boolean } => {
      const live = probes[deviceId];
      if (live?.reachable && live.channels.length > 0) {
        return {
          channels: live.channels.map((channel) => ({
            id: channel.id,
            name: channel.name,
            ip: channel.ip,
            port: channel.managementPort,
            state: channel.state,
            detectResult: channel.detectResult,
            streaming: channel.streaming,
            mac: channel.mac,
          })),
          fromMemory: false,
        };
      }
      const remembered = stored.filter((camera) => camera.deviceId === deviceId);
      return {
        channels: remembered.map((camera) => ({
          id: camera.channelId,
          name: camera.name,
          ip: camera.ip,
          port: camera.managementPort,
          state: camera.state,
          detectResult: camera.detectResult,
          streaming: false,
          mac: camera.mac,
        })),
        fromMemory: true,
      };
    },
    [probes, stored],
  );

  /* Branch -> recorders, so one site can be read at a glance. */
  const grouped = useMemo(() => {
    const map = new Map<string, CameraSource[]>();
    for (const source of sources) {
      const list = map.get(source.branchName) ?? [];
      list.push(source);
      map.set(source.branchName, list);
    }
    return [...map.entries()]
      .sort((left, right) => left[0].localeCompare(right[0]))
      .map(([branchName, devices]) => {
        const perDevice = devices.map((device) => channelsFor(device.deviceId).channels);
        return { branchName, devices, counts: countOf(perDevice.flat()) };
      });
  }, [sources, channelsFor]);

  const totals = useMemo(
    () => countOf(grouped.flatMap((branch) => branch.devices.flatMap((device) => channelsFor(device.deviceId).channels))),
    [grouped, channelsFor],
  );

  const renderCounts = (counts: Counts, size: 'lg' | 'sm') => {
    const value = size === 'lg' ? 'text-2xl xl:text-3xl' : 'text-lg';
    const label = size === 'lg' ? 'text-[9px]' : 'text-[8px]';
    const cells = [
      { key: 'total', value: counts.total, label: 'CAMERAS', tone: 'text-foreground' },
      { key: 'online', value: counts.online, label: 'ONLINE', tone: 'text-success' },
      { key: 'offline', value: counts.offline, label: 'OFFLINE', tone: 'text-error' },
      { key: 'unknown', value: counts.unknown, label: 'UNKNOWN', tone: 'text-muted-foreground' },
    ];
    return (
      <div className={cn('grid grid-cols-4 gap-2', size === 'lg' && 'gap-3')}>
        {cells.map((cell) => (
          <div key={cell.key} className="rounded-md border border-border/70 bg-secondary/40 px-2 py-1.5 text-center">
            <p className={cn('font-bold tabular-nums leading-none', value, cell.tone)}>{cell.value}</p>
            <p className={cn('mt-1 font-semibold uppercase tracking-wide text-muted-foreground', label)}>{cell.label}</p>
          </div>
        ))}
      </div>
    );
  };

  const busyAll = probing === 'all';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <IconDeviceCctv className="size-4 text-primary" />
          {sources.length} recorder{sources.length === 1 ? '' : 's'} across {grouped.length} branch
          {grouped.length === 1 ? '' : 'es'}
          {checkedAt && <span className="text-[10px]">· checked {new Date(checkedAt).toLocaleTimeString()}</span>}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadSources()} disabled={loading || busyAll}>
            <IconRefresh className={cn('size-4', loading && 'animate-spin')} /> Reload
          </Button>
          <Button size="sm" onClick={() => void probeAll()} disabled={probing !== null || sources.length === 0}>
            {busyAll ? <IconLoader2 className="size-4 animate-spin" /> : <IconVideo className="size-4" />}
            {busyAll ? 'Checking all…' : 'Check all now'}
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error" role="alert">
          <IconAlertTriangle className="size-4 shrink-0" /> {error}
          <button className="ml-auto font-semibold underline" onClick={() => void loadSources()}>Retry</button>
        </div>
      )}

      <div className="rounded-lg border border-indigo-400/30 bg-indigo-400/10 px-3 py-2 text-[11px] text-indigo-200">
        Channels and their online state are read live from each recorder with Hikvision ISAPI (read-only: device info,
        the proxy channel list and the channel status collection). Nothing is recorded from the video stream and no
        snapshot is downloaded. Passwords are entered in <b>Settings → Camera accounts</b>.
      </div>

      {sources.length > 0 && (
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-1.5">
                <IconVideo className="size-4 text-cyan-300" /> All cameras
              </CardTitle>
              <CardDescription>Every camera reported by every recorder, live where possible.</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="pt-3">{renderCounts(totals, 'lg')}</CardContent>
        </Card>
      )}

      {!loading && sources.length === 0 && (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 p-10 text-center">
            <IconDeviceCctv className="size-7 text-muted-foreground" />
            <p className="text-sm font-semibold">No NVR or camera devices registered</p>
            <p className="max-w-md text-xs text-muted-foreground">
              Register a device with the type <b>NVR</b> or <b>Camera</b> and give it a management IP. It then appears
              here and you can store its camera password.
            </p>
          </CardContent>
        </Card>
      )}

      {grouped.map((branch) => (
        <section key={branch.branchName} className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2 border-b border-border/70 pb-1.5">
            <IconBuildingWarehouse className="size-4 text-primary" />
            <h2 className="text-sm font-semibold">{branch.branchName}</h2>
            <span className="text-[11px] text-muted-foreground">
              {branch.devices.length} recorder{branch.devices.length === 1 ? '' : 's'}
            </span>
            <div className="ml-auto flex items-center gap-2 text-[10px]">
              <span className="text-success">{branch.counts.online} online</span>
              <span className="text-error">{branch.counts.offline} offline</span>
              <span className="text-muted-foreground">{branch.counts.unknown} unknown</span>
              <span className="font-semibold">{branch.counts.total} total</span>
            </div>
          </div>

          <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
            {branch.devices.map((source) => {
              const result = probes[source.deviceId];
              const busy = probing === source.deviceId || busyAll;
              const { channels, fromMemory } = channelsFor(source.deviceId);
              const counts = countOf(channels);
              const knownMacs = channels.filter((channel) => Boolean(channel.mac)).length;
              const connection = result
                ? result.reachable
                  ? { variant: 'success' as const, label: 'connected' }
                  : result.errorKind === 'auth'
                    ? { variant: 'warning' as const, label: 'auth failed' }
                    : { variant: 'error' as const, label: 'unreachable' }
                : { variant: source.hasCredentials ? ('secondary' as const) : ('warning' as const), label: source.hasCredentials ? 'not checked yet' : 'no credentials' };

              return (
                <Card key={source.deviceId}>
                  <CardHeader>
                    <div className="min-w-0">
                      <CardTitle className="flex items-center gap-1.5 truncate">
                        <IconServer className="size-4 shrink-0 text-cyan-300" /> {source.deviceName}
                      </CardTitle>
                      <CardDescription className="truncate">
                        <code>{source.host || 'no management IP'}</code>
                        {result?.deviceInfo?.model ? ` · ${result.deviceInfo.model}` : ''}
                        {result?.deviceInfo?.firmware ? ` · ${result.deviceInfo.firmware}` : ''}
                      </CardDescription>
                    </div>
                    <Badge variant={connection.variant}>{connection.label}</Badge>
                  </CardHeader>

                  <CardContent className="space-y-2.5 pt-3">
                    {renderCounts(counts, 'sm')}

                    {result?.deviceInfo && (
                      <p className="truncate font-mono text-[9px] leading-tight text-muted-foreground" title={result.deviceInfo.serial}>
                        SN {result.deviceInfo.serial || '—'}
                      </p>
                    )}

                    {/*
                      MAC coverage: the count that decides whether the switch can place these
                      cameras. A camera with a known MAC is matched to a switch port by MAC —
                      the only exact link — so the operator is told how many are covered
                      instead of having to count.
                    */}
                    {channels.length > 0 && (
                      <p className={cn('text-[10px]', knownMacs === channels.length ? 'text-muted-foreground' : 'text-amber-300')}>
                        MAC known for {knownMacs} of {channels.length} cameras
                        {result?.identity && result.identity.checked > 0
                          ? ` · asked ${result.identity.checked} camera${result.identity.checked === 1 ? '' : 's'} directly, ${result.identity.found} answered`
                          : ''}
                      </p>
                    )}

                    {fromMemory && channels.length > 0 && (
                      <p className="rounded-md border border-border/70 bg-secondary/40 px-2 py-1 text-[10px] text-muted-foreground">
                        Showing the last state this recorder reported. A camera is never marked offline because a
                        request failed.
                      </p>
                    )}

                    {result?.reachable && result.channels.length === 0 && (
                      <div className="space-y-1.5 rounded-md border border-amber-400/30 bg-amber-400/10 px-2 py-1.5 text-[11px] text-amber-200">
                        <p className="flex items-start gap-1.5 font-semibold">
                          <IconInfoCircle className="mt-0.5 size-3.5 shrink-0" />
                          The device answered but reported no cameras.
                        </p>
                        <ul className="ml-5 list-disc space-y-0.5">
                          {result.discovery.attempted.map((attempt) => (
                            <li key={attempt.path}>
                              <code className="text-[10px]">{attempt.path}</code>
                              {' — '}
                              {attempt.httpStatus ? `HTTP ${attempt.httpStatus}` : 'no answer'}
                              {attempt.bytes ? ` · ${attempt.bytes} B` : ''}
                              {attempt.result ? ` · ${attempt.result}` : ''}
                              {attempt.parse?.rootElement ? ` · root <${attempt.parse.rootElement}>` : ''}
                            </li>
                          ))}
                        </ul>
                        <p className="text-amber-200/80">
                          If every path is rejected, the account needs the <b>Remote: Configure</b> and <b>Camera
                          Management</b> permissions on the device, and the recorder must have its inputs enabled.
                        </p>
                      </div>
                    )}

                    {result && !result.reachable && (
                      <div className="flex items-start gap-2 rounded-md border border-amber-400/30 bg-amber-400/10 px-2 py-1.5 text-[11px] text-amber-200">
                        <IconWifiOff className="mt-0.5 size-3.5 shrink-0" /> {result.error || 'Camera host unreachable.'}
                      </div>
                    )}

                    {channels.length > 0 && (
                      <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                        {channels.map((channel) => (
                          <div key={`${channel.id}-${channel.ip}`} className="flex items-center gap-2 rounded border border-border/60 px-2 py-1">
                            <span
                              className={cn(
                                'grid size-5 shrink-0 place-items-center rounded-full',
                                channel.state === 'online'
                                  ? 'bg-success/15 text-success'
                                  : channel.state === 'unknown'
                                    ? 'bg-secondary text-muted-foreground'
                                    : 'bg-error/15 text-error',
                              )}
                              title={channel.state}
                            >
                              {channel.state === 'online' ? (
                                <IconCheck className="size-3" />
                              ) : channel.state === 'unknown' ? (
                                <span className="text-[10px] font-bold">?</span>
                              ) : (
                                <IconX className="size-3" />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-[11px] font-semibold">{channel.name}</p>
                              <p className="truncate text-[10px] text-muted-foreground">
                                {channel.ip || 'no IP (analogue input)'}
                                {channel.port ? `:${channel.port}` : ''}
                                {channel.detectResult ? ` · ${channel.detectResult}` : ''}
                              </p>
                              {/* The MAC is what places this camera on a switch port; it is
                                  shown so the operator can match it in the switch view. */}
                              <p className="truncate font-mono text-[9px] text-muted-foreground">
                                {channel.mac ? channel.mac : 'MAC not published'}
                              </p>
                            </div>
                            {channel.streaming && <span className="text-[9px] font-semibold uppercase text-success">live</span>}
                            <span className="shrink-0 text-[10px] text-muted-foreground">CH {channel.id}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button variant="outline" size="xs" onClick={() => void probe(source.deviceId)} disabled={busy || !source.hasCredentials}>
                        {busy ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconRefresh className="size-3.5" />} Check now
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void runDiagnosis(source.deviceId)}
                        disabled={diagnosing === source.deviceId || !source.hasCredentials}
                      >
                        {diagnosing === source.deviceId ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconStethoscope className="size-3.5" />} Diagnose
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          setEditing(source);
                          setUsername('admin');
                          setPassword('');
                          setFormError('');
                        }}
                      >
                        <IconKey className="size-3.5" /> {source.hasCredentials ? 'Change password' : 'Add password'}
                      </Button>
                      {source.hasCredentials && (
                        <Button variant="ghost" size="xs" className="text-error" onClick={() => void clearCredentials(source)}>
                          <IconX className="size-3.5" /> Remove
                        </Button>
                      )}
                      {result?.latencyMs !== null && result && (
                        <span className="ml-auto self-center text-[10px] text-muted-foreground">{result.latencyMs} ms</span>
                      )}
                    </div>

                    {diagnosis[source.deviceId] && (
                      <div className="space-y-1 rounded-md border border-border/70 bg-secondary/30 p-2">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                          ISAPI answers from {source.host}
                        </p>
                        {diagnosis[source.deviceId].results.map((item) => (
                          <details key={item.path} className="rounded border border-border/50 px-1.5 py-1 text-[10px]">
                            <summary className="flex cursor-pointer items-center gap-1.5">
                              <span className={cn('shrink-0 font-bold', item.ok ? 'text-success' : 'text-error')}>
                                {item.ok ? 'OK' : item.status || 'ERR'}
                              </span>
                              <code className="min-w-0 flex-1 truncate">{item.path}</code>
                              {item.ok && item.contentType && (
                                <span className="shrink-0 text-muted-foreground">{item.contentType.split(';')[0]}</span>
                              )}
                            </summary>
                            <div className="mt-1 space-y-1 pl-4">
                              {!item.ok && <p className="text-error">{item.error}</p>}
                              {item.ok && (
                                <>
                                  <p className="text-muted-foreground">
                                    {item.bytes} bytes
                                    {item.parse?.rootElement ? ` · root <${item.parse.rootElement}>` : ''}
                                    {item.parse?.elements !== undefined ? ` · ${item.parse.elements} elements` : ''}
                                  </p>
                                  {item.parse?.error && <p className="text-amber-200">{item.parse.error}</p>}
                                  {item.parse?.census && item.parse.census.length > 0 && (
                                    <p className="text-muted-foreground">
                                      {item.parse.census.map((entry) => `${entry.name}×${entry.count}`).join(', ')}
                                    </p>
                                  )}
                                  {item.excerpt && (
                                    <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-secondary/50 p-1 text-[9px] leading-tight text-muted-foreground">
                                      {item.excerpt}
                                    </pre>
                                  )}
                                </>
                              )}
                            </div>
                          </details>
                        ))}
                        {diagnosis[source.deviceId].results.length === 0 && (
                          <p className="text-[10px] text-amber-200">{diagnosis[source.deviceId].error}</p>
                        )}
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </section>
      ))}

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Camera password for {editing?.deviceName}</DialogTitle>
            <DialogDescription>
              Stored encrypted on this machine and used only for read-only ISAPI requests. It is never returned to the browser.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="camera-user">Username</Label>
              <Input id="camera-user" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="off" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="camera-pass">Password</Label>
              <Input id="camera-pass" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" />
            </div>
            {formError && <p className="text-[11px] text-error">{formError}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="outline" size="sm" onClick={() => setEditing(null)}>Cancel</Button>
              <Button size="sm" onClick={() => void saveCredentials()} disabled={saving || !username.trim() || !password}>
                {saving ? <IconLoader2 className="size-4 animate-spin" /> : <IconKey className="size-4" />} Save and test
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

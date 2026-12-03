import { useCallback, useEffect, useState } from 'react';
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
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, isUnauthorized, type CameraDiagnosis, type CameraProbe, type CameraSource, type StoredCamera } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Cameras attached to each NVR, read from the device with Hikvision ISAPI.
 *
 * Only two read-only ISAPI endpoints are used (device info and the NVR channel
 * list). Credentials are stored encrypted by the service and are never sent
 * back to the browser. If a device cannot be reached or rejects the password,
 * the card says so explicitly instead of inventing camera rows.
 */
export function CamerasView() {
  const [sources, setSources] = useState<CameraSource[]>([]);
  const [probes, setProbes] = useState<Record<string, CameraProbe>>({});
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
  const [stored, setStored] = useState<StoredCamera[]>([]);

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

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  const probe = async (deviceId: string) => {
    setProbing(deviceId);
    try {
      const result = await api.cameras.probe(deviceId);
      setProbes((current) => ({ ...current, [deviceId]: result }));
      if (result.reachable) setStored(await api.cameras.stored());
    } catch (cause) {
      if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'The camera request failed.');
    } finally {
      setProbing(null);
    }
  };

  const probeAll = async () => {
    setProbing('all');
    try {
      const results = await api.cameras.probeAll();
      setProbes(Object.fromEntries(results.map((result) => [result.source.deviceId, result])));
      setStored(await api.cameras.stored());
    } catch (cause) {
      if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'The camera request failed.');
    } finally {
      setProbing(null);
    }
  };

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

  const totalChannels = Object.values(probes).reduce(
    (sum, result) => sum + result.channels.length,
    0,
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <IconDeviceCctv className="size-4 text-primary" />
          {sources.length} camera host{sources.length === 1 ? '' : 's'} · {totalChannels} channel{totalChannels === 1 ? '' : 's'} reported
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadSources()} disabled={loading}>
            <IconRefresh className={cn('size-4', loading && 'animate-spin')} /> Reload
          </Button>
          <Button size="sm" onClick={() => void probeAll()} disabled={probing !== null || sources.length === 0}>
            {probing === 'all' ? <IconLoader2 className="size-4 animate-spin" /> : <IconVideo className="size-4" />} Query all devices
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
        Channels and their online state are read live from each NVR with Hikvision ISAPI (read-only: device info, the
        proxy channel list and the channel status collection). Nothing is recorded from the video stream and no snapshot
        is downloaded. Passwords are entered in <b>Settings → Camera accounts</b>.
      </div>

      {stored.length > 0 && (
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-1.5">
                <IconDeviceCctv className="size-4 text-cyan-300" /> Remembered cameras
              </CardTitle>
              <CardDescription>
                Last known state of every camera the NVRs reported. A camera whose state could not be read stays
                Unknown; it is never shown as offline.
              </CardDescription>
            </div>
            <Badge variant="secondary">
              {stored.filter((camera) => camera.state === 'online').length} online ·{' '}
              {stored.filter((camera) => camera.state === 'offline').length} offline ·{' '}
              {stored.filter((camera) => camera.state === 'unknown').length} unknown
            </Badge>
          </CardHeader>
          <CardContent className="px-2 pb-2 pt-3">
            <Table>
              <THead>
                <TR>
                  <TH>Camera</TH>
                  <TH>NVR</TH>
                  <TH>Channel</TH>
                  <TH>IP</TH>
                  <TH>State</TH>
                  <TH>Detection</TH>
                  <TH className="text-right">Last checked</TH>
                </TR>
              </THead>
              <TBody>
                {stored.map((camera) => (
                  <TR key={camera.id}>
                    <TD className="text-xs font-semibold">{camera.name}</TD>
                    <TD className="text-[11px] text-muted-foreground">
                      {camera.deviceName}
                      <span className="block text-[10px]">{camera.branchName}</span>
                    </TD>
                    <TD className="text-[11px]">CH {camera.channelId}</TD>
                    <TD className="font-mono text-[10px]">{camera.ip || '—'}</TD>
                    <TD>
                      <Badge variant={camera.state === 'online' ? 'success' : camera.state === 'offline' ? 'error' : 'secondary'}>
                        {camera.state}
                      </Badge>
                    </TD>
                    <TD className="text-[10px] text-muted-foreground">{camera.detectResult || '—'}</TD>
                    <TD className="text-right text-[10px] text-muted-foreground">
                      {camera.lastCheckedAt ? new Date(camera.lastCheckedAt).toLocaleString() : 'never'}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {loading && sources.length === 0 && (
        <Card><CardContent className="p-6 text-center text-xs text-muted-foreground">Reading camera devices…</CardContent></Card>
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

      <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
        {sources.map((source) => {
          const result = probes[source.deviceId];
          const busy = probing === source.deviceId || probing === 'all';
          return (
            <Card key={source.deviceId}>
              <CardHeader>
                <div className="min-w-0">
                  <CardTitle className="flex items-center gap-1.5 truncate">
                    <IconServer className="size-4 shrink-0 text-cyan-300" /> {source.deviceName}
                  </CardTitle>
                  <CardDescription className="truncate">
                    {source.branchName} · <code>{source.host || 'no management IP'}</code>
                  </CardDescription>
                </div>
                {result ? (
                  <Badge variant={result.reachable ? 'success' : result.errorKind === 'auth' ? 'warning' : 'error'}>
                    {result.reachable ? 'connected' : result.errorKind === 'auth' ? 'auth' : 'unreachable'}
                  </Badge>
                ) : (
                  <Badge variant={source.hasCredentials ? 'secondary' : 'warning'}>
                    {source.hasCredentials ? 'not queried' : 'no credentials'}
                  </Badge>
                )}
              </CardHeader>
              <CardContent className="space-y-2.5 pt-3">
                {result?.deviceInfo && (
                  <div className="grid grid-cols-2 gap-2 text-[10px]">
                    <div className="rounded-md border border-border/70 bg-secondary/40 px-2 py-1.5">
                      <p className="uppercase tracking-wide text-muted-foreground">Model</p>
                      <p className="truncate font-semibold">{result.deviceInfo.model || '—'}</p>
                    </div>
                    <div className="rounded-md border border-border/70 bg-secondary/40 px-2 py-1.5">
                      <p className="uppercase tracking-wide text-muted-foreground">Firmware</p>
                      <p className="truncate font-semibold">{result.deviceInfo.firmware || '—'}</p>
                    </div>
                    <div className="col-span-2 rounded-md border border-border/70 bg-secondary/40 px-2 py-1.5">
                      <p className="uppercase tracking-wide text-muted-foreground">Serial</p>
                      <p className="truncate font-mono text-[10px] font-semibold">{result.deviceInfo.serial || '—'}</p>
                    </div>
                  </div>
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

                {result?.reachable && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] uppercase tracking-wide text-muted-foreground">
                      <span>Channels</span>
                      <span className="flex items-center gap-2">
                        <span className="text-success">{result.channels.filter((channel) => channel.state === 'online').length} online</span>
                        <span className="text-error">{result.channels.filter((channel) => channel.state === 'offline').length} offline</span>
                        <span>{result.channels.filter((channel) => channel.state === 'unknown').length} unknown</span>
                      </span>
                    </div>
                    <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                      {result.channels.map((channel) => (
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
                              {channel.managementPort ? `:${channel.managementPort}` : ''}
                              {channel.detectResult ? ` · ${channel.detectResult}` : ''}
                            </p>
                          </div>
                          {channel.streaming && <span className="text-[9px] font-semibold uppercase text-success">live</span>}
                          <span className="shrink-0 text-[10px] text-muted-foreground">CH {channel.id}</span>
                        </div>
                      ))}
                      {result.channels.length === 0 && (
                        <p className="py-2 text-center text-[11px] text-muted-foreground">
                          The device answered but reported no attached channels.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 pt-1">
                  <Button variant="outline" size="xs" onClick={() => void probe(source.deviceId)} disabled={busy || !source.hasCredentials}>
                    {busy ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconRefresh className="size-3.5" />} Query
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

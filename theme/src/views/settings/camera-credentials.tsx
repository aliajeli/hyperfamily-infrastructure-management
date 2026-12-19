import { useCallback, useEffect, useState } from 'react';
import { IconCheck, IconDeviceCctv, IconKey, IconLoader2, IconRefresh, IconServer, IconTrash, IconX } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, isUnauthorized, type CameraCredentialTest, type CameraProbe, type CameraSource } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Camera (NVR) credentials live in Settings because they are configuration.
 *
 * The service stores the password encrypted and never returns it, so this panel
 * shows only whether a password exists. Saving a password immediately probes the
 * device so the operator learns at once whether it was accepted.
 */
export function CameraCredentials() {
  const [sources, setSources] = useState<CameraSource[]>([]);
  const [probes, setProbes] = useState<Record<string, CameraProbe>>({});
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [testResult, setTestResult] = useState<CameraCredentialTest | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSources(await api.cameras.sources());
      setError('');
    } catch (cause) {
      if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'Camera devices could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const startEdit = (source: CameraSource) => {
    setEditing(source.deviceId);
    setUsername('admin');
    setPassword('');
    setError('');
  };

  /**
   * A wrong NVR password is stored just as readily as a correct one, so it is
   * tested against the device before saving. Only a password the device accepts
   * (or a deliberate "save anyway") becomes the stored value.
   */
  const save = async (source: CameraSource, force = false) => {
    setBusy(source.deviceId);
    setError('');
    setTestResult(null);
    try {
      if (!force) {
        const test = await api.cameras.testCredentials(source.deviceId, username.trim(), password);
        if (!test.ok) {
          setTestResult(test);
          // A network failure is not a credential problem: saving cannot help.
          if (test.errorKind === 'network') setError(`${source.deviceName}: ${test.error}`);
          return;
        }
      }
      await api.cameras.saveCredentials(source.deviceId, username.trim(), password);
      setEditing(null);
      setPassword('');
      setTestResult(null);
      await load();
      const probe = await api.cameras.probe(source.deviceId);
      setProbes((current) => ({ ...current, [source.deviceId]: probe }));
    } catch (cause) {
      if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'The credentials could not be saved.');
    } finally {
      setBusy('');
    }
  };

  const probe = async (source: CameraSource) => {
    setBusy(source.deviceId);
    try {
      const result = await api.cameras.probe(source.deviceId);
      setProbes((current) => ({ ...current, [source.deviceId]: result }));
    } catch (cause) {
      if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'The device could not be reached.');
    } finally {
      setBusy('');
    }
  };

  const remove = async (source: CameraSource) => {
    if (!window.confirm(`Remove the stored camera password for ${source.deviceName}?`)) return;
    setBusy(source.deviceId);
    try {
      await api.cameras.clearCredentials(source.deviceId);
      setProbes((current) => {
        const next = { ...current };
        delete next[source.deviceId];
        return next;
      });
      await load();
    } catch (cause) {
      if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'The credentials could not be removed.');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5"><IconDeviceCctv className="size-4 text-primary" /> NVR camera accounts</CardTitle>
            <CardDescription>
              Username and password used by the service to read camera channels over Hikvision ISAPI. Stored encrypted on this machine.
            </CardDescription>
          </div>
          <Button variant="outline" size="xs" aria-label="Reload NVR accounts" onClick={() => void load()} disabled={loading}>
            <IconRefresh className={cn('size-3.5', loading && 'animate-spin')} /> Reload
          </Button>
        </CardHeader>
        <CardContent className="space-y-2 pt-3">
          {error && <p role="alert" className="rounded-md border border-error/30 bg-error/10 px-2 py-1.5 text-[11px] text-error">{error}</p>}

          {!loading && sources.length === 0 && (
            <p className="py-6 text-center text-xs text-muted-foreground">
              No devices of type <b>NVR</b> or <b>Camera</b> are registered yet.
            </p>
          )}

          {sources.map((source) => {
            const result = probes[source.deviceId];
            const rowBusy = busy === source.deviceId;
            return (
              <div key={source.deviceId} className="rounded-lg border border-border bg-secondary/20 p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="grid size-7 place-items-center rounded-md bg-primary/15 text-primary"><IconServer className="size-4" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold">{source.deviceName}</p>
                    <p className="truncate text-[10px] text-muted-foreground">{source.branchName} · {source.host || 'no management IP'}</p>
                  </div>
                  <Badge variant={source.hasCredentials ? 'success' : 'warning'}>
                    {source.hasCredentials ? 'password stored' : 'no password'}
                  </Badge>
                  {result && (
                    <Badge variant={result.reachable ? 'success' : result.errorKind === 'auth' ? 'warning' : 'error'}>
                      {result.reachable ? `${result.channels.length} channels` : result.errorKind === 'auth' ? 'auth failed' : 'unreachable'}
                    </Badge>
                  )}
                  <div className="flex gap-1">
                    <Button variant="outline" size="xs" onClick={() => void probe(source)} disabled={rowBusy || !source.hasCredentials}>
                      {rowBusy ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconRefresh className="size-3.5" />} Test
                    </Button>
                    <Button variant="outline" size="xs" onClick={() => startEdit(source)}>
                      <IconKey className="size-3.5" /> {source.hasCredentials ? 'Change' : 'Set password'}
                    </Button>
                    {source.hasCredentials && (
                      <Button variant="ghost" size="xs" className="text-error" aria-label={`Remove stored password for ${source.deviceName}`} title={`Remove stored password for ${source.deviceName}`} onClick={() => void remove(source)} disabled={rowBusy}>
                        <IconTrash className="size-3.5" />
                      </Button>
                    )}
                  </div>
                </div>

                {editing === source.deviceId && (
                  <div className="mt-2.5 grid gap-2 rounded-md border border-border/70 bg-card p-2.5 sm:grid-cols-[1fr_1fr_auto]">
                    <div className="space-y-1">
                      <Label htmlFor={`user-${source.deviceId}`} className="text-[10px]">Username</Label>
                      <Input id={`user-${source.deviceId}`} value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="off" className="h-8 text-xs" />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`pass-${source.deviceId}`} className="text-[10px]">Password</Label>
                      <Input id={`pass-${source.deviceId}`} type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" className="h-8 text-xs" />
                    </div>
                    <div className="flex items-end gap-1">
                      <Button size="xs" onClick={() => void save(source)} disabled={rowBusy || !username.trim() || !password}>
                        {rowBusy ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconCheck className="size-3.5" />} Save
                      </Button>
                      <Button variant="ghost" size="xs" aria-label={`Cancel password edit for ${source.deviceName}`} onClick={() => setEditing(null)}>
                        <IconX className="size-3.5" />
                      </Button>
                    </div>
                    <p className="text-[10px] text-muted-foreground sm:col-span-3">
                      Save tests the device first and only stores a password it accepts. The password is encrypted with the local service key and is never sent back to this page.
                    </p>
                    {testResult && !testResult.ok && (
                      <div className="rounded-md border border-warning/40 bg-warning/10 p-2 text-[10px] text-warning sm:col-span-3">
                        <p className="font-semibold">The device did not accept these credentials: {testResult.error}</p>
                        <div className="mt-1.5 flex gap-2">
                          <Button size="xs" variant="outline" onClick={() => void save(source, true)} disabled={rowBusy}>
                            Save anyway
                          </Button>
                          <Button size="xs" variant="ghost" onClick={() => setTestResult(null)}>Keep editing</Button>
                        </div>
                        <p className="mt-1 text-warning/70">
                          Saving a password the device rejects leaves the Cameras page reporting an authentication failure.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {result && !result.reachable && result.error && (
                  <p className="mt-2 rounded border border-warning/40 bg-warning/10 px-2 py-1 text-[10px] text-warning">{result.error}</p>
                )}
                {result?.reachable && result.deviceInfo && (
                  <p className="mt-2 text-[10px] text-muted-foreground">
                    {result.deviceInfo.model || 'Unknown model'} · firmware {result.deviceInfo.firmware || '—'} · {result.channels.filter((channel) => channel.state === 'online').length}/{result.channels.length} channels online
                  </p>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}

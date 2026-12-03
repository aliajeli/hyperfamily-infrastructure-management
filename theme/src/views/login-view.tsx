import { useEffect, useState } from 'react';
import { IconAlertTriangle, IconLoader2, IconLock } from '@tabler/icons-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';

/** Sign-in gate. Supports both the first-run bootstrap and the normal login. */
export function LoginView({ onSignedIn, reason }: { onSignedIn: () => void; reason?: 'expired' | 'signed-out' | '' }) {
  const [initialized, setInitialized] = useState<boolean | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.auth.bootstrapStatus().then((state) => setInitialized(state.initialized)).catch(() => setInitialized(true));
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (initialized === false) {
        if (password !== confirm) throw new Error('confirm');
        await api.auth.bootstrap(username, password);
      } else {
        await api.auth.login(username, password);
      }
      onSignedIn();
    } catch (cause) {
      if (cause instanceof Error && cause.message === 'confirm') {
        setError('The two passwords do not match.');
      } else if (cause instanceof ApiError && cause.status === 0) {
        setError('The local service is not reachable. Start the HyperFamily service and try again.');
      } else if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
        setError('Wrong username or password.');
      } else {
        setError(cause instanceof Error && cause.message ? cause.message : 'Sign-in failed.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-screen place-items-center bg-background p-6">
      <Card className="w-full max-w-sm overflow-hidden">
        <div className="h-1 bg-gradient-to-r from-cyan-400 to-teal-500" />
        <CardContent className="space-y-5 p-6">
          <div className="flex items-center gap-3">
            <span className="grid size-10 place-items-center rounded-lg bg-gradient-to-br from-cyan-400 to-teal-600 text-lg font-extrabold text-slate-950">H</span>
            <div>
              <p className="text-sm font-bold tracking-wide">HYPER<span className="text-primary">FAMILY</span></p>
              <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Infrastructure console</p>
            </div>
          </div>

          <div className="flex items-start gap-2 rounded-md border border-primary/25 bg-primary/10 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
            <IconLock className="mt-0.5 size-3.5 shrink-0 text-primary" />
            {reason === 'expired'
              ? 'Your session expired. Sign in again to continue.'
              : reason === 'signed-out'
                ? 'You have been signed out.'
                : initialized === false
                  ? 'First run: create the administrator account for this machine.'
                  : 'Sign in with the administrator account for this machine.'}
          </div>

          <form className="space-y-3" onSubmit={submit}>
            <div className="space-y-1.5">
              <Label htmlFor="username">Username</Label>
              <Input id="username" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">Password</Label>
              <Input id="password" type="password" autoComplete={initialized === false ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.target.value)} required />
            </div>
            {initialized === false && (
              <div className="space-y-1.5">
                <Label htmlFor="confirm">Confirm password</Label>
                <Input id="confirm" type="password" autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required />
              </div>
            )}
            {error && (
              <p className="flex items-start gap-1.5 text-[11px] text-error">
                <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {error}
              </p>
            )}
            <Button type="submit" className="w-full" disabled={busy || initialized === null}>
              {busy ? <IconLoader2 className="size-4 animate-spin" /> : <IconLock className="size-4" />}
              {busy ? 'Signing in…' : initialized === false ? 'Create administrator' : 'Sign in'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

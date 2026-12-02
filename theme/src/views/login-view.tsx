import { useState } from 'react';
import { IconLock, IconLoader2, IconAlertTriangle } from '@tabler/icons-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { auth } from '@/lib/api';

/** Sign-in card matching the theme, used while the theme preview is unauthenticated. */
export function LoginView({ onSignedIn }: { onSignedIn: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await auth.login(username, password);
      onSignedIn();
    } catch (cause) {
      setError(cause instanceof Error && cause.message !== 'HTTP 401' ? 'Sign-in failed. Check the service and try again.' : 'Wrong username or password.');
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
            <span className="grid size-10 place-items-center rounded-lg bg-gradient-to-br from-cyan-400 to-teal-600 text-lg font-extrabold text-slate-950">
              H
            </span>
            <div>
              <p className="text-sm font-bold tracking-wide">
                HYPER<span className="text-primary">FAMILY</span>
              </p>
              <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Infrastructure console</p>
            </div>
          </div>

          <div className="flex items-start gap-2 rounded-md border border-primary/25 bg-primary/10 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
            <IconLock className="mt-0.5 size-3.5 shrink-0 text-primary" />
            Sign in to load live data from this machine. The credentials are the same as the current application.
          </div>

          <form className="space-y-3" onSubmit={submit}>
            <div className="space-y-1.5">
              <Label htmlFor="username">Username</Label>
              <Input id="username" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">Password</Label>
              <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
            </div>
            {error && (
              <p className="flex items-start gap-1.5 text-[11px] text-error">
                <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {error}
              </p>
            )}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? <IconLoader2 className="size-4 animate-spin" /> : <IconLock className="size-4" />}
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

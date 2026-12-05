import { useEffect, useMemo, useState } from 'react';
import {
  IconAlertTriangle,
  IconCircleDot,
  IconDeviceDesktop,
  IconPlus,
  IconRefresh,
  IconServer,
  IconTerminal2,
  IconTrash,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, type ManagedSwitch } from '@/lib/api';
import { useConsole } from '@/state/use-console';
import { useTerminal, sessionSubtitle } from '@/state/terminal-provider';
import { cn } from '@/lib/utils';

/**
 * The terminal workspace.
 *
 * This page never asks for a password or an address: an SSH session is opened for
 * a switch that is already registered, using the credentials stored for it. The
 * local shell is offered only when the installation allows it for this account, and
 * the reason is shown when it does not.
 */

export function TerminalView() {
  const { navigate } = useConsole();
  const terminal = useTerminal();
  const [switches, setSwitches] = useState<ManagedSwitch[]>([]);
  const [selected, setSelected] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    void api.switchManager
      .list()
      .then((result) => {
        const flat = result.branches.flatMap((group) => group.switches);
        setSwitches(flat);
        setSelected(flat.find((entry) => entry.hasCredentials)?.deviceId ?? flat[0]?.deviceId ?? '');
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : 'The switch inventory could not be loaded.'))
      .finally(() => setLoading(false));
  }, []);

  const usable = useMemo(() => switches.filter((entry) => entry.hasCredentials), [switches]);

  const openSwitch = async () => {
    if (!selected) return;
    const pane = await terminal.openSwitchSession(selected);
    if (pane) terminal.show(pane);
  };

  const openLocal = async (shell: 'powershell' | 'cmd' | 'bash') => {
    setLocalError('');
    const pane = await terminal.openLocalSession(shell);
    if (pane) terminal.show(pane);
    else setLocalError(terminal.error);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-2 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-1.5">
                <IconServer className="size-4 text-primary" /> New switch session
              </CardTitle>
              <CardDescription>
                SSH to a registered switch with its stored credentials. Nothing is typed here and no password is stored in
                the browser.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 pt-0">
            {loading ? (
              <p className="text-[11px] text-muted-foreground">Loading switches…</p>
            ) : switches.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">
                No switch is registered yet. Register one in the device inventory first.
              </p>
            ) : (
              <>
                <div className="flex gap-1">
                  <Select value={selected} onValueChange={setSelected}>
                    <SelectTrigger className="h-9 flex-1 text-[11px]">
                      <SelectValue placeholder="Select a switch" />
                    </SelectTrigger>
                    <SelectContent>
                      {switches.map((entry) => (
                        <SelectItem key={entry.deviceId} value={entry.deviceId}>
                          {entry.name} · {entry.branchName} · {entry.ipAddress || 'no address'}
                          {entry.hasCredentials ? '' : ' (no credentials)'}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button size="sm" onClick={() => void openSwitch()} disabled={!selected || terminal.busy}>
                    <IconTerminal2 className="size-4" /> Open
                  </Button>
                </div>
                {usable.length === 0 && (
                  <p className="rounded border border-warning/40 bg-warning/10 px-2 py-1 text-[10px] text-warning">
                    None of the registered switches has credentials. Add them in Switch Manager → Settings.
                  </p>
                )}
                <p className="text-[10px] text-muted-foreground">
                  {usable.length} of {switches.length} switches can be opened.
                </p>
              </>
            )}
            {error && <p className="text-[11px] text-error">{error}</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-1.5">
                <IconDeviceDesktop className="size-4 text-primary" /> Local shell
              </CardTitle>
              <CardDescription>
                A real shell on this host, through a pseudo-terminal. It is only available when the installation lists your
                account as allowed.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 pt-0">
            <div className="flex flex-wrap gap-1">
              <Button size="sm" variant="outline" onClick={() => void openLocal('powershell')} disabled={terminal.busy}>
                PowerShell
              </Button>
              <Button size="sm" variant="outline" onClick={() => void openLocal('cmd')} disabled={terminal.busy}>
                Command Prompt
              </Button>
              <Button size="sm" variant="outline" onClick={() => void openLocal('bash')} disabled={terminal.busy}>
                POSIX shell
              </Button>
            </div>
            <p className="text-[10px] text-muted-foreground">
              PowerShell and Command Prompt are Windows shells; a POSIX shell is offered on other platforms. The backend
              refuses a shell the host does not have, and refuses the whole feature unless it was enabled by an operator.
            </p>
            {(localError || terminal.error) && (
              <p className="flex items-start gap-1.5 rounded border border-warning/40 bg-warning/10 px-2 py-1 text-[10px] text-warning">
                <IconAlertTriangle className="mt-0.5 size-3 shrink-0" />
                {localError || terminal.error}
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div>
            <CardTitle className="text-sm">Open sessions</CardTitle>
            <CardDescription>
              Sessions keep running when you navigate away; they are closed by you or by their timeout.
            </CardDescription>
          </div>
          <div className="flex items-center gap-1">
            <Button size="xs" variant="outline" onClick={() => void terminal.refresh()}>
              <IconRefresh className="size-3.5" /> Reload
            </Button>
            <Button size="xs" variant="ghost" onClick={() => terminal.show()}>
              <IconPlus className="size-3.5" /> Show panel
            </Button>
          </div>
        </CardHeader>
        <CardContent className="px-2 pb-2 pt-0">
          {terminal.sessions.length === 0 ? (
            <p className="py-8 text-center text-[11px] text-muted-foreground">No session is open.</p>
          ) : (
            <div className="flex flex-col divide-y divide-border/60">
              {terminal.sessions.map((session) => (
                <div key={session.id} className="flex flex-wrap items-center justify-between gap-2 px-2 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <IconCircleDot
                      className={cn('size-3.5 shrink-0', session.status === 'open' ? 'text-success' : 'text-warning')}
                    />
                    <div className="min-w-0">
                      <p className="truncate text-[11px] font-medium">{session.title}</p>
                      <p className="truncate text-[10px] text-muted-foreground">
                        {session.deviceName ? `${session.deviceName} · ${session.branchName} · ` : ''}
                        {sessionSubtitle(session)} · opened {new Date(session.openedAt).toLocaleTimeString()}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <Badge variant="outline" className="text-[10px] capitalize">
                      {session.status}
                    </Badge>
                    {session.attached && <Badge variant="outline" className="text-[10px] text-success">attached</Badge>}
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        const pane = terminal.panes.find((entry) => entry.sessionId === session.id);
                        if (pane) terminal.show(pane.id);
                        else terminal.reconnect(session.id);
                      }}
                    >
                      <IconTerminal2 className="size-3.5" /> Open
                    </Button>
                    <Button size="xs" variant="ghost" className="text-error" onClick={() => void terminal.closeSession(session.id)}>
                      <IconTrash className="size-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <p className="text-[10px] text-muted-foreground">
        Every session is recorded to the server's audit log, and a session cannot be attached to by another account. See{' '}
        <button type="button" className="underline" onClick={() => navigate({ page: 'SwitchManager' })}>
          Switch Manager
        </button>{' '}
        for per-switch settings.
      </p>
    </div>
  );
}

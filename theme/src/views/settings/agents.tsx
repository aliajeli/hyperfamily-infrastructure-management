import { useCallback, useEffect, useState } from 'react';
import {
  IconAlertTriangle,
  IconCheck,
  IconCopy,
  IconKey,
  IconLoader2,
  IconDeviceDesktop,
  IconRefresh,
  IconRobot,
  IconTrash,
} from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type AgentEnrollToken, type AgentRow } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Endpoint agents: enroll Windows clients and POS machines, watch them and
 * ask the allowed questions (diagnostics, update check).
 *
 * The agent itself is installed per client from the agent package with an
 * enrollment token created here. The token is shown once, the fleet shows
 * version and liveness, and every action available to the operator is one of
 * the two whitelisted request kinds — nothing on this page can run a command
 * on a client.
 */
export function AgentsSettings() {
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [tokens, setTokens] = useState<AgentEnrollToken[]>([]);
  const [label, setLabel] = useState('');
  const [issued, setIssued] = useState<{ token: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const [agentRows, tokenRows] = await Promise.all([api.agents.list(), api.agents.tokens()]);
      setAgents(agentRows);
      setTokens(tokenRows);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The agent registry could not be loaded.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const guard = async (action: () => Promise<void>, idle: string) => {
    setBusy(idle);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The operation failed.');
    } finally {
      setBusy('');
    }
  };

  const createToken = () => guard(async () => {
    const created = await api.agents.createToken(label.trim());
    setIssued(created);
    setLabel('');
    setNotice('Enrollment token created. It is shown once — copy it now.');
    await load();
  }, 'token');

  const revokeToken = (id: string) => guard(async () => {
    await api.agents.revokeToken(id);
    setNotice('Enrollment token revoked.');
    await load();
  }, 'token');

  const requestDiagnostics = (agent: AgentRow) => guard(async () => {
    await api.agents.request(agent.id, 'collect-diagnostics');
    setNotice(`Diagnostics requested from ${agent.hostname}. The answer appears after its next poll.`);
    await load();
  }, agent.id);

  const removeAgent = (agent: AgentRow) => {
    if (!window.confirm(`Remove ${agent.hostname} from the agent registry? Its token stops working immediately.`)) return;
    void guard(async () => {
      await api.agents.revoke(agent.id);
      setNotice(`${agent.hostname} removed.`);
      await load();
    }, agent.id);
  };

  const copyIssued = async () => {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.token);
      setNotice('Token copied to the clipboard.');
    } catch {
      setNotice('Clipboard unavailable — select the token and copy it manually.');
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5">
              <IconKey className="size-4 text-primary" /> Enrollment tokens
            </CardTitle>
            <CardDescription>
              One token enrolls agents from client and POS machines for 24 hours. Revoke it as soon as the rollout is done.
            </CardDescription>
          </div>
          <Badge variant="secondary">{tokens.filter((token) => token.active).length} active</Badge>
        </CardHeader>
        <CardContent className="space-y-3 pt-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-48 flex-1 space-y-1">
              <Label htmlFor="agent-token-label" className="text-[11px]">Label (optional)</Label>
              <Input
                id="agent-token-label"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="e.g. Counter rollout — store 12"
                maxLength={80}
              />
            </div>
            <Button size="sm" onClick={() => void createToken()} disabled={busy !== ''}>
              {busy === 'token' ? <IconLoader2 className="size-4 animate-spin" /> : <IconKey className="size-4" />} Create token
            </Button>
          </div>

          {issued && (
            <div className="rounded-md border border-warning/40 bg-warning/10 p-2.5">
              <p className="text-[11px] font-semibold text-warning">Copy this token now — it is not shown again.</p>
              <div className="mt-1.5 flex items-center gap-2">
                <Input readOnly value={issued.token} className="h-8 font-mono text-[11px]" onFocus={(event) => event.target.select()} />
                <Button size="sm" variant="outline" onClick={() => void copyIssued()} aria-label="Copy token">
                  <IconCopy className="size-4" />
                </Button>
              </div>
              <p className="mt-1 text-[10px] text-muted-foreground">Valid until {new Date(issued.expiresAt).toLocaleString()}.</p>
            </div>
          )}

          <div className="rounded-lg border border-border">
            <table className="w-full text-[11px]">
              <thead className="bg-secondary/40 text-[9px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-2.5 py-1.5 text-left">Label</th>
                  <th className="px-2.5 py-1.5 text-left">Created</th>
                  <th className="px-2.5 py-1.5 text-left">Expires</th>
                  <th className="px-2.5 py-1.5 text-left">State</th>
                  <th className="px-2.5 py-1.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {tokens.map((token) => (
                  <tr key={token.id} className="border-t border-border/60">
                    <td className="px-2.5 py-1.5">{token.label || '—'}</td>
                    <td className="px-2.5 py-1.5 text-muted-foreground">{new Date(token.createdAt).toLocaleString()}</td>
                    <td className="px-2.5 py-1.5 text-muted-foreground">{new Date(token.expiresAt).toLocaleString()}</td>
                    <td className="px-2.5 py-1.5">
                      <Badge variant={token.active ? 'success' : 'secondary'}>
                        {token.revokedAt ? 'revoked' : token.active ? 'active' : 'expired'}
                      </Badge>
                    </td>
                    <td className="px-2.5 py-1.5 text-right">
                      {token.active && (
                        <Button size="xs" variant="ghost" onClick={() => void revokeToken(token.id)} disabled={busy !== ''}>
                          Revoke
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
                {tokens.length === 0 && (
                  <tr><td colSpan={5} className="px-2.5 py-4 text-center text-muted-foreground">No enrollment tokens yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5">
              <IconRobot className="size-4 text-primary" /> Enrolled agents
            </CardTitle>
            <CardDescription>
              Clients and POS terminals that enrolled with a token. Agents answer only what this page asks for; they never
              run work on their own.
            </CardDescription>
          </div>
          <Button size="xs" variant="outline" onClick={() => void load()} disabled={busy !== ''}>
            <IconRefresh className={cn('size-3.5', busy === '' && 'animate-pulse')} /> Refresh
          </Button>
        </CardHeader>
        <CardContent className="space-y-3 pt-3">
          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-md border border-error/40 bg-error/10 px-2.5 py-1.5 text-[11px] text-error">
              <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {error}
            </div>
          )}
          {notice && (
            <div className="flex items-center gap-2 rounded-md border border-success/40 bg-success/10 px-2.5 py-1.5 text-[11px] text-success">
              <IconCheck className="size-3.5 shrink-0" /> {notice}
            </div>
          )}

          <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
            {agents.map((agent) => (
              <div key={agent.id} className="rounded-lg border border-border bg-secondary/30 p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary/15 text-primary">
                      <IconDeviceDesktop className="size-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold">{agent.hostname}</p>
                      <p className="truncate text-[10px] text-muted-foreground">
                        {agent.agentVersion || 'version unknown'} · {agent.osVersion || 'OS unknown'}
                      </p>
                    </div>
                  </div>
                  <span
                    className={cn('mt-1 size-2 shrink-0 rounded-full', agent.online ? 'bg-success' : 'bg-muted-foreground')}
                    title={agent.online ? 'Online' : 'Offline'}
                    aria-label={agent.online ? 'Online' : 'Offline'}
                  />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary">{agent.environment || 'unclassified'}</Badge>
                  {agent.updateAvailable && <Badge variant="warning">update available</Badge>}
                  {agent.pendingRequests > 0 && <Badge variant="outline">{agent.pendingRequests} pending</Badge>}
                  <span className="text-[10px] text-muted-foreground">
                    {agent.lastSeenAt ? `last seen ${new Date(agent.lastSeenAt).toLocaleString()}` : 'never checked in'}
                  </span>
                </div>
                {agent.lastResult && (
                  <p className="mt-1.5 truncate text-[10px] text-muted-foreground" title={JSON.stringify(agent.lastResult.result)}>
                    Last answer · {agent.lastResult.kind} at {new Date(agent.lastResult.completedAt).toLocaleTimeString()}
                  </p>
                )}
                <div className="mt-2 flex items-center gap-1.5">
                  <Button size="xs" variant="outline" onClick={() => void requestDiagnostics(agent)} disabled={busy !== ''}>
                    Request diagnostics
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => removeAgent(agent)} disabled={busy !== ''} aria-label={`Remove ${agent.hostname}`}>
                    <IconTrash className="size-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
          {agents.length === 0 && (
            <p className="py-6 text-center text-xs text-muted-foreground">
              No agents enrolled yet. Create a token, install the agent on the client with it, and the machine appears here
              after its first heartbeat.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

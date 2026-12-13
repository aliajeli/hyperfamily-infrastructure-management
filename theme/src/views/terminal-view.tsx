import { useEffect, useMemo, useState } from 'react';
import {
  IconAlertTriangle,
  IconArrowRight,
  IconBookmark,
  IconClock,
  IconCircleDot,
  IconDeviceDesktop,
  IconLayoutDashboard,
  IconLoader2,
  IconPlugConnected,
  IconPlus,
  IconServer,
  IconTerminal2,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type CommandSnippet, type ManagedSwitch } from '@/lib/api';
import { useConsole } from '@/state/use-console';
import { useTerminal, sessionSubtitle } from '@/state/terminal-provider';
import { TerminalPane, TERMINAL_THEMES, type TerminalTheme } from '@/components/terminal/terminal-pane';
import { cn } from '@/lib/utils';

/**
 * The terminal workspace — the one page where a terminal is shown.
 *
 * Reported requirements, in the operator's words:
 *
 *   - the page opens on something that looks like a product: a logo, a picture of a terminal, and
 *     the switches listed under it as cards, grouped by branch;
 *   - pressing a switch opens it as a **new tab on this same page**, and the terminal appears
 *     there;
 *   - the terminal exists **only on this page** — no other page has one at the bottom;
 *   - PowerShell and Command Prompt can be opened from here, and they work.
 *
 * So the panes are drawn *inside* this view (an inline `TerminalPane`, not the floating panel that
 * every page used to carry), the tabs are the open sessions, and the landing state is a hero with
 * the switch cards rather than an empty black rectangle.
 */

/** One tab: the pane the provider keeps for a session. */
type Tab = { paneId: string; sessionId: string };

export function TerminalView() {
  const { navigate } = useConsole();
  const terminal = useTerminal();

  const [groups, setGroups] = useState<{ branchId: string; branchName: string; switches: ManagedSwitch[] }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState('');
  const [theme, setTheme] = useState<TerminalTheme>('midnight');
  const [fontSize, setFontSize] = useState(13);

  /**
   * Snippets belong to the terminal, not to a switch: they are commands an operator reuses, and
   * storing them per device meant the same command was retyped for every switch. They are global
   * here, and a snippet is written over several lines because a real change usually is.
   */
  const [snippets, setSnippets] = useState<CommandSnippet[]>([]);
  const [snippetName, setSnippetName] = useState('');
  const [snippetBody, setSnippetBody] = useState('');
  const [snippetError, setSnippetError] = useState('');
  const [snippetBusy, setSnippetBusy] = useState(false);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    void api.switchManager
      .list()
      .then((result) => setGroups(result.branches.filter((group) => group.switches.length > 0)))
      .catch((cause) => setError(cause instanceof Error ? cause.message : 'The switch inventory could not be loaded.'))
      .finally(() => setLoading(false));
  }, []);

  const loadSnippets = () => {
    void api.switchManager
      .snippets()
      .then(setSnippets)
      .catch((cause) => setSnippetError(cause instanceof Error ? cause.message : 'Snippets could not be loaded.'));
  };

  useEffect(() => {
    loadSnippets();
  }, []);

  const saveSnippet = async () => {
    if (!snippetName.trim() || !snippetBody.trim()) return;
    setSnippetBusy(true);
    setSnippetError('');
    try {
      await api.switchManager.createSnippet({
        name: snippetName.trim(),
        commands: snippetBody.trim(),
        description: 'Saved from the Terminal page',
      });
      setSnippetName('');
      setSnippetBody('');
      loadSnippets();
    } catch (cause) {
      setSnippetError(cause instanceof Error ? cause.message : 'The snippet could not be saved.');
    } finally {
      setSnippetBusy(false);
    }
  };

  const removeSnippet = async (id: string) => {
    setSnippetError('');
    try {
      await api.switchManager.deleteSnippet(id);
      setSnippets((current) => current.filter((entry) => entry.id !== id));
    } catch (cause) {
      setSnippetError(cause instanceof Error ? cause.message : 'The snippet could not be removed.');
    }
  };

  /** Copy a snippet so it can be pasted into the focused pane. */
  const copySnippet = async (snippet: CommandSnippet) => {
    try {
      await navigator.clipboard.writeText(snippet.commands);
      setCopied(snippet.id);
      window.setTimeout(() => setCopied(''), 1500);
    } catch {
      setSnippetError('The clipboard was refused by the browser. Select the commands and copy them by hand.');
    }
  };

  /** A switch card: open it as one more tab on this page. */
  const openSwitch = async (deviceId: string) => {
    setOpening(deviceId);
    setError('');
    /** One tab per switch: a second press goes to the tab that is already there. */
    const existing = switches.find((entry) => entry.deviceId === deviceId);
    const open = terminal.sessions.find((session) => session.deviceId === deviceId && session.status === 'open');
    if (existing && open) {
      const pane = terminal.panes.find((entry) => entry.sessionId === open.id);
      if (pane) {
        terminal.activate(pane.id);
        setOpening('');
        return;
      }
    }
    const pane = await terminal.openSwitchSession(deviceId, { silent: true });
    setOpening('');
    if (pane) revealTab(pane);
    else setError(terminal.error);
  };

  const openLocal = async (shell: 'powershell' | 'cmd') => {
    setOpening(shell);
    setError('');
    const pane = await terminal.openLocalSession(shell);
    setOpening('');
    if (pane) revealTab(pane);
    else setError(terminal.error);
  };

  const switches = useMemo(() => groups.flatMap((group) => group.switches), [groups]);

  /**
   * The tabs are the provider's panes, so a session opened from a switch page is already a tab
   * here — the terminal is one workspace, not a panel that appears over whatever page is open.
   */
  const tabs: Tab[] = useMemo(
    () => terminal.panes.map((pane) => ({ paneId: pane.id, sessionId: pane.sessionId })),
    [terminal.panes],
  );
  /**
   * The first tab is the workspace's own dashboard.
   *
   * Reported requirement: the Terminal page opens on a dashboard inside the terminal, as its first
   * tab, and a switch opens as a new tab beside it. So the strip always has the home tab, the switch
   * tabs follow, and the screen under the strip is whichever one is active. `null` here means the
   * home tab is the one in front.
   */
  const [showHome, setShowHome] = useState(true);
  const activeTab = showHome
    ? null
    : (tabs.find((tab) => tab.paneId === terminal.activePaneId) ?? tabs[tabs.length - 1] ?? null);
  const activeSession = activeTab ? terminal.sessions.find((session) => session.id === activeTab.sessionId) : undefined;

  /** Selecting a switch (or a shell) brings its tab forward; the home tab comes back with one press. */
  const revealTab = (paneId: string) => {
    setShowHome(false);
    terminal.activate(paneId);
  };

  return (
    <div className="flex flex-col gap-3">
      {/* ---------------------------------------------------------------- hero */}
      <section className="relative overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-70"
          style={{
            background:
              'radial-gradient(1200px 320px at 8% -10%, color-mix(in srgb, var(--primary) 22%, transparent), transparent 60%), radial-gradient(900px 260px at 100% 0%, color-mix(in srgb, #22d3ee 18%, transparent), transparent 60%)',
          }}
        />
        <div className="relative grid gap-4 p-5 lg:grid-cols-[1.1fr_1fr] lg:items-center">
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2.5">
              <div className="grid size-11 place-items-center rounded-xl bg-gradient-to-br from-cyan-400 to-teal-600 text-lg font-extrabold text-slate-950 shadow-md">
                H
              </div>
              <div>
                <p className="text-sm font-bold tracking-wide">
                  HYPER<span className="text-cyan-400">FAMILY</span>
                </p>
                <p className="text-[10px] tracking-[0.18em] text-muted-foreground">INFRASTRUCTURE TERMINAL</p>
              </div>
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight">Every switch, one terminal</h1>
              <p className="mt-1 max-w-md text-[11.5px] leading-relaxed text-muted-foreground">
                Pick a switch below and it opens as a tab on this page: an SSH session with the credentials already
                stored for it, or telnet where the device only speaks telnet. PowerShell and Command Prompt are on this
                host, under the same screen.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="outline" onClick={() => void openLocal('powershell')} disabled={opening === 'powershell'}>
                {opening === 'powershell' ? <IconLoader2 className="size-4 animate-spin" /> : <IconDeviceDesktop className="size-4" />}
                PowerShell
              </Button>
              <Button size="sm" variant="outline" onClick={() => void openLocal('cmd')} disabled={opening === 'cmd'}>
                {opening === 'cmd' ? <IconLoader2 className="size-4 animate-spin" /> : <IconDeviceDesktop className="size-4" />}
                Command Prompt
              </Button>
              <Badge variant="outline" className="text-[10px]">{switches.length} switches</Badge>
              <Badge variant="outline" className="text-[10px]">{tabs.length} tabs</Badge>
            </div>
            {error && (
              <p className="flex items-start gap-1.5 rounded border border-warning/40 bg-warning/10 px-2 py-1 text-[10px] text-warning">
                <IconAlertTriangle className="mt-0.5 size-3 shrink-0" /> {error}
              </p>
            )}
          </div>

          {/* The picture: a terminal window, drawn rather than fetched, so it is sharp at any size. */}
          <TerminalIllustration />
        </div>
      </section>

      {/* ------------------------------------------------------ the switch cards */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5">
              <IconServer className="size-4 text-primary" /> Switches by branch
            </CardTitle>
            <CardDescription>Press a switch to open it in a new tab. Nothing is typed here and no password is stored in the browser.</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 pt-0">
          {loading ? (
            <p className="text-[11px] text-muted-foreground">Loading switches…</p>
          ) : groups.length === 0 ? (
            <p className="rounded border border-dashed border-border px-2 py-6 text-center text-[11px] text-muted-foreground">
              No switch is registered yet. Register one in the device inventory first.
            </p>
          ) : (
            groups.map((group) => (
              <div key={group.branchId} className="flex flex-col gap-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{group.branchName}</p>
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {group.switches.map((entry) => {
                    const isOpen = terminal.sessions.some(
                      (session) => session.deviceId === entry.deviceId && session.status === 'open',
                    );
                    return (
                      <button
                        key={entry.deviceId}
                        type="button"
                        onClick={() => void openSwitch(entry.deviceId)}
                        title={entry.hasCredentials ? `Open ${entry.name} in a new tab` : 'This switch has no stored credentials yet'}
                        className={cn(
                          'group flex flex-col gap-1 rounded-xl border px-3 py-2 text-left transition-colors',
                          isOpen
                            ? 'border-primary/50 bg-primary/5'
                            : 'border-border bg-card hover:border-primary/40 hover:bg-accent/40',
                        )}
                      >
                        <span className="flex w-full items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <IconTerminal2 className="size-3.5 shrink-0 text-primary" />
                            <span className="truncate text-[11.5px] font-medium">{entry.name}</span>
                          </span>
                          {opening === entry.deviceId ? (
                            <IconLoader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
                          ) : isOpen ? (
                            <Badge variant="outline" className="shrink-0 border-primary/40 text-[9px] text-primary">open</Badge>
                          ) : (
                            <IconPlus className="size-3.5 shrink-0 text-muted-foreground group-hover:text-primary" />
                          )}
                        </span>
                        <span className="flex w-full items-center gap-1.5 truncate font-mono text-[10px] text-muted-foreground">
                          {entry.ipAddress || 'no address'}
                          <span className="text-muted-foreground/50">·</span>
                          {entry.protocol.toUpperCase()}
                          <span className="text-muted-foreground/50">·</span>
                          {entry.model || entry.vendorLabel || 'IOS-XE'}
                        </span>
                        {!entry.hasCredentials && (
                          <span className="text-[9.5px] text-warning">no credentials stored — press the gear on Switch Manager</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* ------------------------------------------------------------- the terminal */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5">
              <IconTerminal2 className="size-4 text-primary" /> Terminal
            </CardTitle>
            <CardDescription>
              The first tab is this workspace's dashboard; every switch you open becomes a tab beside it. The terminal
              lives on this page and nowhere else.
            </CardDescription>
          </div>
          <div className="flex items-center gap-1">
            <select
              value={theme}
              onChange={(event) => setTheme(event.target.value as TerminalTheme)}
              className="h-6 rounded border border-border bg-input px-1 text-[10px]"
              aria-label="Terminal theme"
            >
              {TERMINAL_THEMES.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="Decrease font size"
              className="rounded px-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={() => setFontSize((value) => Math.max(9, value - 1))}
            >
              A-
            </button>
            <span className="w-5 text-center text-[10px] text-muted-foreground">{fontSize}</span>
            <button
              type="button"
              aria-label="Increase font size"
              className="rounded px-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={() => setFontSize((value) => Math.min(22, value + 1))}
            >
              A+
            </button>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 pt-0">
          {/* The tab strip: the home tab first, then one tab per open session. */}
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setShowHome(true)}
              className={cn(
                'flex items-center gap-1 rounded-t-md border-b-2 px-2 py-1 text-[11px]',
                showHome
                  ? 'border-primary bg-primary/10 text-foreground'
                  : 'border-transparent text-muted-foreground hover:bg-accent',
              )}
            >
              <IconLayoutDashboard className="size-3 shrink-0" />
              Home
            </button>
            {tabs.map((tab) => {
                const session = terminal.sessions.find((entry) => entry.id === tab.sessionId);
                if (!session) return null;
                const active = tab.paneId === terminal.activePaneId;
                return (
                  <div
                    key={tab.paneId}
                    className={cn(
                      'group flex items-center gap-1 rounded-t-md border-b-2 px-2 py-1 text-[11px]',
                      active
                        ? 'border-primary bg-primary/10 text-foreground'
                        : 'border-transparent text-muted-foreground hover:bg-accent',
                    )}
                  >
                    <IconCircleDot
                      className={cn('size-3 shrink-0', session.status === 'open' ? 'text-success' : 'text-warning')}
                    />
                    <button type="button" className="max-w-[180px] truncate" onClick={() => terminal.activate(tab.paneId)}>
                      {session.title}
                    </button>
                    <button
                      type="button"
                      aria-label={`Close ${session.title}`}
                      className="rounded p-0.5 opacity-60 hover:bg-error/20 hover:text-error hover:opacity-100"
                      onClick={() => void terminal.closeSession(session.id)}
                    >
                      <IconX className="size-3" />
                    </button>
                  </div>
              );
            })}
          </div>

          {showHome ? (
            <TerminalHome
              switches={switches.length}
              tabs={tabs.length}
              groups={groups}
              onOpen={(deviceId) => void openSwitch(deviceId)}
              onShell={(shell) => void openLocal(shell)}
              opening={opening}
              error={error}
            />
          ) : activeSession ? (
            <>
              <p className="truncate text-[10px] text-muted-foreground">
                {activeSession.deviceName ? `${activeSession.deviceName} · ${activeSession.branchName} · ` : ''}
                {sessionSubtitle(activeSession)} · opened {new Date(activeSession.openedAt).toLocaleTimeString()}
              </p>
              {/**
                * A flex column with a height, not a plain box.
                *
                * `TerminalPane` is `flex-1` — it fills a flex parent. Wrapped in a plain `div` with a
                * height it filled nothing, so xterm's holder (absolutely positioned inside it) had a
                * height of zero: the tab opened on a blank strip that could not be clicked into.
                */}
              <div className="flex h-[min(62vh,560px)] min-h-[320px] flex-col">
                <TerminalPane
                  key={activeTab?.paneId}
                  session={activeSession}
                  active
                  theme={theme}
                  fontSize={fontSize}
                  reconnectToken={terminal.reconnectToken[activeSession.id] ?? 0}
                  onFocus={() => activeTab && terminal.activate(activeTab.paneId)}
                  onClose={() => void terminal.closeSession(activeSession.id)}
                />
              </div>
            </>
          ) : (
            <div className="grid h-56 place-items-center rounded-lg border border-dashed border-border bg-secondary/20">
              <div className="flex flex-col items-center gap-1.5 text-center">
                <IconTerminal2 className="size-7 text-muted-foreground/70" />
                <p className="text-[11px] text-muted-foreground">
                  A terminal appears here as soon as a tab is open.
                </p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ------------------------------------------------------------- snippets */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5">
              <IconBookmark className="size-4 text-primary" /> Snippets
            </CardTitle>
            <CardDescription>
              Commands kept for reuse, shared by every switch and every session, written over as many lines as the change
              needs. A snippet is never run by itself: copy it and paste it into the pane that is in front of you, where
              you can still read the answer.
            </CardDescription>
          </div>
          <Badge variant="secondary">{snippets.length}</Badge>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 pt-0">
          {snippets.length > 0 ? (
            <div className="flex flex-col divide-y divide-border/60 rounded border border-border">
              {snippets.map((snippet) => (
                <div key={snippet.id} className="flex items-start justify-between gap-2 px-2 py-1.5">
                  <div className="min-w-0">
                    <p className="truncate text-[11px] font-medium">{snippet.name}</p>
                    {/* A snippet is shown as the lines it is, not flattened into one. */}
                    <pre className="mt-0.5 max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-muted-foreground">
                      {snippet.commands}
                    </pre>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Badge variant="outline" className="text-[9px]">
                      {snippet.commands.split(/\r?\n/).filter(Boolean).length} lines
                    </Badge>
                    <Button size="xs" variant="ghost" className="h-6 px-1 text-[10px]" onClick={() => void copySnippet(snippet)}>
                      {copied === snippet.id ? 'Copied' : 'Copy'}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="h-6 px-1 text-[10px] text-error"
                      onClick={() => void removeSnippet(snippet.id)}
                    >
                      <IconTrash className="size-3" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="rounded border border-dashed border-border px-2 py-3 text-center text-[11px] text-muted-foreground">
              No snippets yet. Save a command you type often — it becomes available on this page for every switch.
            </p>
          )}
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-end gap-1">
              <div className="flex min-w-40 flex-1 flex-col gap-1">
                <Label className="text-[10px]">Name</Label>
                <Input
                  value={snippetName}
                  onChange={(event) => setSnippetName(event.target.value)}
                  className="h-7 text-[11px]"
                  placeholder="Port audit"
                />
              </div>
              <Button
                size="xs"
                variant="outline"
                className="h-7"
                disabled={snippetBusy || !snippetName.trim() || !snippetBody.trim()}
                onClick={() => void saveSnippet()}
              >
                {snippetBusy ? <IconLoader2 className="size-3.5 animate-spin" /> : null} Save snippet
              </Button>
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-[10px]">Commands — one per line, as many as you need</Label>
              <textarea
                value={snippetBody}
                onChange={(event) => setSnippetBody(event.target.value)}
                rows={5}
                spellCheck={false}
                placeholder={'configure terminal\ninterface Gi0/7\n description Front door\n end'}
                className="min-h-24 w-full resize-y rounded-md border border-border bg-input px-2 py-1.5 font-mono text-[11px] leading-relaxed outline-none focus:border-primary/60"
              />
              <p className="text-[10px] text-muted-foreground">
                Cisco IOS-XE. {snippetBody.split(/\r?\n/).filter((line) => line.trim()).length} line
                {snippetBody.split(/\r?\n/).filter((line) => line.trim()).length === 1 ? '' : 's'}.
              </p>
            </div>
          </div>
          {snippetError && (
            <p className="flex items-start gap-1.5 text-[10px] text-error">
              <IconAlertTriangle className="mt-0.5 size-3 shrink-0" /> {snippetError}
            </p>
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

/**
 * The picture at the top: a terminal window.
 *
 * Drawn, not fetched. An illustration is decoration, and decoration that has to be loaded is the
 * first thing to disappear on a machine with no internet — this is four rectangles and a few lines
 * of text, and it is the same shape on every screen.
 */
function TerminalIllustration() {
  return (
    <div className="relative mx-auto w-full max-w-md">
      <div className="overflow-hidden rounded-xl border border-border/80 bg-[#0b1120] shadow-2xl">
        {/* The window chrome. */}
        <div className="flex items-center gap-1.5 border-b border-white/10 bg-white/5 px-2.5 py-1.5">
          <span className="size-2 rounded-full bg-[#f87171]" />
          <span className="size-2 rounded-full bg-[#fbbf24]" />
          <span className="size-2 rounded-full bg-[#34d399]" />
          <span className="ml-2 truncate font-mono text-[9px] text-slate-400">core-sw-1 — ssh</span>
        </div>
        <div className="flex flex-col gap-0.5 px-3 py-2.5 font-mono text-[9.5px] leading-relaxed">
          <p className="text-slate-500"># logging in over SSH</p>
          <p className="text-slate-300">
            core-sw-1<span className="text-cyan-400">#</span> show interfaces status
          </p>
          <p className="text-slate-400">Port      Status       Vlan   Duplex Speed</p>
          <p className="text-emerald-400">Gi0/1     connected    10     a-full a-1000</p>
          <p className="text-emerald-400">Gi0/2     connected    20     a-full a-1000</p>
          <p className="text-slate-500">Gi0/3     notconnect   30       auto   auto</p>
          <p className="text-slate-300">
            core-sw-1<span className="text-cyan-400">#</span>
            <span className="ml-0.5 inline-block h-2.5 w-1.5 animate-pulse bg-cyan-400 align-middle" />
          </p>
        </div>
      </div>
      {/* A soft glow under the window, so it reads as the front-most object on the page. */}
      <div
        aria-hidden
        className="pointer-events-none absolute -inset-x-6 -bottom-4 h-10 rounded-full bg-cyan-400/20 blur-2xl"
      />
    </div>
  );
}

/**
 * The first tab: a dashboard inside the terminal.
 *
 * Reported requirement: the Terminal page opens on a dashboard of its own, as the first tab, and a
 * switch becomes a new tab beside it. It is deliberately made of the same material as the terminal
 * — the same dark window, the same monospace — so it reads as a tab of the terminal rather than a
 * second page that happens to be above one.
 */
function TerminalHome({
  groups,
  switches,
  tabs,
  onOpen,
  onShell,
  opening,
  error,
}: {
  groups: { branchId: string; branchName: string; switches: ManagedSwitch[] }[];
  switches: number;
  tabs: number;
  onOpen: (deviceId: string) => void;
  onShell: (shell: 'powershell' | 'cmd') => void;
  opening: string;
  error: string;
}) {
  const reachable = groups.reduce((count, group) => count + group.switches.filter((entry) => entry.hasCredentials).length, 0);
  const [vendor, setVendor] = useState<{ id: string; label: string } | null>(null);
  useEffect(() => {
    void api.switchManager.vendor().then(setVendor).catch(() => setVendor(null));
  }, []);

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-[#0b1120]">
      {/* The chrome, so the dashboard sits *inside* a terminal window like everything else here. */}
      <div className="flex items-center gap-1.5 border-b border-white/10 bg-white/5 px-2.5 py-1.5">
        <span className="size-2 rounded-full bg-[#f87171]" />
        <span className="size-2 rounded-full bg-[#fbbf24]" />
        <span className="size-2 rounded-full bg-[#34d399]" />
        <span className="ml-2 font-mono text-[9.5px] text-slate-400">terminal — workspace</span>
      </div>

      <div className="flex flex-col gap-3 p-3 text-slate-200">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <HomeStat label="Switches" value={String(switches)} hint="in the inventory" />
          <HomeStat label="Reachable" value={String(reachable)} hint="with credentials stored" tone={reachable === switches ? 'good' : 'warn'} />
          <HomeStat label="Open tabs" value={String(tabs)} hint="sessions running" />
          <HomeStat label="Vendor" value={vendor?.label ?? 'Cisco IOS-XE'} hint="the one this product speaks" />
        </div>

        <div className="grid gap-2 lg:grid-cols-2">
          <div className="rounded-md border border-white/10 bg-white/[0.03] p-2.5">
            <p className="mb-1.5 flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <IconServer className="size-3.5 text-cyan-400" /> Open a switch
            </p>
            <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
              {groups.flatMap((group) =>
                group.switches.map((entry) => (
                  <button
                    key={entry.deviceId}
                    type="button"
                    onClick={() => onOpen(entry.deviceId)}
                    className="group flex items-center justify-between gap-2 rounded border border-white/5 bg-white/[0.02] px-2 py-1 text-left font-mono text-[10.5px] hover:border-cyan-400/40 hover:bg-cyan-400/10"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="text-slate-500">{group.branchName}</span>
                      <span className="truncate text-slate-200">{entry.name}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-slate-500">
                      {entry.ipAddress || 'no address'}
                      {opening === entry.deviceId ? (
                        <IconLoader2 className="size-3 animate-spin" />
                      ) : (
                        <IconArrowRight className="size-3 group-hover:text-cyan-300" />
                      )}
                    </span>
                  </button>
                )),
              )}
              {groups.length === 0 && (
                <p className="px-1 py-2 text-[10.5px] text-slate-500">No switch is registered yet.</p>
              )}
            </div>
          </div>

          <div className="rounded-md border border-white/10 bg-white/[0.03] p-2.5">
            <p className="mb-1.5 flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <IconPlugConnected className="size-3.5 text-cyan-400" /> This host
            </p>
            <div className="flex flex-col gap-1">
              <button
                type="button"
                onClick={() => onShell('powershell')}
                className="flex items-center gap-1.5 rounded border border-white/5 bg-white/[0.02] px-2 py-1 text-left font-mono text-[10.5px] hover:border-cyan-400/40 hover:bg-cyan-400/10"
              >
                <IconDeviceDesktop className="size-3 text-cyan-300" /> PowerShell
                {opening === 'powershell' && <IconLoader2 className="ml-auto size-3 animate-spin" />}
              </button>
              <button
                type="button"
                onClick={() => onShell('cmd')}
                className="flex items-center gap-1.5 rounded border border-white/5 bg-white/[0.02] px-2 py-1 text-left font-mono text-[10.5px] hover:border-cyan-400/40 hover:bg-cyan-400/10"
              >
                <IconDeviceDesktop className="size-3 text-cyan-300" /> Command Prompt
                {opening === 'cmd' && <IconLoader2 className="ml-auto size-3 animate-spin" />}
              </button>
              <p className="mt-1 flex items-start gap-1.5 text-[9.5px] leading-relaxed text-slate-500">
                <IconClock className="mt-0.5 size-3 shrink-0" />
                A shell is on this machine, through a pseudo-terminal. On a Windows install it is on unless the operator
                turns it off.
              </p>
            </div>
          </div>
        </div>

        {error && <p className="rounded border border-amber-400/30 bg-amber-400/10 px-2 py-1 font-mono text-[10px] text-amber-300">{error}</p>}

        <p className="font-mono text-[10px] text-slate-500">
          core-sw-1<span className="text-cyan-400">#</span> pick a switch above — it opens in a tab beside this one
          <span className="ml-0.5 inline-block h-2.5 w-1.5 animate-pulse bg-cyan-400 align-middle" />
        </p>
      </div>
    </div>
  );
}

/** One figure on the home tab. */
function HomeStat({ label, value, hint, tone }: { label: string; value: string; hint: string; tone?: 'good' | 'warn' }) {
  return (
    <div className="rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-1.5">
      <p className="font-mono text-[9.5px] uppercase tracking-wider text-slate-500">{label}</p>
      <p
        className={cn(
          'font-mono text-lg font-semibold leading-tight',
          tone === 'good' ? 'text-emerald-400' : tone === 'warn' ? 'text-amber-300' : 'text-slate-100',
        )}
      >
        {value}
      </p>
      <p className="truncate text-[9.5px] text-slate-500">{hint}</p>
    </div>
  );
}

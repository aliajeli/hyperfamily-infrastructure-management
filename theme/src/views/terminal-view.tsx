import { useEffect, useMemo, useState } from 'react';
import {
  IconAlertTriangle,
  IconArrowRight,
  IconBookmark,
  IconCircleDot,
  IconDeviceDesktop,
  IconLayoutDashboard,
  IconLoader2,
  IconPencil,
  IconPlus,
  IconSearch,
  IconServer,
  IconTerminal2,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type CommandSnippet, type ManagedSwitch } from '@/lib/api';
import { useConsole } from '@/state/use-console';
import { useTerminal, sessionSubtitle } from '@/state/terminal-provider';
import { TerminalPane, TERMINAL_THEMES, type TerminalTheme } from '@/components/terminal/terminal-pane';
import { cn } from '@/lib/utils';
import { PageTabs } from '@/components/layout/page-frame';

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
type SnippetDraft = { id:string; name:string; body:string; applyToAll:boolean; deviceIds:string[] };
type SnippetSwitch = { deviceId:string; name:string; branchName:string };

export function TerminalView() {
  const { navigate } = useConsole();
  const terminal = useTerminal();

  const [groups, setGroups] = useState<{ branchId: string; branchName: string; switches: ManagedSwitch[] }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState('');
  /** The switch whose tab is a hand-typed telnet login, so the tab can say so. */
  const [manualFor, setManualFor] = useState('');
  const [theme, setTheme] = useState<TerminalTheme>('midnight');
  const [fontSize, setFontSize] = useState(13);
  /** The snippet drawer beside an open terminal. */
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [newTabOpen, setNewTabOpen] = useState(false);

  /**
   * Snippets can be global or assigned to a selected set of switches. The terminal drawer
   * displays only snippets valid for the active switch; the Workspace list shows all snippets
   * so their assignments can be reviewed and edited.
   */
  const [snippets, setSnippets] = useState<CommandSnippet[]>([]);
  const [snippetError, setSnippetError] = useState('');
  const [snippetBusy, setSnippetBusy] = useState(false);
  /** `null` closed, `''` a new snippet, an id for the one being edited. */
  const [editing, setEditing] = useState<SnippetDraft | null>(null);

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

  useEffect(() => {
    if (!newTabOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setNewTabOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [newTabOpen]);

  const saveSnippet = async () => {
    if (!editing || !editing.name.trim() || !editing.body.trim()) return;
    setSnippetBusy(true);
    setSnippetError('');
    try {
      if (editing.id) {
        const saved = await api.switchManager.updateSnippet(editing.id, {
          name: editing.name.trim(),
          commands: editing.body.trim(),
          applyToAll: editing.applyToAll,
          deviceIds: editing.deviceIds,
        });
        setSnippets((current) => current.map((entry) => (entry.id === saved.id ? saved : entry)));
      } else {
        await api.switchManager.createSnippet({
          name: editing.name.trim(),
          commands: editing.body.trim(),
          description: 'Saved from the Terminal page',
          applyToAll: editing.applyToAll,
          deviceIds: editing.deviceIds,
        });
        loadSnippets();
      }
      setEditing(null);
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
      if (editing?.id === id) setEditing(null);
    } catch (cause) {
      setSnippetError(cause instanceof Error ? cause.message : 'The snippet could not be removed.');
    }
  };

  /**
   * A switch card, pressed: one tab per switch, opening in front of the page.
   *
   * Reported requirement: pressing a switch opens a new tab on this page and connects to it. A
   * second press goes to the tab that is already there rather than opening the session twice.
   */
  const openSwitch = async (deviceId: string, manual = false) => {
    setOpening(deviceId);
    setError('');
    const open = manual
      ? undefined
      : terminal.sessions.find((session) => session.deviceId === deviceId && session.status === 'open');
    if (open) {
      const pane = terminal.panes.find((entry) => entry.sessionId === open.id);
      if (pane) {
        revealTab(pane.id);
        setOpening('');
        return;
      }
    }
    const pane = await terminal.openSwitchSession(deviceId, { silent: true, ...(manual ? { manual: true } : {}) });
    setOpening('');
    if (pane) {
      revealTab(pane);
      return;
    }
    setError(terminal.error);
    /**
     * Telnet: a failed automatic login is a tab, not a message.
     *
     * Reported requirement: when the connection is telnet the terminal page opens, and if the
     * automatic login fails the manual login has to be available. So the failed attempt is
     * replaced by a hand-typed session on the same switch — the screen where the username and
     * password can be typed — rather than leaving the operator with a red line and nothing to type
     * into. Nothing is claimed about why the login failed: the console's own words are the error.
     */
    const target = switches.find((entry) => entry.deviceId === deviceId);
    if (!manual && target?.protocol === 'telnet') {
      const manualPane = await terminal.openSwitchSession(deviceId, { silent: true, manual: true });
      if (manualPane) {
        revealTab(manualPane);
        setError('');
        setManualFor(deviceId);
        return;
      }
    }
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
   * The first tab is the workspace's own page.
   *
   * Reported requirement: the whole Terminal page is a tab strip — the first tab holds the card and
   * the workspace, every switch opens as a tab beside it, and each of those tabs shows that switch's
   * terminal with a collapsible snippet drawer on its right.
   */
  const [showHome, setShowHome] = useState(true);
  const activeTab = showHome
    ? null
    : (tabs.find((tab) => tab.paneId === terminal.activePaneId) ?? tabs[tabs.length - 1] ?? null);
  const activeSession = activeTab ? terminal.sessions.find((session) => session.id === activeTab.sessionId) : undefined;

  // If the final terminal is closed by its pane's own X button, return directly
  // to Workspace. Otherwise the view can remain on a now non-existent tab until reload.
  useEffect(() => {
    if (tabs.length === 0 && !showHome) setShowHome(true);
  }, [tabs.length, showHome]);

  /** Selecting a switch (or a shell) brings its tab forward; the first tab comes back with one press. */
  const revealTab = (paneId: string) => {
    setShowHome(false);
    terminal.activate(paneId);
  };

  const closeTerminalSession = (sessionId:string) => {
    if (terminal.panes.filter(pane=>pane.sessionId!==sessionId).length===0) setShowHome(true);
    void terminal.closeSession(sessionId);
  };

  const switchTargets:SnippetSwitch[] = groups.flatMap(group=>group.switches.map(entry=>({
    deviceId:entry.deviceId,name:entry.name,branchName:group.branchName,
  })));
  const activeDeviceId = activeSession?.kind === 'ssh' ? activeSession.deviceId : null;
  const availableSnippets = activeDeviceId
    ? snippets.filter(snippet => snippet.applyToAll || snippet.deviceIds.includes(activeDeviceId))
    : [];

  /** Whether the switch in the tab in front is reached over telnet, so a hand-typed login applies. */
  const telnetDevice =
    switches.find((entry) => entry.deviceId === activeSession?.deviceId)?.protocol === 'telnet';

  const activeSnippetTarget = activeSession?.id ?? '';

  /** Paste a snippet into the terminal in front of the operator. */
  const applySnippet = async (snippet: CommandSnippet) => {
    setSnippetError('');
    try {
      await navigator.clipboard.writeText(snippet.commands);
    } catch {
      // The paste below still works; the clipboard is a convenience, not the mechanism.
    }
    if (!activeSnippetTarget) {
      setSnippetError('Open a switch tab first: a snippet is pasted into the terminal in front of you.');
      return;
    }
    /** One line at a time, as the CLI expects — the same thing a paste does. */
    const lines = snippet.commands.split(/\r?\n/).filter((line) => line.trim());
    for (const line of lines) terminal.send(activeSnippetTarget, `${line.trim()}\r`);
  };

  return (
    <div className="flex flex-col gap-2">
      {/* The page is the tab strip; the card below is whatever tab is in front. */}
      <PageTabs><div className="flex w-full min-w-0 items-center gap-2">
        <div role="tablist" aria-label="Terminal workspace tabs" className="flex min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto overflow-y-hidden whitespace-nowrap rounded-lg border border-border bg-secondary/50 p-1">
        <button
          type="button"
          onClick={() => setShowHome(true)}
          aria-current={showHome ? 'page' : undefined}
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-2 text-xs font-medium transition-colors',
            showHome
              ? 'bg-card text-foreground shadow-sm'
              : 'text-muted-foreground hover:bg-accent hover:text-foreground',
          )}
        >
          <IconLayoutDashboard className="size-3.5 shrink-0" />
          Workspace
        </button>
        {tabs.map((tab) => {
          const session = terminal.sessions.find((entry) => entry.id === tab.sessionId);
          if (!session) return null;
          const tabTitle = session.kind === 'ssh'
            ? (session.deviceName || session.title)
            : session.shell === 'powershell' ? 'PowerShell' : 'Command Prompt';
          const active = !showHome && tab.paneId === terminal.activePaneId;
          return (
            <div
              key={tab.paneId}
              className={cn(
                'group inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                active
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              <IconCircleDot
                className={cn('size-3 shrink-0', session.status === 'open' ? 'text-success' : 'text-warning')}
              />
              <button
                type="button"
                aria-current={active ? 'page' : undefined}
                aria-label={`Switch to terminal session ${tabTitle}`}
                className="max-w-[180px] truncate"
                onClick={() => revealTab(tab.paneId)}
              >
                {tabTitle}
              </button>
              <button
                type="button"
                aria-label={`Close ${tabTitle}`}
                className="grid size-7 place-items-center rounded opacity-60 hover:bg-error/20 hover:text-error hover:opacity-100"
                onClick={() => closeTerminalSession(session.id)}
              >
                <IconX className="size-3" />
              </button>
            </div>
          );
        })}
        </div>
        <button
          type="button"
          onClick={() => setNewTabOpen(true)}
          title="Open a new terminal tab"
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-border bg-card px-3 py-2 text-xs font-semibold text-foreground shadow-sm hover:bg-accent"
        >
          <IconPlus className="size-3.5" /> New Tab
        </button>
      </div></PageTabs>

      {newTabOpen && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4"
          role="presentation"
          onMouseDown={() => setNewTabOpen(false)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="terminal-new-tab-title"
            className="flex max-h-[min(82vh,760px)] w-[min(94vw,680px)] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
              <div className="flex items-center gap-2">
                <div className="grid size-9 place-items-center rounded-lg bg-primary/10 text-primary"><IconTerminal2 className="size-5" /></div>
                <div><h2 id="terminal-new-tab-title" className="text-sm font-semibold">Open a new terminal tab</h2><p className="text-[10px] text-muted-foreground">Choose a switch or a local shell.</p></div>
              </div>
              <button type="button" aria-label="Close dialog" onClick={() => setNewTabOpen(false)} className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><IconX className="size-4" /></button>
            </header>
            <div className="space-y-3 overflow-y-auto p-4">
              <div>
                <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Local terminals</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button type="button" disabled={opening === 'powershell'} onClick={() => { setNewTabOpen(false); void openLocal('powershell'); }} className="flex items-center gap-3 rounded-lg border border-border p-3 text-left transition-colors hover:border-primary/40 hover:bg-primary/5 disabled:opacity-50">
                    <IconDeviceDesktop className="size-5 text-primary" /><span className="min-w-0"><b className="block text-xs">PowerShell</b><span className="text-[10px] text-muted-foreground">Windows PowerShell session</span></span>
                  </button>
                  <button type="button" disabled={opening === 'cmd'} onClick={() => { setNewTabOpen(false); void openLocal('cmd'); }} className="flex items-center gap-3 rounded-lg border border-border p-3 text-left transition-colors hover:border-primary/40 hover:bg-primary/5 disabled:opacity-50">
                    <IconDeviceDesktop className="size-5 text-primary" /><span className="min-w-0"><b className="block text-xs">Command Prompt</b><span className="text-[10px] text-muted-foreground">Windows CMD session</span></span>
                  </button>
                </div>
              </div>
              <div>
                <div className="mb-2 flex items-center justify-between gap-2"><p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Managed switches</p><Badge variant="secondary">{switches.length} switches</Badge></div>
                {loading ? <p className="py-5 text-center text-xs text-muted-foreground">Loading switch inventory…</p> : groups.length === 0 ? <p className="rounded-lg border border-dashed border-border p-5 text-center text-xs text-muted-foreground">No managed switches are available.</p> : (
                  <div className="space-y-3">
                    {groups.map((group) => (
                      <div key={group.branchId} className="overflow-hidden rounded-lg border border-border/70">
                        <div className="border-b border-border/70 bg-secondary/30 px-3 py-2 text-xs font-semibold">{group.branchName}<span className="ml-2 text-[10px] font-normal text-muted-foreground">{group.switches.length} switches</span></div>
                        <div className="grid gap-1 p-2 sm:grid-cols-2">
                          {group.switches.map((entry) => (
                            <button key={entry.deviceId} type="button" disabled={Boolean(opening)} onClick={() => { setNewTabOpen(false); void openSwitch(entry.deviceId); }} className="flex min-w-0 items-center gap-2 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-accent disabled:opacity-50">
                              <IconServer className="size-4 shrink-0 text-primary" />
                              <span className="min-w-0 flex-1"><b className="block truncate text-xs">{entry.name}</b><span className="block truncate text-[10px] text-muted-foreground">{entry.ipAddress || entry.model || 'Managed switch'}</span></span>
                              <IconPlus className="size-3.5 shrink-0 text-muted-foreground" />
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <footer className="flex justify-end border-t border-border px-4 py-2.5"><Button size="sm" variant="outline" onClick={() => setNewTabOpen(false)}>Cancel</Button></footer>
          </section>
        </div>
      )}

      {showHome ? (
        <WorkspaceTab
          groups={groups}
          loading={loading}
          switches={switches.length}
          tabs={tabs.length}
          onOpen={(deviceId) => void openSwitch(deviceId)}
          isOpen={(deviceId) => terminal.sessions.some((entry) => entry.deviceId === deviceId && entry.status === 'open')}
          onShell={(shell) => void openLocal(shell)}
          onSnippets={() => setEditing({ id: '', name: '', body: '', applyToAll: true, deviceIds: [] })}
          onEditSnippet={(snippet) => setEditing({ id: snippet.id, name: snippet.name, body: snippet.commands, applyToAll: snippet.applyToAll, deviceIds: snippet.deviceIds })}
          onDeleteSnippet={(id) => void removeSnippet(id)}
          onTheme={(value) => setTheme(value)}
          onFontSize={setFontSize}
          theme={theme}
          fontSize={fontSize}
          snippets={snippets}
          snippetsError={snippetError}
          opening={opening}
          error={error}
          navigate={navigate}
        />
      ) : activeSession ? (
        <div className="flex min-h-0 flex-col gap-1 lg:flex-row">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="truncate text-[10px] text-muted-foreground">
                {activeSession.deviceName ? `${activeSession.deviceName} · ${activeSession.branchName} · ` : ''}
                {sessionSubtitle(activeSession)} · opened {new Date(activeSession.openedAt).toLocaleTimeString()}
              </p>
              {/**
                * The hand-typed login, offered on the tab itself.
                *
                * Reported requirement: for a telnet switch the terminal page opens, and if the
                * automatic login fails the manual login must be available. It is reachable here at
                * any time for a telnet device — a second attempt at the stored account is not a way
                * out of a wrong one — and it is announced when the automatic login is what failed.
                */}
              {telnetDevice && activeSession.deviceId && (
                <Button
                  size="xs"
                  variant="outline"
                  className="h-5 text-[10px]"
                  disabled={opening === activeSession.deviceId}
                  onClick={() => activeSession.deviceId && void openSwitch(activeSession.deviceId, true)}
                  title="Open this switch with nothing stored and type the username and password here"
                >
                  {opening === activeSession.deviceId ? <IconLoader2 className="size-3 animate-spin" /> : <IconTerminal2 className="size-3" />}
                  Log in by hand
                </Button>
              )}
              {manualFor && manualFor === activeSession.deviceId && (
                <span className="rounded bg-warning/10 px-1.5 py-0.5 text-[10px] text-warning">
                  The automatic login did not get in. Type the username, the password and <span className="font-mono">en</span> on this screen.
                </span>
              )}
            </div>
            {/**
              * A flex column with a height, not a plain box.
              *
              * `TerminalPane` is `flex-1` — it fills a flex parent. Wrapped in a plain `div` with a
              * height it filled nothing, so xterm's holder (absolutely positioned inside it) had a
              * height of zero: the tab opened on a blank strip that could not be clicked into.
              */}
            <div className="flex h-[min(66vh,620px)] min-h-[320px] flex-col">
              <TerminalPane
                key={activeTab?.paneId}
                session={activeSession}
                active
                theme={theme}
                fontSize={fontSize}
                reconnectToken={terminal.reconnectToken[activeSession.id] ?? 0}
                onFocus={() => activeTab && terminal.activate(activeTab.paneId)}
                onClose={() => activeSession && closeTerminalSession(activeSession.id)}
              />
            </div>
          </div>

          {/* The drawer: the snippets, beside the terminal, applied to it with one press. */}
          <div
            className={cn(
              'flex shrink-0 flex-col border-border transition-[width] duration-150',
              drawerOpen ? 'w-full border-t pt-1 lg:w-64 lg:border-l lg:border-t-0 lg:pl-1' : 'w-9 items-center',
            )}
          >
            <button
              type="button"
              onClick={() => setDrawerOpen((value) => !value)}
              title={drawerOpen ? 'Hide snippets' : 'Show snippets'}
              aria-expanded={drawerOpen}
              className="flex min-h-9 items-center gap-1 self-start rounded px-1.5 py-1 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <IconBookmark className="size-3.5 text-primary" />
              {drawerOpen && <span>Snippets</span>}
              {drawerOpen && <IconArrowRight className="ml-auto size-3" />}
            </button>
            {drawerOpen && (
              <div className="flex flex-col gap-1.5 pt-1">
                <p className="text-[10px] leading-relaxed text-muted-foreground">
                  Press a snippet to paste its lines into this terminal.
                </p>
                <SnippetList
                  snippets={availableSnippets}
                  onApply={(snippet) => void applySnippet(snippet)}
                  onEdit={(snippet) => setEditing({ id: snippet.id, name: snippet.name, body: snippet.commands, applyToAll: snippet.applyToAll, deviceIds: snippet.deviceIds })}
                  onDelete={(id) => void removeSnippet(id)}
                  compact
                />
                <Button size="xs" variant="outline" className="h-6 text-[10px]" onClick={() => setEditing({ id: '', name: '', body: '', applyToAll: true, deviceIds: [] })}>
                  <IconPlus className="size-3" /> New snippet
                </Button>
                {snippetError && (
                  <p className="text-[10px] text-error">{snippetError}</p>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="grid h-56 place-items-center rounded-lg border border-dashed border-border bg-secondary/20">
          <p className="text-[11px] text-muted-foreground">This tab is no longer open.</p>
        </div>
      )}

      {editing && (
        <SnippetEditor
          draft={editing}
          busy={snippetBusy}
          error={snippetError}
          switchTargets={switchTargets}
          onChange={setEditing}
          onCancel={() => setEditing(null)}
          onSave={() => void saveSnippet()}
        />
      )}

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
 * The first tab: the workspace card, then the switches by branch.
 *
 * Reported requirement: *in the first tab put the card that is on the page now, below it "Terminal —
 * Workspace", and every switch listed by branch like the "Open a switch" part.* It is built from the
 * same material as the terminal — the dark window, the monospace — so the page reads as one thing,
 * and pressing a switch opens it as a tab beside this one.
 */
function WorkspaceTab({
  groups,
  loading,
  switches,
  tabs,
  snippets,
  snippetsError,
  opening,
  error,
  theme,
  fontSize,
  onOpen,
  isOpen,
  onShell,
  onSnippets,
  onEditSnippet,
  onDeleteSnippet,
  onTheme,
  onFontSize,
  navigate,
}: {
  groups: { branchId: string; branchName: string; switches: ManagedSwitch[] }[];
  loading: boolean;
  switches: number;
  tabs: number;
  snippets: CommandSnippet[];
  snippetsError: string;
  opening: string;
  error: string;
  theme: TerminalTheme;
  fontSize: number;
  onOpen: (deviceId: string) => void;
  /** Whether a tab for this switch is already open, so the card can say so. */
  isOpen: (deviceId: string) => boolean;
  onShell: (shell: 'powershell' | 'cmd') => void;
  onSnippets: () => void;
  onEditSnippet: (snippet: CommandSnippet) => void;
  onDeleteSnippet: (id: string) => void;
  onTheme: (theme: TerminalTheme) => void;
  onFontSize: (size: number) => void;
  navigate: (route: never) => void;
}) {
  const reachable = groups.reduce((count, group) => count + group.switches.filter((entry) => entry.hasCredentials).length, 0);
  const [vendor, setVendor] = useState<{ id: string; label: string } | null>(null);
  const [switchQuery, setSwitchQuery] = useState('');
  const visibleGroups = useMemo(() => {
    const needle = switchQuery.trim().toLowerCase();
    if (!needle) return groups;
    return groups
      .map((group) => ({
        ...group,
        switches: group.switches.filter((entry) =>
          [entry.name, entry.ipAddress, entry.model, entry.vendorLabel, group.branchName]
            .join(' ')
            .toLowerCase()
            .includes(needle),
        ),
      }))
      .filter((group) => group.switches.length > 0);
  }, [groups, switchQuery]);
  useEffect(() => {
    void api.switchManager.vendor().then(setVendor).catch(() => setVendor(null));
  }, []);

  return (
    <div className="flex flex-col gap-2">
      {/* The card that was the top of this page: the workspace's own figures and ways in. */}
      <section className="relative overflow-hidden rounded-xl border border-border bg-card shadow-sm">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-70"
          style={{
            background:
              'radial-gradient(1200px 320px at 8% -10%, color-mix(in srgb, var(--primary) 22%, transparent), transparent 60%), radial-gradient(900px 260px at 100% 0%, color-mix(in srgb, #22d3ee 18%, transparent), transparent 60%)',
          }}
        />
        <div className="relative grid gap-4 p-4 lg:grid-cols-[1.1fr_1fr] lg:items-center">
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center gap-2.5">
              <div className="grid size-10 place-items-center rounded-xl bg-gradient-to-br from-cyan-400 to-teal-600 text-base font-extrabold text-slate-950 shadow-md">
                H
              </div>
              <div>
                <p className="text-sm font-bold tracking-wide">
                  HYPER<span className="text-cyan-400">FAMILY</span>
                </p>
                <p className="text-[10px] tracking-[0.18em] text-muted-foreground">INFRASTRUCTURE TERMINAL</p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              <WorkspaceStat label="Switches" value={String(switches)} hint="in the inventory" />
              <WorkspaceStat label="Reachable" value={String(reachable)} hint="credentials stored" tone={reachable === switches ? 'good' : 'warn'} />
              <WorkspaceStat label="Open tabs" value={String(tabs)} hint="sessions running" />
              <WorkspaceStat label="Vendor" value={vendor?.label ?? 'Cisco IOS-XE'} hint="every device here" />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="outline" onClick={() => onShell('powershell')} disabled={opening === 'powershell'}>
                {opening === 'powershell' ? <IconLoader2 className="size-4 animate-spin" /> : <IconDeviceDesktop className="size-4" />}
                PowerShell
              </Button>
              <Button size="sm" variant="outline" onClick={() => onShell('cmd')} disabled={opening === 'cmd'}>
                {opening === 'cmd' ? <IconLoader2 className="size-4 animate-spin" /> : <IconDeviceDesktop className="size-4" />}
                Command Prompt
              </Button>
              <Button size="sm" variant="ghost" onClick={onSnippets}>
                <IconBookmark className="size-4" /> New snippet
              </Button>
              <select
                value={theme}
                onChange={(event) => onTheme(event.target.value as TerminalTheme)}
                className="h-7 rounded border border-border bg-input px-1 text-[10px]"
                aria-label="Terminal theme"
              >
                {TERMINAL_THEMES.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label}
                  </option>
                ))}
              </select>
              <span className="flex items-center gap-0.5 text-[10px] text-muted-foreground">
                <button type="button" aria-label="Decrease font size" className="rounded px-1 hover:bg-accent" onClick={() => onFontSize(Math.max(9, fontSize - 1))}>
                  A-
                </button>
                {fontSize}
                <button type="button" aria-label="Increase font size" className="rounded px-1 hover:bg-accent" onClick={() => onFontSize(Math.min(22, fontSize + 1))}>
                  A+
                </button>
              </span>
            </div>
            {error && (
              <p role="alert" className="flex items-start gap-1.5 rounded border border-warning/40 bg-warning/10 px-2 py-1 text-[10px] text-warning">
                <IconAlertTriangle className="mt-0.5 size-3 shrink-0" /> {error}
              </p>
            )}
          </div>

          {/* The picture of the product: a terminal window, drawn rather than fetched. */}
          <TerminalIllustration />
        </div>
      </section>

      {/* Terminal — Workspace: the switches, by branch, as the way into every tab. */}
      <section className="overflow-hidden rounded-xl border border-border bg-[#0b1120]">
        <div className="flex items-center gap-1.5 border-b border-white/10 bg-white/5 px-2.5 py-1.5">
          <span className="size-2 rounded-full bg-[#f87171]" />
          <span className="size-2 rounded-full bg-[#fbbf24]" />
          <span className="size-2 rounded-full bg-[#34d399]" />
          <span className="ml-2 font-mono text-[9.5px] text-slate-400">terminal — workspace</span>
          <span className="ml-auto font-mono text-[9.5px] text-slate-500">{switches} switches · {tabs} tabs</span>
        </div>

        <div className="grid gap-4 p-3 text-slate-200 lg:grid-cols-[minmax(0,1.55fr)_minmax(250px,.85fr)]">
          <div className="flex min-w-0 flex-col gap-3">
            <p className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <IconServer className="size-3.5 text-cyan-400" /> Switches by branch
            </p>
            {!loading && groups.length > 0 && (
              <label className="relative block max-w-md">
                <IconSearch className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="search"
                  value={switchQuery}
                  onChange={(event) => setSwitchQuery(event.target.value)}
                  placeholder="Filter switches by name, branch, IP or model…"
                  aria-label="Filter terminal switch list"
                  className="h-9 w-full rounded-md border border-white/10 bg-white/5 pl-7 pr-3 font-mono text-[10px] text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-400/50 focus:ring-2 focus:ring-cyan-400/20"
                />
              </label>
            )}
            {loading ? (
              <p className="font-mono text-[10.5px] text-slate-500">Loading switches…</p>
            ) : groups.length === 0 ? (
              <p className="font-mono text-[10.5px] text-slate-500">No switch is registered yet. Register one in the device inventory first.</p>
            ) : visibleGroups.length === 0 ? (
              <p className="font-mono text-[10.5px] text-slate-500">No switches match this filter.</p>
            ) : visibleGroups.map((group) => (
              <div key={group.branchId} className="flex flex-col gap-1.5">
                <p className="font-mono text-[9.5px] uppercase tracking-wider text-slate-500">{group.branchName}</p>
                <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
                  {group.switches.map((entry) => {
                    const open = isOpen(entry.deviceId);
                    return (
                      <button
                        key={entry.deviceId}
                        type="button"
                        onClick={() => onOpen(entry.deviceId)}
                        disabled={opening === entry.deviceId}
                        aria-busy={opening === entry.deviceId}
                        title={entry.hasCredentials ? `Open ${entry.name} in a new tab` : 'No credentials stored for this switch yet'}
                        className={cn(
                          'group flex flex-col gap-0.5 rounded border px-2 py-1.5 text-left font-mono text-[10.5px] transition-colors',
                          open ? 'border-cyan-400/40 bg-cyan-400/10' : 'border-white/5 bg-white/[0.02] hover:border-cyan-400/40 hover:bg-cyan-400/10',
                        )}
                      >
                        <span className="flex w-full items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <IconTerminal2 className="size-3 shrink-0 text-cyan-300" />
                            <span className="truncate text-slate-100">{entry.name}</span>
                          </span>
                          {opening === entry.deviceId ? <IconLoader2 className="size-3 shrink-0 animate-spin text-slate-400" /> :
                            open ? <span className="shrink-0 text-[9px] text-cyan-300">open</span> :
                            <IconArrowRight className="size-3 shrink-0 text-slate-500 group-hover:text-cyan-300" />}
                        </span>
                        <span className="flex w-full items-center gap-1.5 truncate text-[9.5px] text-slate-500">
                          {entry.ipAddress || 'no address'} · {entry.protocol.toUpperCase()} · {entry.model || entry.vendorLabel || 'IOS-XE'}
                        </span>
                        {!entry.hasCredentials && <span className="text-[9px] text-amber-300">no credentials — press the gear on Switch Manager</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-1.5 border-t border-white/10 pt-2">
              <p className="mr-1 font-mono text-[9.5px] text-slate-500">Local shell</p>
              <Button size="xs" variant="outline" onClick={() => onShell('powershell')} disabled={opening === 'powershell'}>
                <IconDeviceDesktop className="size-3" /> PowerShell
              </Button>
              <Button size="xs" variant="outline" onClick={() => onShell('cmd')} disabled={opening === 'cmd'}>
                <IconDeviceDesktop className="size-3" /> Command Prompt
              </Button>
            </div>
          </div>

          <aside className="flex min-w-0 flex-col gap-2 border-t border-white/10 pt-3 lg:border-l lg:border-t-0 lg:pl-3 lg:pt-0">
            <div className="flex items-center gap-1.5">
              <p className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                <IconBookmark className="size-3.5 text-cyan-400" /> Snippets
              </p>
              <Button size="xs" variant="outline" className="ml-auto h-6 text-[9.5px]" onClick={onSnippets}>
                <IconPlus className="size-3" /> New
              </Button>
            </div>
            <p className="font-mono text-[9.5px] leading-relaxed text-slate-500">
              Assign a snippet to all switches or select one or more targets. Use the edit icon to change its assignment.
            </p>
            <SnippetList snippets={snippets} onApply={onEditSnippet} onEdit={onEditSnippet} onDelete={onDeleteSnippet} dark />
            {snippetsError && <p className="font-mono text-[9.5px] text-amber-300">{snippetsError}</p>}
          </aside>
        </div>
      </section>

      <p className="text-[10px] text-muted-foreground">
        The terminal lives on this page and nowhere else. See{' '}
        <button type="button" className="underline" onClick={() => navigate({ page: 'SwitchManager' } as never)}>
          Switch Manager
        </button>{' '}
        for per-switch settings.
      </p>
    </div>
  );
}

/**
 * The snippets, by name.
 *
 * Reported requirement: *after a snippet is saved only its name is shown in the list, with edit and
 * delete.* The body is behind the editor — a name is what an operator recognises, and a column of
 * command tables was not something they asked to read on this page.
 */
function SnippetList({
  snippets,
  onApply,
  onEdit,
  onDelete,
  compact = false,
  dark = false,
}: {
  snippets: CommandSnippet[];
  onApply: (snippet: CommandSnippet) => void;
  onEdit: (snippet: CommandSnippet) => void;
  onDelete: (id: string) => void;
  compact?: boolean;
  dark?: boolean;
}) {
  if (snippets.length === 0) {
    return (
      <p className={cn('text-[10px]', dark ? 'font-mono text-slate-500' : 'text-muted-foreground')}>
        No snippet yet. Save a command you type often — it is then available on every switch tab.
      </p>
    );
  }
  return (
    <div className={cn("flex flex-col gap-0.5", compact && "max-h-[45vh] overflow-y-auto pr-1")}>
      {snippets.map((snippet) => (
        <div
          key={snippet.id}
          className={cn(
            'group flex items-center gap-1 rounded border px-1.5 py-1 text-[10.5px]',
            dark ? 'border-white/5 bg-white/[0.02] text-slate-200' : 'border-transparent hover:border-border hover:bg-accent/40',
            compact && 'text-[10px]',
          )}
        >
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left"
            title={compact ? 'Paste this snippet into the terminal' : 'Edit this snippet'}
            onClick={() => (compact ? onApply(snippet) : onEdit(snippet))}
          >
            {snippet.name}
          </button>
          <button
            type="button"
            aria-label={`Edit ${snippet.name}`}
            title="Edit"
            className={cn('rounded p-0.5', dark ? 'text-slate-400 hover:bg-white/10 hover:text-slate-100' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}
            onClick={() => onEdit(snippet)}
          >
            <IconPencil className="size-3" />
          </button>
          <button
            type="button"
            aria-label={`Delete ${snippet.name}`}
            title="Delete"
            className="rounded p-0.5 text-muted-foreground hover:bg-error/20 hover:text-error"
            onClick={() => onDelete(snippet.id)}
          >
            <IconTrash className="size-3" />
          </button>
        </div>
      ))}
    </div>
  );
}

/** The editor: a name and the commands, over as many lines as the change needs. */
function SnippetEditor({
  draft,
  busy,
  error,
  switchTargets,
  onChange,
  onCancel,
  onSave,
}: {
  draft: SnippetDraft;
  busy: boolean;
  error: string;
  switchTargets: SnippetSwitch[];
  onChange: (draft: SnippetDraft) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  // Escape and a click on the dimmed backdrop dismiss the editor, the same
  // contract the rest of the dialogs in the product keep.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="snippet-editor-title"
      onMouseDown={onCancel}
    >
      <div className="w-[min(94vw,560px)] rounded-xl border border-border bg-card p-4 shadow-lg" onMouseDown={(event) => event.stopPropagation()}>
        <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
          <IconBookmark className="size-4 text-primary" />
          <span id="snippet-editor-title">{draft.id ? 'Edit snippet' : 'New snippet'}</span>
        </p>
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-col gap-1">
            <Label htmlFor="snippet-name" className="text-[10px]">Name</Label>
            <Input
              id="snippet-name"
              value={draft.name}
              onChange={(event) => onChange({ ...draft, name: event.target.value })}
              className="h-7 text-[11px]"
              placeholder="Port audit"
              autoFocus
            />
          </div>
          <div className="rounded-md border border-border/70 bg-secondary/30 p-2">
            <Label className="mb-1.5 block text-[10px]">Apply this snippet to</Label>
            <label className="flex cursor-pointer items-center gap-2 text-[11px]">
              <input
                type="checkbox"
                checked={draft.applyToAll}
                onChange={(event) => onChange({ ...draft, applyToAll:event.target.checked })}
                className="size-3.5 accent-primary"
              />
              <span className="font-medium">All switches</span>
            </label>
            {!draft.applyToAll && (
              <div className="mt-2 max-h-36 space-y-1 overflow-y-auto border-t border-border/60 pt-2">
                {switchTargets.map((target) => (
                  <label key={target.deviceId} className="flex cursor-pointer items-center gap-2 text-[10px]">
                    <input
                      type="checkbox"
                      checked={draft.deviceIds.includes(target.deviceId)}
                      onChange={(event) => onChange({
                        ...draft,
                        deviceIds:event.target.checked
                          ? [...draft.deviceIds,target.deviceId]
                          : draft.deviceIds.filter(id=>id!==target.deviceId),
                      })}
                      className="size-3.5 accent-primary"
                    />
                    <span className="min-w-0 flex-1 truncate">{target.name}</span>
                    <span className="truncate text-muted-foreground">{target.branchName}</span>
                  </label>
                ))}
                {switchTargets.length===0 && <p className="text-[10px] text-muted-foreground">No switches are registered.</p>}
              </div>
            )}
            <p className="mt-1.5 text-[9px] text-muted-foreground">
              {draft.applyToAll ? 'This snippet will be available on every registered and future switch.' : `${draft.deviceIds.length} switch(es) selected.`}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="snippet-commands" className="text-[10px]">Commands — one per line, as many as you need</Label>
            <textarea
              id="snippet-commands"
              value={draft.body}
              onChange={(event) => onChange({ ...draft, body: event.target.value })}
              rows={6}
              spellCheck={false}
              placeholder={'configure terminal\ninterface Gi0/7\n description Front door\n end'}
              className="min-h-28 w-full resize-y rounded-md border border-border bg-input px-2 py-1.5 font-mono text-[11px] leading-relaxed outline-none focus:border-primary/60"
            />
            <p className="text-[10px] text-muted-foreground">
              Cisco IOS-XE · {draft.body.split(/\r?\n/).filter((line) => line.trim()).length} line
              {draft.body.split(/\r?\n/).filter((line) => line.trim()).length === 1 ? '' : 's'}
            </p>
          </div>
          {error && <p role="alert" className="text-[10px] text-error">{error}</p>}
          <div className="flex justify-end gap-1">
            <Button size="sm" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button size="sm" onClick={onSave} disabled={busy || !draft.name.trim() || !draft.body.trim() || (!draft.applyToAll && draft.deviceIds.length===0)}>
              {busy ? <IconLoader2 className="size-4 animate-spin" /> : null} {draft.id ? 'Save changes' : 'Save snippet'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One figure on the workspace card. */
function WorkspaceStat({ label, value, hint, tone }: { label: string; value: string; hint: string; tone?: 'good' | 'warn' }) {
  return (
    <div className="rounded-md border border-border/70 bg-secondary/30 px-2 py-1">
      <p className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p
        className={cn(
          'truncate font-mono text-sm font-semibold leading-tight',
          tone === 'good' ? 'text-success' : tone === 'warn' ? 'text-warning' : 'text-foreground',
        )}
      >
        {value}
      </p>
      <p className="truncate text-[9px] text-muted-foreground">{hint}</p>
    </div>
  );
}

/**
 * The picture on the workspace card: a terminal window.
 *
 * Drawn, not fetched. An illustration is decoration, and decoration that has to be loaded is the
 * first thing to disappear on a machine with no internet — this is four rectangles and a few lines
 * of text, and it is the same shape on every screen.
 */
function TerminalIllustration() {
  return (
    <div className="relative mx-auto w-full max-w-md">
      <div className="overflow-hidden rounded-xl border border-border/80 bg-[#0b1120] shadow-2xl">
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
      <div
        aria-hidden
        className="pointer-events-none absolute -inset-x-6 -bottom-4 h-10 rounded-full bg-cyan-400/20 blur-2xl"
      />
    </div>
  );
}

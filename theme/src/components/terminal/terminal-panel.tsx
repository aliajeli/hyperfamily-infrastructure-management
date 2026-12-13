import { useEffect, useMemo, useState } from 'react';
import {
  IconArrowAutofitHeight,
  IconColumns2,
  IconLayoutRows,
  IconMaximize,
  IconMinimize,
  IconPlus,
  IconSquare,
  IconTerminal2,
  IconX,
} from '@tabler/icons-react';
import { useTerminal } from '@/state/terminal-provider';
import { useConsole } from '@/state/use-console';
import { cn } from '@/lib/utils';
import { TerminalPane, TERMINAL_THEMES, type TerminalTheme } from './terminal-pane';

/**
 * The terminal panel.
 *
 * Tabs are sessions; a pane shows one session. Splitting shows two sessions at
 * once, which is why the pane layout is separate from the tab list: closing a pane
 * does not have to end a session, and a session can be re-shown from its tab.
 */

const MIN_HEIGHT = 220;

export function TerminalPanel() {
  const terminal = useTerminal();
  const [theme, setTheme] = useState<TerminalTheme>('midnight');
  const [fontSize, setFontSize] = useState(13);
  const [height, setHeight] = useState(360);

  const visiblePanes = useMemo(() => {
    if (terminal.layout === 'single') {
      const active = terminal.panes.find((pane) => pane.id === terminal.activePaneId) ?? terminal.panes[0];
      return active ? [active] : [];
    }
    return terminal.panes.slice(-2);
  }, [terminal.layout, terminal.panes, terminal.activePaneId]);

  useEffect(() => {
    if (!terminal.open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && terminal.fullscreen) terminal.setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [terminal]);

  if (!terminal.open) return null;

  const sessionOf = (id: string) => terminal.sessions.find((session) => session.id === id);

  return (
    <section
      className={cn(
        'z-30 flex flex-col border-t border-border bg-background/95 backdrop-blur',
        terminal.fullscreen ? 'fixed inset-0 z-50' : 'relative',
      )}
      style={terminal.fullscreen ? undefined : { height }}
      aria-label="Terminal"
    >
      {/* Drag handle for the panel height. */}
      {!terminal.fullscreen && (
        <div
          className="absolute -top-1 left-0 right-0 h-2 cursor-row-resize"
          role="separator"
          aria-orientation="horizontal"
          onMouseDown={(event) => {
            const startY = event.clientY;
            const startHeight = height;
            const move = (moveEvent: MouseEvent) => {
              const next = Math.max(MIN_HEIGHT, Math.min(window.innerHeight - 160, startHeight + (startY - moveEvent.clientY)));
              setHeight(next);
            };
            const up = () => {
              window.removeEventListener('mousemove', move);
              window.removeEventListener('mouseup', up);
            };
            window.addEventListener('mousemove', move);
            window.addEventListener('mouseup', up);
          }}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-2 py-1">
        <div className="flex min-w-0 items-center gap-1">
          <IconTerminal2 className="size-3.5 shrink-0 text-primary" />
          <span className="mr-1 hidden text-[11px] font-semibold sm:inline">Terminal</span>
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
            {terminal.panes.map((pane) => {
              const session = sessionOf(pane.sessionId);
              if (!session) return null;
              const active = pane.id === terminal.activePaneId;
              return (
                <div
                  key={pane.id}
                  className={cn(
                    'group flex shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-[11px]',
                    active ? 'border-primary/50 bg-primary/10 text-foreground' : 'border-transparent text-muted-foreground hover:bg-accent',
                  )}
                >
                  <button type="button" className="max-w-[160px] truncate" onClick={() => terminal.activate(pane.id)}>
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
        </div>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            title="Local shell"
            className="flex items-center gap-1 rounded px-1.5 py-1 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
            disabled={terminal.busy}
            onClick={() => void terminal.openLocalSession(navigator.userAgent.includes('Win') ? 'powershell' : 'bash')}
          >
            <IconPlus className="size-3.5" /> Shell
          </button>
          <span className="mx-1 h-4 w-px bg-border" />
          <button
            type="button"
            title="Single pane"
            aria-label="Single pane"
            className={cn('rounded p-1 hover:bg-accent', terminal.layout === 'single' ? 'text-primary' : 'text-muted-foreground')}
            onClick={() => terminal.setLayout('single')}
          >
            <IconSquare className="size-3.5" />
          </button>
          <button
            type="button"
            title="Split vertically"
            aria-label="Split vertically"
            className={cn('rounded p-1 hover:bg-accent', terminal.layout === 'vertical' ? 'text-primary' : 'text-muted-foreground')}
            onClick={() => terminal.setLayout('vertical')}
          >
            <IconColumns2 className="size-3.5" />
          </button>
          <button
            type="button"
            title="Split horizontally"
            aria-label="Split horizontally"
            className={cn('rounded p-1 hover:bg-accent', terminal.layout === 'horizontal' ? 'text-primary' : 'text-muted-foreground')}
            onClick={() => terminal.setLayout('horizontal')}
          >
            <IconLayoutRows className="size-3.5" />
          </button>
          <span className="mx-1 h-4 w-px bg-border" />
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
          <div className="flex items-center gap-0.5">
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
          <button
            type="button"
            title={terminal.fullscreen ? 'Exit full screen' : 'Full screen'}
            aria-label={terminal.fullscreen ? 'Exit full screen' : 'Full screen'}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => terminal.setFullscreen(!terminal.fullscreen)}
          >
            {terminal.fullscreen ? <IconMinimize className="size-3.5" /> : <IconMaximize className="size-3.5" />}
          </button>
          <button
            type="button"
            title="Hide terminal"
            aria-label="Hide terminal"
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={terminal.hide}
          >
            <IconArrowAutofitHeight className="size-3.5" />
          </button>
        </div>
      </div>

      {terminal.error && (
        <div className="border-b border-error/30 bg-error/10 px-3 py-1 text-[11px] text-error">{terminal.error}</div>
      )}

      <div className={cn('flex min-h-0 flex-1 gap-1 p-1', terminal.layout === 'horizontal' ? 'flex-col' : 'flex-row')}>
        {visiblePanes.length === 0 && (
          <div className="flex flex-1 items-center justify-center text-[11px] text-muted-foreground">
            No session open. Open a terminal from a switch, or start a local shell.
          </div>
        )}
        {visiblePanes.map((pane) => {
          const session = sessionOf(pane.sessionId);
          if (!session) return null;
          return (
            <TerminalPane
              key={pane.id}
              session={session}
              active={pane.id === terminal.activePaneId}
              theme={theme}
              fontSize={fontSize}
              reconnectToken={terminal.reconnectToken[session.id] ?? 0}
              onFocus={() => terminal.activate(pane.id)}
              onClose={() => void terminal.closeSession(session.id)}
            />
          );
        })}
      </div>
    </section>
  );
}

/** A status bar entry that reopens the panel. */
/**
 * A notice that sessions are still running, on pages that have no terminal.
 *
 * Reported requirement: the terminal is shown on the Terminal page and nowhere else. This is not a
 * terminal — it is the way back to the one that is: pressing it navigates to that page with the
 * session still open, instead of unfolding a panel over whatever the operator is looking at.
 */
export function TerminalLauncher() {
  const terminal = useTerminal();
  const { navigate, route } = useConsole();
  if (route.page === 'Terminal' || terminal.panes.length === 0) return null;
  return (
    <div className="fixed bottom-4 left-4 z-40">
      <button
        type="button"
        onClick={() => {
          terminal.hide();
          navigate({ page: 'Terminal' });
        }}
        className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs shadow-lg hover:border-primary/50"
      >
        <IconTerminal2 className="size-4 text-primary" />
        {terminal.panes.length} terminal session{terminal.panes.length === 1 ? '' : 's'} running — open the Terminal page
      </button>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  IconAlertTriangle,
  IconLoader2,
  IconPlugConnected,
  IconRefresh,
  IconSend,
  IconTerminal2,
  IconX,
} from '@tabler/icons-react';
import { api, type TerminalRead, type TerminalSession } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { paintNow } from './mini-terminal-dialog';
import { cn } from '@/lib/utils';

/**
 * The switch's own terminal, as a sidebar on the right of the switch page.
 *
 * Reported requirement, in the operator's words:
 *
 *   - clicking a switch in Switch Manager opens a session to that switch, shown as a terminal
 *     page in a sidebar from the right — **closed by default**, open and closed with one click;
 *   - every command sent to the switch goes through *that* session;
 *   - every command and every answer is printed there;
 *   - a command can be sent by hand from inside that terminal.
 *
 * The session itself belongs to the page (it is opened when the page opens and closed when the
 * page is left); this component is its screen. Because the session is one, everything else on the
 * page that talks to the switch — the read pop-up, a port change, the counters collection — runs
 * on it too, and its commands echo into this transcript as they are sent.
 *
 * A watching session takes no keystrokes (the console may be mid-read), so hand-typed lines go
 * through the deliberate one-line door the backend exposes (`typeLine`): one whole command at a
 * time, echoed onto the transcript before the device answers it.
 */

/** Where the switch's own prompt is, read off the stream the same way the read pop-up reads it. */
const PROMPT_PRIVILEGED = /^[\w.\-]*(?:\([^)]*\))?#$/;
const PROMPT_USER = /^[\w.\-]*(?:\([^)]*\))?>$/;

export type SwitchTerminalSidebarProps = {
  /** Whether the sidebar is on screen. Closed by default; one click either way. */
  open: boolean;
  onToggle: () => void;
  /** The session this sidebar is the screen of; null while it is being opened, or when it failed. */
  session: TerminalSession | null;
  /** Why there is no session: opening it failed. Empty while it is still being opened. */
  error: string;
  /** False when nothing is stored to log in with — a session cannot be opened at all. */
  canCreate: boolean;
  /** Open a fresh session (also the recovery when the current one has ended). */
  onRetry: () => void;
  /** Open the connection pop-up, for the "no stored password" case. */
  onSetConnection?: () => void;
  deviceName: string;
  address: string;
  /** A read finished over this session: the page behind reloads and says what arrived. */
  onReadFinished: (result: TerminalRead) => void;
};

export function SwitchTerminalSidebar({
  open,
  onToggle,
  session,
  error,
  canCreate,
  onRetry,
  onSetConnection,
  deviceName,
  address,
  onReadFinished,
}: SwitchTerminalSidebarProps) {
  const holder = useRef<HTMLDivElement | null>(null);
  const terminal = useRef<XTerm | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const socket = useRef<WebSocket | null>(null);
  /** Lines written before the screen existed, flushed in order once it does. */
  const pending = useRef<string[]>([]);

  const [screen, setScreen] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [promptMode, setPromptMode] = useState<'unknown' | 'enabled' | 'user'>('unknown');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [reading, setReading] = useState(false);

  /**
   * Write to the screen — or hold the text until there is one.
   *
   * The session can start producing lines (the login, `en`) a moment before the screen has been
   * created; they are queued and flushed in order, and bounded so a screen that never appears
   * cannot grow the queue without limit.
   */
  const write = useCallback((text: string) => {
    const term = terminal.current;
    if (term) {
      term.write(text);
      paintNow(term);
      return;
    }
    pending.current.push(text);
    if (pending.current.length > 4000) pending.current = pending.current.slice(-2000);
  }, []);

  /* The screen and its socket: created when the sidebar opens, released when it closes. */
  useEffect(() => {
    if (!open || !session) return;
    let disposed = false;
    let frame = 0;
    let term: XTerm | null = null;
    let fitAddon: FitAddon | null = null;
    setScreen('connecting');
    setPromptMode('unknown');

    /** Try until the fixed panel has laid the holder out; give up only when it closes. */
    const create = (attempt: number) => {
      if (disposed) return;
      const element = holder.current;
      if (element && element.isConnected && element.clientWidth > 0) {
        term = new XTerm({
          cursorBlink: false,
          fontSize: 12,
          fontFamily: "'JetBrains Mono', 'Cascadia Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
          scrollback: 6000,
          allowProposedApi: true,
          /** `\n` starts a new line at the left edge — a wrapped answer still starts at the margin. */
          convertEol: true,
          disableStdin: true,
          theme: { background: '#0b1120', foreground: '#e8eef7', cursor: '#e8eef7', selectionBackground: '#38bdf855' },
        });
        fitAddon = new FitAddon();
        term.loadAddon(fitAddon);
        term.open(element);
        try {
          fitAddon.fit();
        } catch {
          /* measured by the resize observer a moment later */
        }
        terminal.current = term;
        fit.current = fitAddon;
        /** Anything written while the screen did not exist goes on it now, in order. */
        const buffered = pending.current.join('');
        pending.current = [];
        if (buffered) {
          term.write(buffered);
          paintNow(term);
        }
        attach(term);
        return;
      }
      if (attempt < 60) frame = window.requestAnimationFrame(() => create(attempt + 1));
    };

    /** Attach this screen to the session: the replay first, then every line as it happens. */
    const attach = (term: XTerm) => {
      const ws = new WebSocket(api.terminal.socketUrl(session.id));
      socket.current = ws;
      ws.onopen = () => {
        if (disposed) return;
        setScreen('open');
        try {
          fit.current?.fit();
        } catch {
          /* fitted by the resize observer */
        }
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        paintNow(term);
      };
      ws.onmessage = (event) => {
        let message: { type?: string; data?: string; message?: string; replay?: boolean; reason?: string };
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (message.type === 'data' && typeof message.data === 'string') {
          /**
           * The prompt, read off the stream.
           *
           * Only the last line is judged, so a `#` inside a table can never be mistaken for a
           * prompt: `switch#` means commands run, `switch>` means they would be refused.
           */
          const plain = message.data.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
          const lastLine = plain.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop() ?? '';
          if (PROMPT_PRIVILEGED.test(lastLine)) setPromptMode('enabled');
          else if (PROMPT_USER.test(lastLine)) setPromptMode('user');
          if (message.replay) {
            /** A replay replaces the screen: it is the session's own transcript from the beginning. */
            pending.current = [];
            terminal.current?.reset();
          }
          write(message.data);
        } else if (message.type === 'error' && message.message) {
          write(`\r\n\x1b[31m${message.message}\x1b[0m\r\n`);
        } else if (message.type === 'exit') {
          setScreen('closed');
          write(`\r\n\x1b[90m[session closed${message.reason ? `: ${message.reason}` : ''}]\x1b[0m\r\n`);
        }
      };
      ws.onerror = () => {
        if (!disposed) setScreen('closed');
      };
      ws.onclose = () => {
        if (!disposed) setScreen('closed');
      };
    };

    create(0);
    return () => {
      disposed = true;
      if (frame) window.cancelAnimationFrame(frame);
      socket.current?.close();
      socket.current = null;
      term?.dispose();
      terminal.current = null;
      fit.current = null;
    };
    // The session id is the identity: a new session (a retry) is a new screen on a new socket.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, session?.id, write]);

  /* Keep the screen fitted to the panel, and tell the session the new size. */
  useEffect(() => {
    if (!open || !session) return;
    const observer = new ResizeObserver(() => {
      try {
        fit.current?.fit();
      } catch {
        /* hidden panel: the next open fits it again */
      }
      const ws = socket.current;
      const term = terminal.current;
      if (ws && term && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    });
    if (holder.current) observer.observe(holder.current);
    return () => observer.disconnect();
  }, [open, session]);

  /**
   * Send one hand-typed line — or a pasted block, line by line — over this session.
   *
   * Reported requirement: a command can be sent by hand from inside this terminal. The line is
   * echoed onto the transcript by the backend before the device answers, so the screen shows the
   * command and its answer in order, exactly like every other command this session sends.
   */
  const sendDraft = async () => {
    const text = draft.trim();
    if (!text || !session || sending || screen !== 'open') return;
    setSending(true);
    try {
      const lines = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      for (const line of lines) await api.terminal.typeLine(session.id, line);
      setDraft('');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The command could not be sent.';
      write(`\x1b[31m${message}\x1b[0m\r\n`);
    } finally {
      setSending(false);
    }
  };

  /** `en`, from here, when the switch is sitting at its user prompt. */
  const sendEnable = async () => {
    if (!session) return;
    try {
      await api.terminal.typeLine(session.id, 'en');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The session would not take a command.';
      write(`\x1b[31m${message}\x1b[0m\r\n`);
    }
  };

  /** Read the switch over this session; every command it sends is echoed onto this screen. */
  const runRead = async () => {
    if (!session || reading) return;
    setReading(true);
    write('\x1b[90m[reading the switch over this session…]\x1b[0m\r\n');
    try {
      const result = await api.terminal.readSession(session.id);
      if (result.problem) {
        write(`\x1b[31m${result.problem}\x1b[0m\r\n`);
      } else {
        write(
          `\x1b[32mRead in ${(result.durationMs / 1000).toFixed(1)} s: ${result.interfaces ?? 0} ports, ` +
            `${result.vlans ?? 0} VLANs${result.macEntries !== null ? `, ${result.macEntries} MAC entries` : ''}.\x1b[0m\r\n`,
        );
      }
      onReadFinished(result);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The read failed.';
      write(`\x1b[31m${message}\x1b[0m\r\n`);
    } finally {
      setReading(false);
    }
  };

  const busy = sending || reading;
  const canType = Boolean(session) && screen === 'open' && !busy;

  /* ------------------------------------------------------------------ closed */

  /**
   * The closed state is one slim tab on the right edge — the whole point of "closed by default":
   * the switch page is the switch page until the operator asks for the terminal, and one click
   * either way opens or hides it.
   */
  if (!open) {
    return (
      <button
        type="button"
        onClick={onToggle}
        aria-label="Open the switch terminal"
        title={`Terminal — ${deviceName}`}
        className="fixed right-0 top-1/2 z-40 flex -translate-y-1/2 flex-col items-center gap-2 rounded-l-lg border border-r-0 border-border bg-card px-1.5 py-3 text-muted-foreground shadow-lg transition-colors hover:border-primary/50 hover:text-foreground"
      >
        <IconTerminal2 className="size-4 text-primary" />
        <span className="text-[9px] tracking-wide [writing-mode:vertical-rl]">Terminal</span>
      </button>
    );
  }

  /* ------------------------------------------------------------------- open */

  return (
    <aside
      aria-label={`Terminal — ${deviceName}`}
      className="fixed bottom-0 right-0 top-16 z-40 flex w-full max-w-[480px] flex-col border-l border-border bg-background shadow-2xl"
    >
      {/* ------------------------------------------------------------- header */}
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <IconTerminal2 className="size-4 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold">Terminal — {deviceName}</p>
          <p className="truncate text-[10px] text-muted-foreground">
            {session
              ? `${session.protocol.toUpperCase()} · ${session.host}${session.port ? `:${session.port}` : ''}`
              : address}
          </p>
        </div>
        <span
          className={cn(
            'shrink-0 rounded-full border px-2 py-0.5 text-[10px]',
            screen === 'open'
              ? 'border-success/40 bg-success/10 text-success'
              : screen === 'connecting'
                ? 'border-warning/40 bg-warning/10 text-warning'
                : 'border-border bg-secondary text-muted-foreground',
          )}
        >
          {!session ? (error ? 'failed' : 'opening…') : screen === 'open' ? 'connected' : screen === 'connecting' ? 'connecting…' : 'closed'}
        </span>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            terminal.current?.scrollToBottom();
          }}
          title="Jump to the latest line"
        >
          ↓
        </Button>
        <Button size="iconSm" variant="ghost" onClick={onToggle} aria-label="Close the terminal sidebar">
          <IconX className="size-4" />
        </Button>
      </header>

      {!session ? (
        /* ------------------------------------------- no session (yet) */
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          {error ? (
            <>
              <IconAlertTriangle className="size-6 text-error" />
              <p className="max-w-xs text-[11px] text-error">{error}</p>
              {canCreate && (
                <Button size="sm" variant="outline" onClick={onRetry}>
                  <IconRefresh className="size-4" /> Try again
                </Button>
              )}
            </>
          ) : canCreate ? (
            <>
              <IconLoader2 className="size-5 animate-spin text-primary" />
              <p className="text-[11px] text-muted-foreground">Opening a session to this switch…</p>
            </>
          ) : (
            <>
              <IconAlertTriangle className="size-6 text-warning" />
              <p className="max-w-xs text-[11px] text-muted-foreground">
                This switch has no stored password, so no session can be opened. Type the connection once and the terminal
                works from then on.
              </p>
              {onSetConnection && (
                <Button size="sm" variant="outline" onClick={onSetConnection}>
                  Set the connection
                </Button>
              )}
            </>
          )}
        </div>
      ) : (
        <>
          {/* ------------------------------------------------------- screen */}
          <div className="relative min-h-0 flex-1 overflow-hidden border-b border-border bg-[#0b1120]">
            <div ref={holder} className="absolute inset-0 p-1.5" />
          </div>

          {/* Where the switch is, in one line — and the `en` the user prompt asks for. */}
          <div className="flex items-center gap-1.5 px-3 py-1.5 text-[10px]">
            <span
              className={cn(
                'rounded-full border px-2 py-0.5',
                promptMode === 'enabled'
                  ? 'border-success/40 bg-success/10 text-success'
                  : promptMode === 'user'
                    ? 'border-warning/40 bg-warning/10 text-warning'
                    : 'border-border bg-secondary text-muted-foreground',
              )}
            >
              {screen !== 'open'
                ? 'not connected'
                : promptMode === 'enabled'
                  ? 'privileged prompt (#)'
                  : promptMode === 'user'
                    ? 'user prompt (>)'
                    : 'waiting for the prompt'}
            </span>
            {screen === 'open' && promptMode === 'user' && (
              <Button size="xs" variant="outline" className="h-5 text-[9px]" onClick={() => void sendEnable()}>
                Send en
              </Button>
            )}
            {screen !== 'open' && (
              <Button size="xs" variant="outline" className="h-5 text-[9px]" onClick={onRetry}>
                <IconRefresh className="size-3" /> Reconnect
              </Button>
            )}
            <span className="ml-auto text-muted-foreground">
              {screen === 'open' ? 'type a command below' : 'the session is not connected'}
            </span>
          </div>

          {/* ------------------------------------------------ manual input */}
          <form
            className="flex items-center gap-1.5 border-b border-border px-3 py-2"
            onSubmit={(event) => {
              event.preventDefault();
              void sendDraft();
            }}
          >
            <span className="font-mono text-xs text-primary">&gt;</span>
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={canType ? 'type a command and press Enter…' : 'the terminal is not ready for a command'}
              disabled={!canType}
              aria-label="Command to send to the switch"
              className="h-8 min-w-0 flex-1 rounded border border-border bg-input px-2 font-mono text-xs outline-none focus:border-primary/50"
            />
            <Button size="xs" type="submit" disabled={!canType || !draft.trim()} title="Send this command to the switch">
              {sending ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconSend className="size-3.5" />} Send
            </Button>
          </form>

          {/* ------------------------------------------------------- actions */}
          <div className="flex items-center gap-1.5 px-3 py-2">
            <Button size="xs" variant="outline" onClick={() => void runRead()} disabled={reading || screen !== 'open'}>
              {reading ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconPlugConnected className="size-3.5" />}
              {reading ? 'Reading…' : 'Read device'}
            </Button>
            <span className="text-[10px] text-muted-foreground">
              Commands and answers print on the screen above.
            </span>
          </div>
        </>
      )}

      {/* ------------------------------------------------------------- footer */}
      <p className="mt-auto px-3 pb-2 pt-1 text-[10px] leading-relaxed text-muted-foreground">
        Every command sent to this switch goes through this session and is printed here with the switch&apos;s answer. A
        password is reported as <span className="font-mono">[password sent]</span> rather than echoed: the commands are
        the record, the secret is not.
      </p>
    </aside>
  );
}

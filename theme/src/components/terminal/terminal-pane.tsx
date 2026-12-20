import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconClipboardCopy,
  IconEraser,
  IconDatabaseImport,
  IconLoader2,
  IconSearch,
  IconX,
} from '@tabler/icons-react';
import { api, type TerminalRead, type TerminalSession } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * One terminal pane: an xterm.js view onto a backend session over a websocket.
 *
 * The browser never holds a credential. It opens a session by id, the backend
 * attaches that id to the process it already owns, and the socket is authorised by
 * the session cookie during the upgrade. A dropped socket therefore loses nothing:
 * the process keeps running, the backend keeps the scrollback, and a reconnect
 * replays it.
 */

export type TerminalTheme = 'midnight' | 'carbon' | 'light';

/**
 * When xterm loses visibility it blanks its renderer and reloads the rows from its buffer.
 *
 * That reload happens inside a `requestAnimationFrame`, and React's effect cleanup — which is how
 * the pane unmounts when a tab switches or the pop-up closes — runs *before* the next animation
 * frame. The reload therefore writes the rows into a renderer whose elements are already gone: the
 * buffer is intact, nothing is on screen, and the pane looks broken for ever after the first tab
 * switch. Reported as *the switch terminal shows nothing and nothing can be typed into it*, and as
 * *the mini terminal shows nothing*.
 *
 * Forcing one refresh now paints everything that is in the buffer while the renderer still exists.
 * It is called after every write, which is cheap (xterm coalesces refreshes into one frame) and
 * makes the invariant "what is in the buffer is on the screen" hold without relying on that race.
 */
function paintNow(term: unknown): void {
  const internals = term as {
    refresh?: (start: number, end: number) => void;
    rows?: number;
    _core?: { _renderService?: { refresh?: (start: number, end: number) => void } };
  };
  const renderer = internals?._core?._renderService;
  try {
    if (renderer && typeof renderer.refresh === 'function') renderer.refresh(0, Math.max(1, internals.rows ?? 30));
    else if (typeof internals.refresh === 'function') internals.refresh(0, Math.max(1, internals.rows ?? 30));
  } catch {
    // A refresh that cannot run is not an error the operator has to hear about.
  }
}


const THEMES: Record<TerminalTheme, { label: string; background: string; foreground: string; palette: string[] }> = {
  midnight: {
    label: 'Midnight',
    background: '#0b1120',
    foreground: '#e8eef7',
    palette: ['#0b1120', '#f87171', '#34d399', '#fbbf24', '#60a5fa', '#c084fc', '#22d3ee', '#cbd5e1'],
  },
  carbon: {
    label: 'Carbon',
    background: '#111111',
    foreground: '#e5e5e5',
    palette: ['#111111', '#ff6b6b', '#51cf66', '#ffd43b', '#4dabf7', '#b197fc', '#22b8cf', '#d4d4d4'],
  },
  light: {
    label: 'Paper',
    background: '#f8fafc',
    foreground: '#0f172a',
    palette: ['#0f172a', '#b91c1c', '#15803d', '#b45309', '#1d4ed8', '#7e22ce', '#0e7490', '#334155'],
  },
};

const xtermTheme = (theme: TerminalTheme) => {
  const chosen = THEMES[theme];
  const [black, red, green, yellow, blue, magenta, cyan, white] = chosen.palette;
  return {
    background: chosen.background,
    foreground: chosen.foreground,
    cursor: chosen.foreground,
    selectionBackground: '#38bdf855',
    black, red, green, yellow, blue, magenta, cyan, white,
    brightBlack: '#64748b', brightRed: '#fb7185', brightGreen: '#4ade80', brightYellow: '#facc15',
    brightBlue: '#93c5fd', brightMagenta: '#d8b4fe', brightCyan: '#67e8f9', brightWhite: '#f8fafc',
  };
};

type Props = {
  session: TerminalSession;
  active: boolean;
  theme: TerminalTheme;
  fontSize: number;
  onClose: () => void;
  onFocus: () => void;
  reconnectToken: number;
};

export function TerminalPane({ session, active, theme, fontSize, onClose, onFocus, reconnectToken }: Props) {
  const holder = useRef<HTMLDivElement | null>(null);
  const terminal = useRef<XTerm | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const search = useRef<SearchAddon | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const pendingInput = useRef<string[]>([]);
  const retryCount = useRef(0);
  const [state, setState] = useState<'connecting' | 'open' | 'closed' | 'failed'>(
    session.status === 'open' ? 'connecting' : 'failed',
  );
  const [reason, setReason] = useState(session.closeReason);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  /**
   * A read taken from this very session.
   *
   * Reported requirement: log in by hand, run `enable`, then press a button and have the
   * console collect the switch's data over the session that is already open — the only path
   * that works when the login itself is what the console cannot do. The read runs the normal
   * adapter commands on this channel, so the result is stored exactly like any other read and
   * every page shows it; what is shown here is a summary, so the operator sees it succeeded.
   */
  const [read, setRead] = useState<TerminalRead | null>(null);
  const [readBusy, setReadBusy] = useState(false);
  const [accountSaved, setAccountSaved] = useState('');
  const saveAccount = useCallback(async () => {
    try {
      const saved = await api.terminal.saveLoginAccount(session.id);
      setAccountSaved(saved.username);
    } catch (cause) {
      setAccountSaved(cause instanceof Error ? `not saved: ${cause.message}` : 'not saved');
    }
  }, [session.id]);
  const readSwitch = useCallback(async () => {
    setReadBusy(true);
    setRead(null);
    try {
      const result = await api.terminal.readSession(session.id);
      setRead(result);
    } catch (cause) {
      setRead({
        deviceId: session.deviceId ?? '',
        deviceName: session.deviceName,
        adapter: '',
        adapterLabel: '',
        model: '',
        version: '',
        interfaces: null,
        vlans: null,
        macEntries: null,
        macSourceCommand: '',
        macNote: '',
        portSourceCommand: '',
        portNote: '',
        problem: cause instanceof Error ? cause.message : 'The read failed.',
        privileged: false,
        durationMs: 0,
        addresses: { method: '', observed: 0, matched: 0, message: '' },
      });
    } finally {
      setReadBusy(false);
    }
  }, [session.deviceId, session.deviceName, session.id]);

  const write = useCallback((text: string) => {
    terminal.current?.write(text);
    paintNow(terminal.current);
  }, []);

  /* Create the terminal once; theme and font changes are applied in place so the
     scrollback survives a settings change. */
  useEffect(() => {
    if (!holder.current) return;
    const term = new XTerm({
      cursorBlink: true,
      fontSize,
      fontFamily: "'JetBrains Mono', 'Cascadia Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
      scrollback: 5000,
      allowProposedApi: true,
      theme: xtermTheme(theme),
      convertEol: false,
      macOptionIsMeta: true,
    });
    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.open(holder.current);
    fitAddon.fit();
    terminal.current = term;
    fit.current = fitAddon;
    search.current = searchAddon;
    if (session.status !== 'open' && session.closeReason) {
      term.writeln(`\x1b[31m${session.closeReason}\x1b[0m`);
    }

    const queueInput = (data: string) => {
      const queuedBytes = pendingInput.current.reduce((total, item) => total + item.length, 0);
      if (queuedBytes + data.length <= 64 * 1024) {
        pendingInput.current.push(data);
      } else {
        write('\r\n\x1b[33m[input queue full; wait for the connection]\x1b[0m\r\n');
      }
    };

    const disposable = term.onData((data) => {
      const current = socket.current;
      if (current && current.readyState === WebSocket.OPEN) {
        try {
          current.send(JSON.stringify({ type: 'input', data }));
        } catch {
          // A socket can close between the readyState check and send().
          queueInput(data);
        }
      } else {
        // Preserve keystrokes while CONNECTING, CLOSING, CLOSED or before the
        // initial socket has been assigned. The next successful open flushes in order.
        queueInput(data);
      }
    });

    const observer = new ResizeObserver(() => {
      try {
        fitAddon.fit();
      } catch {
        // A hidden pane has no measurable size; the next show fits it again.
      }
    });
    observer.observe(holder.current);

    return () => {
      observer.disconnect();
      disposable.dispose();
      term.dispose();
      terminal.current = null;
    };
    // The terminal instance is created once per pane; `fontSize` and `theme` are
    // applied by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const term = terminal.current;
    if (!term) return;
    term.options.fontSize = fontSize;
    term.options.theme = xtermTheme(theme);
    try {
      fit.current?.fit();
    } catch {
      // ignore
    }
  }, [fontSize, theme]);

  /* Connect, and reconnect with backoff while the pane is open. */
  useEffect(() => {
    if (session.status !== 'open') {
      setState('failed');
      return;
    }
    let cancelled = false;
    let terminalEnded = false;
    let retry: number | undefined;

    const connect = () => {
      if (cancelled) return;
      setState('connecting');
      const ws = new WebSocket(api.terminal.socketUrl(session.id));
      socket.current = ws;

      ws.onopen = () => {
        if (cancelled) return;
        retryCount.current = 0;
        setState('open');
        const term = terminal.current;
        if (term) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
          /** A pane that was hidden while the replay arrived has a buffer and no picture. */
          paintNow(term);
          term.focus();
        }
        // Flush input typed while CONNECTING, preserving keystroke order.
        while (pendingInput.current.length && ws.readyState === WebSocket.OPEN) {
          const next = pendingInput.current[0];
          try {
            ws.send(JSON.stringify({ type: 'input', data: next }));
            pendingInput.current.shift();
          } catch {
            // Keep the remaining queue for the next reconnect attempt.
            break;
          }
        }
      };
      ws.onmessage = (event) => {
        let message: { type?: string; data?: string; message?: string; replay?: boolean; reason?: string; status?: string };
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (message.type === 'data' && typeof message.data === 'string') {
          // A replay replaces the screen rather than appending to it, because the
          // local buffer may already hold a partial copy of the same output.
          if (message.replay) write('\x1b[2J\x1b[H' + message.data);
          else write(message.data);
        } else if (message.type === 'error' && message.message) {
          write(`\r\n\x1b[31m${message.message}\x1b[0m\r\n`);
        } else if (message.type === 'exit') {
          // The backend has ended this session, not merely this websocket. Do not
          // reconnect to a session that can no longer be attached.
          terminalEnded = true;
          setState('closed');
          setReason(message.reason ?? '');
          write(`\r\n\x1b[90m[session closed${message.reason ? `: ${message.reason}` : ''}]\x1b[0m\r\n`);
          ws.close(1000, 'Terminal session ended');
        }
      };
      ws.onclose = (event) => {
        if (cancelled || terminalEnded) return;
        // Policy close means the session is unavailable (closed, expired or no longer
        // owned). Retrying it forever only creates a websocket reconnect loop.
        if (event.code === 1008) {
          terminalEnded = true;
          setState('failed');
          setReason(event.reason || 'The terminal session is no longer available.');
          return;
        }
        setState((current) => (current === 'closed' ? current : 'connecting'));
        // Back off during switch reboot or a transient network outage.
        const baseDelay = Math.min(30_000, 750 * 2 ** Math.min(retryCount.current, 5));
        const delay = Math.round(baseDelay * (0.8 + Math.random() * 0.4));
        retryCount.current += 1;
        retry = window.setTimeout(() => setAttempt((value) => value + 1), delay);
      };
      ws.onerror = () => {
        setState((current) => (current === 'closed' ? current : 'failed'));
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (retry) window.clearTimeout(retry);
      socket.current?.close();
      socket.current = null;
    };
  }, [session.id, session.status, reconnectToken, attempt, write]);

  /* Tell the backend the pane size after a fit, so wrapped output matches. */
  const sendResize = useCallback(() => {
    const term = terminal.current;
    const ws = socket.current;
    if (term && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    /**
     * A pane that was shown late is fitted, painted and focused again.
     *
     * Switching tabs unmounts the pane and mounts the next one, and a pane mounted while the page
     * was still laying out can fit to a zero size. Fitting on activation, painting what is in the
     * buffer and taking the keyboard is what makes the tab usable the moment it appears.
     */
    const frame = window.requestAnimationFrame(() => {
      try {
        fit.current?.fit();
      } catch {
        // A pane with no measurable size is fitted by its resize observer.
      }
      paintNow(terminal.current);
      sendResize();
      terminal.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, sendResize]);

  const close = () => {
    onClose();
  };

  const actions = useMemo(
    () => [
      { key: 'search', label: 'Search', icon: IconSearch, run: () => setSearchOpen((value) => !value) },
      { key: 'clear', label: 'Clear', icon: IconEraser, run: () => terminal.current?.clear() },
      {
        key: 'copy',
        label: 'Copy selection',
        icon: IconClipboardCopy,
        run: () => {
          const selection = terminal.current?.getSelection();
          if (selection) void navigator.clipboard?.writeText(selection).catch(() => undefined);
        },
      },
      {
        key: 'scroll-up',
        label: 'Scroll up',
        icon: IconArrowUp,
        run: () => terminal.current?.scrollPages(-1),
      },
      {
        key: 'scroll-down',
        label: 'Scroll down',
        icon: IconArrowDown,
        run: () => terminal.current?.scrollPages(1),
      },
    ],
    [],
  );

  return (
    <div
      className={cn(
        'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border bg-card',
        active ? 'border-primary/50' : 'border-border',
      )}
      onMouseDown={() => {
        /**
         * A click puts the caret in the screen.
         *
         * Reported: *nothing can be typed into it.* The keyboard only reaches a terminal that has
         * focus, and a click on the pane selected the tab without focusing the screen — so the first
         * keystrokes went to the page. Pressing the pane now does both.
         */
        onFocus();
        terminal.current?.focus();
      }}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-secondary/30 px-2 py-1">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              state === 'open' ? 'bg-success' : state === 'connecting' ? 'bg-warning' : 'bg-error',
            )}
            aria-hidden
          />
          <span className="truncate text-[11px] font-medium">{session.title}</span>
          <span className="hidden truncate text-[10px] text-muted-foreground sm:inline">
            {session.kind === 'local'
              ? `${session.shell} · local`
              : `${session.protocol.toUpperCase()} ${session.host}${session.port ? `:${session.port}` : ''}`}
          </span>
          {reason && state !== 'open' && (
            <span className="truncate text-[10px] text-error" title={reason}>
              {state === 'failed' ? 'failed' : 'closed'}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {/* A switch session gets one extra action: read the device over this session. */}
          {/*
            A telnet vty that asked for an account the switch did not have: the account was typed
            here, so it can be stored from here instead of being retyped in the form.
          */}
          {session.deviceId && session.protocol === 'telnet' && state === 'open' && (
            <button
              type="button"
              className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
              title="Save the username this session logged in with, so the console can log in by itself"
              onClick={() => void saveAccount()}
            >
              Save username
            </button>
          )}
          {session.kind !== 'local' && session.deviceId && (
            <button
              type="button"
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/15"
              title="Read the switch over this session (ports, VLANs, MAC table, addresses)"
              onClick={() => void readSwitch()}
              disabled={readBusy || state !== 'open'}
            >
              {readBusy ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconDatabaseImport className="size-3.5" />}
              Read switch
            </button>
          )}
          {state === 'closed' || state === 'failed' ? (
            <button
              type="button"
              className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={() => {
                setReason('');
                setState('connecting');
                setAttempt((value) => value + 1);
              }}
            >
              {session.status === 'open' ? 'Reconnect' : 'Session ended'}
            </button>
          ) : null}
          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              title={action.label}
              aria-label={action.label}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={action.run}
            >
              <action.icon className="size-3.5" />
            </button>
          ))}
          <button
            type="button"
            title="Close pane"
            aria-label="Close pane"
            className="rounded p-1 text-muted-foreground hover:bg-error/15 hover:text-error"
            onClick={close}
          >
            <IconX className="size-3.5" />
          </button>
        </div>
      </div>

      {read && (
        <div
          className={cn(
            'border-b border-border/70 px-2 py-1 text-[10px]',
            read.problem ? 'bg-error/10 text-error' : 'bg-success/10 text-success',
          )}
        >
          {read.problem ? (
            <span>{read.problem}</span>
          ) : (
            <span>
              Read in {(read.durationMs / 1000).toFixed(1)} s: {read.interfaces ?? 0} ports, {read.vlans ?? 0} VLANs
              {read.macEntries !== null ? `, ${read.macEntries} MAC entries` : ''}
              {read.addresses.observed ? `, ${read.addresses.observed} addresses (${read.addresses.matched} on a port)` : ''}.
              {read.portNote ? ` ${read.portNote}` : ''}
              {read.macNote ? ` ${read.macNote}` : ''}
            </span>
          )}
          <span className="text-muted-foreground"> The switch pages are updated.</span>
        </div>
      )}

      {accountSaved && (
        <div className="border-b border-border/70 bg-secondary/30 px-2 py-1 text-[10px] text-muted-foreground">
          {accountSaved.startsWith('not saved')
            ? `The username could not be saved: ${accountSaved.replace(/^not saved: /, '')}`
            : `Saved the username “${accountSaved}”. The console can log in by itself from now on.`}
        </div>
      )}

      {searchOpen && (
        <div className="flex items-center gap-1 border-b border-border/70 bg-secondary/20 px-2 py-1">
          <input
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              search.current?.findNext(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                if (event.shiftKey) search.current?.findPrevious(query);
                else search.current?.findNext(query);
              }
              if (event.key === 'Escape') setSearchOpen(false);
              event.stopPropagation();
            }}
            placeholder="Find in scrollback…"
            className="h-7 flex-1 rounded border border-border bg-input px-2 text-[11px] outline-none focus:border-primary/60"
          />
          <button type="button" className="rounded p-1 hover:bg-accent" aria-label="Previous match" onClick={() => search.current?.findPrevious(query)}>
            <IconArrowUp className="size-3.5" />
          </button>
          <button type="button" className="rounded p-1 hover:bg-accent" aria-label="Next match" onClick={() => search.current?.findNext(query)}>
            <IconChevronDown className="size-3.5" />
          </button>
        </div>
      )}

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div ref={holder} className="absolute inset-0 p-1" />
        {state === 'connecting' && (
          <div className="pointer-events-none absolute right-2 top-2 rounded bg-background/80 px-1.5 py-0.5 text-[10px] text-muted-foreground">
            connecting…
          </div>
        )}
      </div>
    </div>
  );
}

export const TERMINAL_THEMES = Object.entries(THEMES).map(([id, value]) => ({ id: id as TerminalTheme, label: value.label }));
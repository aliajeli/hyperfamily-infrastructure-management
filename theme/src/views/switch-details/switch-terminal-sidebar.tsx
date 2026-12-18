import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  IconAlertTriangle,
  IconArrowDown,
  IconChevronRight,
  IconLoader2,
  IconPlugConnected,
  IconRefresh,
  IconTerminal2,
  IconX,
} from '@tabler/icons-react';
import { api, type ManagedInterface, type TerminalRead, type TerminalSession } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * The switch's own terminal, as a sidebar on the right of the switch page.
 *
 * Reported requirements, in the operator's words:
 *
 *   - a session to the switch opens with the page, shown as a terminal in a right-hand sidebar —
 *     **closed by default**, and the *same* tab that opens it closes it (no separate ✕);
 *   - it should look like a proper terminal — clean header, one screen, one status line;
 *   - **commands are typed inside the terminal itself**, like in any other terminal: the screen
 *     takes the keyboard, the switch echoes, Enter sends, ↑↓ walks the history;
 *   - the width is **dragged with the mouse**;
 *   - every command sent to the switch goes through *this* session and is printed here — the mini
 *     terminal is gone, this is the only terminal on the page.
 *
 * The session belongs to the page (opened when the page opens, closed when the page is left);
 * this component is its screen. Typed keys travel over the session's own socket as `input`
 * messages — the same channel the Terminal page's panes use — and the backend routes them by the
 * login state: during a telnet login the line belongs to the login handshake, after it every byte
 * goes to the switch.
 */

/** Where the switch's own prompt is, read off the stream. */
const PROMPT_PRIVILEGED = /^[\w.\-]*(?:\([^)]*\))?#$/;
const PROMPT_USER = /^[\w.\-]*(?:\([^)]*\))?>$/;

/** The sidebar remembers its width between visits. */
const WIDTH_KEY = 'hf-terminal-sidebar-width';
const MIN_WIDTH = 340;
const MAX_WIDTH = 960;

/** The changes the sidebar offers straight from a right-click on a port. */
const PORT_ACTIONS = [
  { value: 'disable', label: 'Disable the port' },
  { value: 'enable', label: 'Enable the port' },
  { value: 'restart', label: 'Restart the port (5-second downtime)' },
  { value: 'description', label: 'Set the description' },
  { value: 'vlan', label: 'Move to a VLAN' },
] as const;

/**
 * When xterm loses visibility it blanks its renderer and reloads the rows from its buffer —
 * inside a `requestAnimationFrame`, which runs *after* React's effect cleanup has removed the
 * elements. The reload then writes into a renderer that is gone and the pane looks broken for
 * ever. Forcing one refresh paints what is in the buffer while the renderer still exists; it is
 * called after every write (xterm coalesces refreshes into one frame).
 */
export function paintNow(term: unknown): void {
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

export type SwitchTerminalSidebarProps = {
  /** Whether the sidebar is on screen. Closed by default; the edge tab toggles it. */
  open: boolean;
  onToggle: () => void;
  /** The session this sidebar is the screen of; null while it is being opened, or when it failed. */
  session: TerminalSession | null;
  /** Why there is no session: opening it failed. Empty while it is still being opened. */
  error: string;
  /** False when nothing is stored to log in with — the automatic session cannot be opened. */
  canCreate: boolean;
  /** True when a hand-typed login is possible (telnet): the fallback when automatic fails. */
  manualAvailable: boolean;
  /** Open a fresh session (also the recovery when the current one has ended). */
  onRetry: () => void;
  /** Open the connection pop-up, for the "no stored password" case. */
  onSetConnection?: () => void;
  /** Open *this* sidebar with a hand-typed login — the way in when nothing is stored. */
  onLogInByHand?: () => void;
  deviceName: string;
  address: string;
  /** The ports of this switch, so a change can be named here. */
  interfaces: ManagedInterface[];
  /** A read finished over this session: the page behind reloads and says what arrived. */
  onReadFinished: (result: TerminalRead) => void;
  /** Bumped by the page's *Read device* buttons: read over this session, whatever is on screen. */
  readRequest: number;
  /** The change the page was asked for (a right-click on a port, or the selection bar's
   * action over every selected port), preloaded into the form. */
  initialAction?: { ports: string[]; action: 'enable' | 'disable' | 'restart' | 'description' | 'vlan' } | null;
  /** A port change finished: the page behind reloads. */
  onChanged?: () => void;
};

export function SwitchTerminalSidebar({
  open,
  onToggle,
  session,
  error,
  canCreate,
  manualAvailable,
  onRetry,
  onSetConnection,
  onLogInByHand,
  deviceName,
  address,
  interfaces,
  onReadFinished,
  readRequest,
  initialAction,
  onChanged,
}: SwitchTerminalSidebarProps) {
  const holder = useRef<HTMLDivElement | null>(null);
  const terminal = useRef<XTerm | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const socket = useRef<WebSocket | null>(null);
  /** Lines written before the screen existed, flushed in order once it does. */
  const pending = useRef<string[]>([]);

  /** The line being typed, how much of it the screen painted locally (a history recall), and what the switch's line buffer holds. */
  const inputLine = useRef('');
  const painted = useRef(0);
  const deviceLine = useRef('');
  const history = useRef<string[]>([]);
  const historyIndex = useRef(-1);

  const [screen, setScreen] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [promptMode, setPromptMode] = useState<'unknown' | 'enabled' | 'user'>('unknown');
  const [reading, setReading] = useState(false);
  /** The port change form, preloaded from a right-click or the selection bar, dismissible here. */
  const [change, setChange] = useState<{ ports: string[]; action: (typeof PORT_ACTIONS)[number]['value'] } | null>(null);
  const [changeValue, setChangeValue] = useState('');
  const [changing, setChanging] = useState(false);
  const [changeMessage, setChangeMessage] = useState('');
  /** What the form calls the port(s) under change: one name, or the count. */
  const changeLabel = change
    ? change.ports.length === 1
      ? change.ports[0]
      : `${change.ports.length} ports`
    : '';
  /** A read the page asked for before the screen was ready. */
  const readHandled = useRef(0);
  const [readQueued, setReadQueued] = useState(false);

  const [width, setWidth] = useState<number>(() => {
    try {
      const stored = Number(localStorage.getItem(WIDTH_KEY));
      if (Number.isFinite(stored) && stored > 0) return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, stored));
    } catch {
      /* private mode: the default width stands */
    }
    return 460;
  });
  const widthRef = useRef(width);
  widthRef.current = width;

  /** The form follows the page: a new right-click or selection-bar action replaces whatever was shown. */
  useEffect(() => {
    if (initialAction) {
      setChange({ ports: initialAction.ports, action: initialAction.action });
      setChangeValue('');
      setChangeMessage('');
    }
  }, [initialAction]);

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

  /** Erase the last n characters of the visible line (they were typed or painted here). */
  const eraseVisible = useCallback((count: number) => {
    const term = terminal.current;
    if (!term || count <= 0) return;
    term.write('\b \b'.repeat(count));
    paintNow(term);
  }, []);

  /**
   * The keyboard.
   *
   * Keys travel as `input` over the session's own socket — the same channel every other terminal
   * in this product types on — and the switch's own echo paints them. Nothing is written locally
   * for ordinary typing: an echoing vty shows the line once, and a local copy would show it twice.
   *
   * Two things are handled here rather than on the wire:
   *
   *  - **↑↓ history**: the recalled line is painted on the screen, and the switch's line buffer
   *    still holds whatever was typed before. Enter reconciles the two — it backs the switch's
   *    buffer out and sends the whole line — so what runs is what is on the screen;
   *  - **Enter**: sends the line. With no recall the switch already has the characters and only
   *    the carriage return is needed.
   */
  const handleKey = useCallback((data: string) => {
    const ws = socket.current;
    const term = terminal.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !term) return;
    const send = (payload: string) => ws.send(JSON.stringify({ type: 'input', data: payload }));

    if (data === '\x1b[A' || data === '\x1b[B') {
      const list = history.current;
      if (!list.length) return;
      let next: number;
      if (data === '\x1b[A') {
        next = historyIndex.current === -1 ? list.length - 1 : Math.max(0, historyIndex.current - 1);
      } else {
        // Down with no history position in hand: nothing to walk back from.
        if (historyIndex.current === -1) return;
        next = historyIndex.current + 1;
        if (next >= list.length) {
          // Past the newest entry: back to an empty line, with the switch's buffer emptied too.
          eraseVisible(inputLine.current.length);
          if (deviceLine.current) send('\x7f'.repeat(deviceLine.current.length));
          inputLine.current = '';
          painted.current = 0;
          deviceLine.current = '';
          historyIndex.current = -1;
          return;
        }
      }
      eraseVisible(inputLine.current.length);
      const line = list[next];
      term.write(line);
      paintNow(term);
      inputLine.current = line;
      painted.current = line.length;
      historyIndex.current = next;
      return;
    }

    if (data === '\r' || data === '\n') {
      const line = inputLine.current;
      if (painted.current > 0 && line) {
        // The screen and the switch disagree (a recall): erase both and send the visible line.
        eraseVisible(line.length);
        if (deviceLine.current) send('\x7f'.repeat(deviceLine.current.length));
        send(`${line}\r`);
      } else {
        send('\r');
      }
      if (line.trim()) history.current = [...history.current.slice(-49), line];
      historyIndex.current = -1;
      inputLine.current = '';
      painted.current = 0;
      deviceLine.current = '';
      return;
    }

    if (data === '\x7f' || data === '\b') {
      if (!inputLine.current) return;
      if (painted.current > 0 && inputLine.current.length <= painted.current) {
        // Erasing into a recalled line: those characters exist only on this screen.
        eraseVisible(1);
        inputLine.current = inputLine.current.slice(0, -1);
        painted.current = Math.min(painted.current, inputLine.current.length);
        return;
      }
      inputLine.current = inputLine.current.slice(0, -1);
      deviceLine.current = deviceLine.current.slice(0, -1);
      send('\x7f');
      return;
    }

    if (data === '\x03') {
      // Ctrl+C: the switch clears its line, the screen clears here.
      inputLine.current = '';
      painted.current = 0;
      deviceLine.current = '';
      historyIndex.current = -1;
      send('\x03');
      return;
    }

    // Ordinary typing, or a paste. The switch echoes; Enter decides what runs.
    const chunk = data.replace(/\r\n/g, '\n');
    if (chunk.includes('\n')) {
      // A pasted block runs line by line. A recalled line cannot survive it: the screen is
      // handed over to the paste, and the switch's buffer is emptied first.
      if (painted.current > 0) {
        eraseVisible(inputLine.current.length);
        if (deviceLine.current) send('\x7f'.repeat(deviceLine.current.length));
        painted.current = 0;
      }
      send(data);
      const fragment = chunk.slice(chunk.lastIndexOf('\n') + 1);
      inputLine.current = fragment;
      deviceLine.current = fragment;
      historyIndex.current = -1;
      return;
    }
    inputLine.current += chunk;
    deviceLine.current += chunk;
    historyIndex.current = -1;
    send(data);
  }, [eraseVisible]);

  /* The screen and its socket: created when the sidebar opens, released when it closes. */
  useEffect(() => {
    if (!open || !session) return;
    let disposed = false;
    let frame = 0;
    let term: XTerm | null = null;
    let fitAddon: FitAddon | null = null;
    setScreen('connecting');
    setPromptMode('unknown');
    inputLine.current = '';
    painted.current = 0;
    deviceLine.current = '';
    historyIndex.current = -1;

    /** Try until the fixed panel has laid the holder out; give up only when it closes. */
    const create = (attempt: number) => {
      if (disposed) return;
      const element = holder.current;
      if (element && element.isConnected && element.clientWidth > 0) {
        term = new XTerm({
          cursorBlink: true,
          fontSize: 12.5,
          fontFamily: "'JetBrains Mono', 'Cascadia Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
          scrollback: 6000,
          allowProposedApi: true,
          /** `\n` starts a new line at the left edge — a wrapped answer still starts at the margin. */
          convertEol: true,
          /** The screen takes the keyboard: this is where commands are typed. */
          disableStdin: false,
          theme: {
            background: '#0b1120',
            foreground: '#e8eef7',
            cursor: '#38bdf8',
            cursorAccent: '#0b1120',
            selectionBackground: '#38bdf855',
          },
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
        term.onData(handleKey);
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
  }, [open, session?.id, handleKey, write]);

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
   * A read the page asked for — the header's and the port map's *Read device* both come here,
   * because there is only one terminal on this page now. If the screen is not ready yet the read
   * waits for it rather than being lost.
   */
  useEffect(() => {
    const requested = readRequest > readHandled.current;
    if (!requested && !readQueued) return;
    if (!session || screen !== 'open') {
      if (requested) setReadQueued(true);
      return;
    }
    readHandled.current = Math.max(readHandled.current, readRequest);
    setReadQueued(false);
    void runRead();
    // `runRead` reads the session that is in front of it; the deps are the moments that matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readRequest, session, screen, readQueued]);

  /** Width dragged from the panel's left edge, remembered between visits. */
  const startResize = (event: React.MouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = widthRef.current;
    const onMove = (moveEvent: MouseEvent) => {
      const ceiling = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, window.innerWidth - 280));
      setWidth(Math.min(ceiling, Math.max(MIN_WIDTH, startWidth + (startX - moveEvent.clientX))));
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      try {
        localStorage.setItem(WIDTH_KEY, String(widthRef.current));
      } catch {
        /* private mode: the width lasts for this visit */
      }
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  /** `en`, from the status line, when the switch is sitting at its user prompt. */
  const sendEnable = () => {
    const ws = socket.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'input', data: 'en\r' }));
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

  /**
   * A change on one port, over this session.
   *
   * Preview first — the exact commands — then execute. Both carry the session id, so the change
   * runs on the connection that is on screen rather than on a second one: the login, the `enable`
   * and every configuration line are in this transcript. The switch must already be at a
   * privileged prompt, which is what the status line reports.
   */
  const runChange = async () => {
    if (!session || !change || !change.ports.some(Boolean)) return;
    setChanging(true);
    setChangeMessage('');
    try {
      const needsValue = change.action === 'description' || change.action === 'vlan';
      write(`\r\n\x1b[90m[previewing ${change.action} on ${changeLabel}]\x1b[0m\r\n`);
      const preview = await api.switchManager.preview(session.deviceId ?? '', {
        action: change.action,
        interfaces: change.ports.filter(Boolean),
        ...(needsValue ? { value: change.action === 'vlan' ? Number(changeValue) : changeValue } : {}),
        terminalSessionId: session.id,
      });
      if (preview.blocked.length) {
        setChangeMessage(preview.blocked.join(' '));
        write(`\x1b[31m${preview.blocked.join(' ')}\x1b[0m\r\n`);
        return;
      }
      for (const warning of preview.warnings) {
        write(`\x1b[33m[${warning}]\x1b[0m\r\n`);
      }
      const done = await api.switchManager.execute(preview.previewId);
      const failed = done.details.filter((detail) => detail.status !== 'succeeded');
      const line = failed.length
        ? `The device did not accept the change: ${failed.map((detail) => detail.message).join(' ')}`
        : `${changeLabel}: ${done.details.map((detail) => detail.verified || detail.status).join(', ') || done.result}.`;
      setChangeMessage(line);
      write(`\x1b[${failed.length ? '31' : '32'}m${line}\x1b[0m\r\n`);
      if (!failed.length) onChanged?.();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The change could not be completed.';
      setChangeMessage(message);
      write(`\x1b[31m${message}\x1b[0m\r\n`);
    } finally {
      setChanging(false);
    }
  };

  /* ------------------------------------------------------------- the panel */

  /**
   * One panel, always mounted, sliding in and out — and the **Terminal tab rides on its left
   * edge**, so opening and closing carries the button across the screen with the panel instead
   * of leaving a control parked at the viewport's corner. Closed, the panel sits just off the
   * right edge and only the tab remains visible (it overrides the panel's hidden state);
   * open, the tab floats over the page on the panel's border. The slide is a single
   * transform — no layout work, no jank — with a sheet-style easing, and it is skipped for
   * reduced-motion preferences.
   */
  return (
    <aside
      aria-label={`Terminal — ${deviceName}`}
      style={{ width, maxWidth: 'calc(100vw - 1rem)' }}
      className={cn(
        'fixed bottom-0 right-0 top-16 z-40 flex flex-col border-l border-border bg-background shadow-2xl',
        /**
         * One transform, one visibility flip — an expo-out slide lasting two seconds. The
         * contents fade on their own layer (below), which gives the longer drawer movement depth.
         */
        'transition-[transform,visibility] duration-[2000ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none',
        open ? 'translate-x-0 visible' : 'translate-x-full invisible pointer-events-none',
      )}
    >
        <button
          type="button"
          onClick={onToggle}
          aria-label={open ? 'Close the switch terminal' : 'Open the switch terminal'}
          aria-expanded={open}
          title={`${open ? 'Close' : 'Open'} the terminal — ${deviceName}`}
          className={cn(
            'absolute left-0 top-1/2 z-50 flex -translate-x-full -translate-y-1/2 flex-col items-center gap-2',
            'rounded-l-lg border border-r-0 px-1.5 py-3 shadow-lg transition-[colors,box-shadow] duration-300',
            open
              ? 'border-primary/50 bg-primary/10 text-primary'
              : 'border-border bg-card text-muted-foreground hover:border-primary/50 hover:text-foreground',
            // Closed, the panel is hidden — the tab is the way back in, so it stays shown and clickable.
            open ? '' : 'visible pointer-events-auto',
          )}
        >
          <IconTerminal2 className="size-4" />
          <span className="text-[9px] tracking-wide [writing-mode:vertical-rl]">Terminal</span>
          <IconChevronRight className={cn('size-3 transition-transform', open ? 'rotate-180' : '')} />
        </button>

          {/* The drag handle: the panel's left edge, cursor says what it is for. */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Drag to resize the terminal"
            onMouseDown={startResize}
            className="absolute bottom-0 left-0 top-0 z-10 w-1.5 cursor-col-resize transition-colors hover:bg-primary/40 active:bg-primary/60"
          />

          {/* ---------------------------------------------------------- header */}
          {/* The contents fade in behind the sliding edge instead of arriving flat
              with it, and fade out first on the way back: the transform alone read
              as a slab sliding, this gives the open/close some depth. */}
          <div
            className={cn(
              'flex min-h-0 flex-1 flex-col transition-opacity motion-reduce:transition-none',
              open ? 'opacity-100 delay-150 duration-300' : 'opacity-0 delay-0 duration-200',
            )}
          >
            <header className="flex shrink-0 items-center gap-2.5 border-b border-border bg-muted/30 py-2.5 pl-3">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
                <IconTerminal2 className="size-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-semibold leading-tight">{deviceName}</p>
                <p className="truncate font-mono text-[10px] text-muted-foreground">
                  {session
                    ? `${session.protocol.toUpperCase()} · ${session.host}${session.port ? `:${session.port}` : ''}`
                    : address}
                </p>
              </div>
              <span
                className={cn(
                  'flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px]',
                  screen === 'open'
                    ? 'border-success/40 bg-success/10 text-success'
                    : screen === 'connecting'
                      ? 'border-warning/40 bg-warning/10 text-warning'
                      : 'border-border bg-secondary text-muted-foreground',
                )}
              >
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    screen === 'open' ? 'bg-success' : screen === 'connecting' ? 'animate-pulse bg-warning' : 'bg-muted-foreground',
                  )}
                />
                {!session ? (error ? 'failed' : 'opening…') : screen === 'open' ? 'connected' : screen === 'connecting' ? 'connecting…' : 'closed'}
              </span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void runRead()}
                disabled={reading || !session || screen !== 'open'}
                title="Read the switch over this session"
              >
                {reading ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconPlugConnected className="size-3.5" />}
                {reading ? 'Reading…' : 'Read'}
              </Button>
              {session && screen !== 'open' && (
                <Button size="xs" variant="ghost" onClick={onRetry} title="Open a fresh session">
                  <IconRefresh className="size-3.5" />
                </Button>
              )}
            </header>

            {!session ? (
              /* ------------------------------------------- no session (yet) */
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                {error ? (
                  <>
                    <IconAlertTriangle className="size-6 text-error" />
                    <p className="max-w-xs text-[11px] text-error">{error}</p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {canCreate && (
                        <Button size="sm" variant="outline" onClick={onRetry}>
                          <IconRefresh className="size-4" /> Try again
                        </Button>
                      )}
                      {manualAvailable && onLogInByHand && (
                        <Button size="sm" variant="outline" onClick={onLogInByHand}>
                          <IconTerminal2 className="size-4" /> Log in by hand
                        </Button>
                      )}
                    </div>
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
                      This switch has no stored password, so no automatic session can be opened. Type the connection once —
                      or log in by hand right here.
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {onSetConnection && (
                        <Button size="sm" variant="outline" onClick={onSetConnection}>
                          Set the connection
                        </Button>
                      )}
                      {manualAvailable && onLogInByHand && (
                        <Button size="sm" onClick={onLogInByHand}>
                          <IconTerminal2 className="size-4" /> Log in by hand
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </div>
            ) : (
              <>
                {/* ------------------------------------------------------ screen */}
                <div className="relative min-h-0 flex-1 overflow-hidden border-b border-border bg-[#0b1120] shadow-inner">
                  <div ref={holder} className="absolute inset-0 p-2" />
                </div>

                {/* --------------------------------------------- change a port */}
                {change && (
                  <div className="shrink-0 border-b border-border bg-muted/20 px-3 py-2">
                    <div className="mb-1.5 flex items-center justify-between">
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Change · {changeLabel || 'choose a port'}
                      </p>
                      <button
                        type="button"
                        onClick={() => setChange(null)}
                        aria-label="Dismiss the change form"
                        className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                      >
                        <IconX className="size-3.5" />
                      </button>
                    </div>
                    <p
                      className={cn(
                        'mb-1.5 flex items-center gap-1.5 rounded px-1.5 py-1 text-[10px]',
                        promptMode === 'enabled' ? 'bg-success/10 text-success' : 'bg-warning/10 text-warning',
                      )}
                    >
                      {promptMode === 'enabled' ? (
                        <>The switch is at a privileged prompt — Send will run this change.</>
                      ) : promptMode === 'user' ? (
                        <>
                          The switch is at the user prompt (&gt;) — send <span className="font-mono">en</span> first.
                          <Button size="xs" variant="outline" className="h-5 text-[9px]" onClick={sendEnable}>
                            Send en
                          </Button>
                        </>
                      ) : screen !== 'open' ? (
                        <>Connecting to the switch…</>
                      ) : (
                        <>Waiting for the switch to answer at a privileged prompt (#).</>
                      )}
                    </p>
                    <div className="flex flex-wrap items-end gap-1">
                      {change.ports.length > 1 ? (
                        /* A selection of ports travels as a whole: the form says so rather than
                           silently narrowing the change to the first name in the list. */
                        <div className="flex flex-col gap-1">
                          <span className="text-[10px] text-muted-foreground">Ports</span>
                          <span className="flex h-7 items-center rounded border border-border bg-input px-2 font-mono text-[11px]">
                            {change.ports.length} ports selected
                          </span>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1">
                          <label htmlFor="sidebar-change-port" className="text-[10px] text-muted-foreground">Port</label>
                          <select
                            id="sidebar-change-port"
                            value={change.ports[0] ?? ''}
                            onChange={(event) => setChange((current) => (current ? { ...current, ports: [event.target.value] } : current))}
                            className="h-7 rounded border border-border bg-input px-1 font-mono text-[11px]"
                          >
                            <option value="">choose a port…</option>
                            {interfaces.map((entry) => (
                              <option key={entry.id} value={entry.interfaceName}>
                                {entry.interfaceName}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      <div className="flex flex-col gap-1">
                        <label htmlFor="sidebar-change-action" className="text-[10px] text-muted-foreground">Change</label>
                        <select
                          id="sidebar-change-action"
                          value={change.action}
                          onChange={(event) =>
                            setChange((current) =>
                              current ? { ...current, action: event.target.value as (typeof PORT_ACTIONS)[number]['value'] } : current,
                            )
                          }
                          className="h-7 rounded border border-border bg-input px-1 text-[11px]"
                        >
                          {PORT_ACTIONS.map((entry) => (
                            <option key={entry.value} value={entry.value}>
                              {entry.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      {(change.action === 'description' || change.action === 'vlan') && (
                        <div className="flex flex-col gap-1">
                          <label htmlFor="sidebar-change-value" className="text-[10px] text-muted-foreground">
                            {change.action === 'vlan' ? 'VLAN id' : 'Description'}
                          </label>
                          <input
                            id="sidebar-change-value"
                            value={changeValue}
                            onChange={(event) => setChangeValue(event.target.value)}
                            placeholder={change.action === 'vlan' ? '10' : 'Front door'}
                            className="h-7 w-32 rounded border border-border bg-input px-1 font-mono text-[11px]"
                          />
                        </div>
                      )}
                      <Button
                        size="xs"
                        className="h-7"
                        /**
                         * Send, and nothing before it: the switch's own prompt is the gate.
                         * Everything above is a preview; this button is the only thing that writes.
                         */
                        disabled={changing || !change.ports.some(Boolean) || screen !== 'open' || promptMode !== 'enabled'}
                        onClick={() => void runChange()}
                        title={promptMode === 'enabled' ? 'Run this change on the session above' : 'Wait for a privileged prompt (#) first'}
                      >
                        {changing ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconPlugConnected className="size-3.5" />} Send
                      </Button>
                    </div>
                    {changeMessage && <p className="mt-1 text-[10px] text-muted-foreground">{changeMessage}</p>}
                  </div>
                )}

                {/* ------------------------------------------------ status line */}
                <div className="flex shrink-0 flex-wrap items-center gap-2 bg-muted/30 px-3 py-1.5 text-[10px]">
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
                        ? 'privileged (#)'
                        : promptMode === 'user'
                          ? 'user prompt (>)'
                          : 'waiting for the prompt'}
                  </span>
                  {screen === 'open' && promptMode === 'user' && (
                    <Button size="xs" variant="outline" className="h-5 text-[9px]" onClick={sendEnable}>
                      Send en
                    </Button>
                  )}
                  <span className="text-muted-foreground">
                    {screen === 'open' ? 'Type in the terminal · Enter sends · ↑↓ history' : 'The session is not connected'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      terminal.current?.scrollToBottom();
                    }}
                    title="Jump to the latest line"
                    className="ml-auto rounded p-1 text-muted-foreground hover:text-foreground"
                  >
                    <IconArrowDown className="size-3.5" />
                  </button>
                </div>
              </>
            )}
          </div>
    </aside>
  );
}

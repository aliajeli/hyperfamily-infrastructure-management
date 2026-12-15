import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { IconArrowDown, IconLoader2, IconPlugConnected, IconX } from '@tabler/icons-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { api, type ManagedInterface, type TerminalRead, type TerminalSession } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * The read, in the middle of the page, with the switch's own words on screen.
 *
 * Reported requirement, in the operator's words:
 *
 *   - *Read device* on the port map opens a pop-up in the middle of the page and connects to the
 *     switch from a mini terminal;
 *   - the pop-up has its own *Read device*, which starts the read;
 *   - **the login and the enable come first** — for telnet the username and the password from the
 *     settings so the login happens, then `en`, then the enable password, then the commands;
 *   - **every entered command is visible** in the mini terminal.
 *
 * ## Why the screen was empty
 *
 * The first version opened a normal session and attached a screen to it. A login performed by a
 * transport never reaches that screen: for SSH the account is handed over before a shell exists,
 * and for telnet the session only hands over once the login is finished — so the terminal showed a
 * prompt the operator could not see being reached, and on a device that then said nothing the
 * screen stayed empty. The session is now opened as a **watching** one (`watch: true`): the console
 * does the login and `enable`, writes each line into the session's own transcript with the
 * passwords masked, and the read announces every command it sends before sending it. The screen is
 * a record of what the console did and what the switch answered, in order, from the first line.
 */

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

export type MiniTerminalProps = {
  open: boolean;
  deviceId: string;
  deviceName: string;
  address: string;
  /**
   * The login to use for this read.
   *
   * `manual` opens the switch with no login of the console's own: the operator types everything on
   * the screen, which is the way in when the stored account is wrong or unknown.
   */
  login?: { protocol: 'ssh' | 'telnet'; username: string; password: string; enableSecret: string } | null;
  manual?: boolean;
  /**
   * The ports of this switch, so a change can be named on this screen.
   *
   * Reported requirement: *a change or a setting on one port has to be done in the mini terminal
   * too.* The change runs over the session that is on screen — already logged in, already in
   * `enable` — so the login, the enable and the commands that follow are all in this transcript.
   */
  interfaces?: ManagedInterface[];
  /**
   * The change the pop-up was opened for, straight from the right-click menu.
   *
   * Reported requirement: right-clicking a port to send a command (*Enable*, *Disable*, …) has to
   * open this mini terminal first, log in, run `en`, and only then — when the operator presses
   * **Send** — do the thing. The port and the action are therefore carried in, and the button is
   * gated on the switch actually being at a privileged prompt.
   */
  initialAction?: { port: string; action: 'enable' | 'disable' | 'description' | 'vlan' } | null;
  /**
   * An existing session to attach to instead of opening one of the pop-up's own.
   *
   * The switch page opens one session for the switch — the right-hand terminal sidebar — and every
   * command to that switch has to run on *that* session, so the login, the `en`, the reads and the
   * changes are one transcript. With a session id the pop-up attaches (replay included), prints no
   * login steps of its own — the session's transcript already has them — and never closes it: the
   * sidebar owns the session. Without one (a login typed in the connection pop-up, or a hand-typed
   * telnet session) it opens and closes its own, exactly as before.
   */
  sessionId?: string | null;
  /** Called with the read's result, so the page behind the pop-up can reload. */
  onFinished: (result: TerminalRead) => void;
  /** Called after a port change finished, so the page behind the pop-up can reload. */
  onChanged?: () => void;
  onClose: () => void;
};

/** The changes the read pop-up offers; each one is the same preview → confirm → execute path. */
const PORT_ACTIONS = [
  { value: 'disable', label: 'Disable the port' },
  { value: 'enable', label: 'Enable the port' },
  { value: 'description', label: 'Set the description' },
  { value: 'vlan', label: 'Move to a VLAN' },
] as const;

/**
 * The screen text with the secrets taken out.
 *
 * The read and the login both write through the same stream, and both redact what they send; this
 * is the second line of defence for anything that still arrives, because a session log is a file
 * on disk and a screen is a screenshot.
 */
const redact = (text: string, secrets: string[]): string => {
  let next = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 3) next = next.split(secret).join('[secret]');
  }
  return next;
};

export function MiniTerminalDialog({
  open,
  deviceId,
  deviceName,
  address,
  login,
  manual,
  interfaces,
  initialAction,
  sessionId,
  onFinished,
  onChanged,
  onClose,
}: MiniTerminalProps) {
  const holder = useRef<HTMLDivElement | null>(null);
  const terminal = useRef<XTerm | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const sessionIdRef = useRef<string>('');
  const secretsRef = useRef<string[]>([]);
  /**
   * Whether this pop-up opened the session it is using.
   *
   * An attached session belongs to the switch page's terminal sidebar; closing the pop-up must
   * detach from it, never end it. A session the pop-up opened itself is still released here.
   */
  const ownsSession = useRef(true);

  const [state, setState] = useState<'idle' | 'connecting' | 'open' | 'failed' | 'closed'>('idle');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [result, setResult] = useState<TerminalRead | null>(null);
  /** The port change on this screen: same preview → confirm → execute path as anywhere else. */
  const [changePort, setChangePort] = useState('');
  const [changeAction, setChangeAction] = useState<(typeof PORT_ACTIONS)[number]['value']>('disable');
  const [changeValue, setChangeValue] = useState('');
  const [changing, setChanging] = useState(false);
  const [changeMessage, setChangeMessage] = useState('');
  /**
   * Where the switch's own prompt is: `enabled` is `hostname#`, `user` is `hostname>`.
   *
   * Reported requirement: nothing runs on a port until the terminal is logged in, `en` has been
   * done, and the operator presses Send. A login and an `en` are claims; the prompt is the
   * evidence. The Send button below is disabled until the device itself shows `#`.
   */
  const [promptMode, setPromptMode] = useState<'unknown' | 'enabled' | 'user'>('unknown');

  secretsRef.current = [login?.password ?? '', login?.enableSecret ?? ''].filter(Boolean);

  /** The port and the action the menu asked for, put in the form as the pop-up opens. */
  useEffect(() => {
    if (!open || !initialAction) return;
    setChangePort(initialAction.port);
    setChangeAction(initialAction.action);
    setChangeValue('');
    setChangeMessage('');
  }, [open, initialAction]);

  /**
   * Write to the screen — or hold the text until there is one.
   *
   * The pop-up connects and opens the session before the portalled dialog has laid out its screen,
   * so the first frames (which include the login and `en`) arrive with nothing to write them to. They
   * are queued here and flushed the moment the screen exists, in the order they arrived.
   */
  const pending = useRef<string[]>([]);
  const write = useCallback((text: string) => {
    const term = terminal.current;
    if (term) {
      term.write(redact(text, secretsRef.current));
      paintNow(term);
      return;
    }
    pending.current.push(text);
    // Bounded: a screen that never appears must not grow this without limit.
    if (pending.current.length > 4000) pending.current = pending.current.slice(-2000);
  }, []);

  /**
   * The screen itself: created once, kept for the life of the pop-up.
   *
   * Reported twice: *the mini terminal shows nothing.* The holder is inside a portalled dialog, so
   * on the render that opens it `holder.current` is still null and the effect returned early — and
   * because the only dependency was `open`, it never ran again. The screen was never created, and
   * every `write()` went into `terminal.current === null`. It is created on the next frame now, and
   * only when the holder is actually in the document and has a size.
   */
  useEffect(() => {
    if (!open) return;
    let term: XTerm | null = null;
    let fitAddon: FitAddon | null = null;
    let disposed = false;
    let frame = 0;
    /** Try until the portalled dialog has laid the holder out; give up only when it closes. */
    const create = (attempt: number) => {
      if (disposed) return;
      const element = holder.current;
      if (element && element.isConnected && element.clientWidth > 0) {
        term = new XTerm({
          cursorBlink: false,
          fontSize: 12,
          fontFamily: "'JetBrains Mono', 'Cascadia Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
          scrollback: 4000,
          allowProposedApi: true,
          /**
           * `\n` starts a new line at the left edge.
           *
           * A device writes `\r\n`, so this changes nothing for real output — but it means a line
           * that arrives with only `\n` (a wrapped answer, a renderer that reflowed) still starts at
           * the margin instead of running off the right edge, where nothing is visible at all.
           */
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
          /* measured a moment later by the resize observer */
        }
        terminal.current = term;
        fit.current = fitAddon;
        /** Anything written while the screen did not exist is put on it now, in order. */
        const buffered = pending.current.join('');
        pending.current = [];
        if (buffered) {
          term.write(redact(buffered, secretsRef.current));
          paintNow(term);
        }
        return;
      }
      // The portal is not in the document yet: try again on the next frame, for a second at most.
      if (attempt < 60) frame = window.requestAnimationFrame(() => create(attempt + 1));
    };
    create(0);
    return () => {
      disposed = true;
      if (frame) window.cancelAnimationFrame(frame);
      term?.dispose();
      terminal.current = null;
      fit.current = null;
    };
  }, [open]);

  /**
   * Release the session, closing it only when this pop-up opened it.
   *
   * An attached session (the switch page's sidebar) is detached from, not ended: the sidebar keeps
   * working after the pop-up closes, which is the whole point of both screens being the same
   * session.
   */
  const closeSession = useCallback(async () => {
    const id = sessionIdRef.current;
    const owned = ownsSession.current;
    socket.current?.close();
    socket.current = null;
    sessionIdRef.current = '';
    if (id && owned) await api.terminal.close(id).catch(() => undefined);
  }, []);

  /* Open the session and attach the screen to it. */
  const connect = useCallback(async () => {
    setState('connecting');
    setError('');
    setResult(null);
    setPromptMode('unknown');
    try {
      if (sessionId) {
        /**
         * Attach to the session the page already opened.
         *
         * The sidebar's session carries its own transcript — the login, `en`, every earlier
         * command — so the replay says all of it; the steps are not written a second time here.
         * The pop-up is a second screen on the same session, not the owner of it.
         */
        ownsSession.current = false;
        sessionIdRef.current = sessionId;
      } else {
        ownsSession.current = true;
        /**
         * The steps every opening follows, said before they are done.
         *
         * Reported requirement, in order: over **SSH** the connection is made with the stored account
         * and password, then `en`, then the enable password from the settings — and only after that are
         * the commands sent. Over **telnet** the switch asks for a username (answered from the settings),
         * then a password (also from the settings), then `en`, then the enable password. Those steps are
         * performed by the session itself, from the device's own prompts; printing them here means the
         * screen shows what is about to happen even if the switch stays quiet.
         */
        write(`\x1b[90m[${manual ? 'opening a hand-typed session' : 'connecting'} to ${deviceName}]\x1b[0m\r\n`);
        if (!manual) {
          const protocol = login?.protocol === 'telnet' ? 'TELNET' : 'SSH';
          if (protocol === 'TELNET') {
            write(`\x1b[90m[${protocol}: username from the settings, then password from the settings]\x1b[0m\r\n`);
          } else {
            write(`\x1b[90m[${protocol}: logged in with the stored account ${login?.username || 'from the settings'}]\x1b[0m\r\n`);
          }
          /** `en` always, and the enable password only when one is stored — the same rule the session follows. */
          write(`\x1b[90m[en${login?.enableSecret ? ', then the enable password from the settings' : ' (no enable password stored)'}]\x1b[0m\r\n`);
        }
        const session: TerminalSession = await api.terminal.create({
          kind: 'ssh',
          deviceId,
          columns: 120,
          rows: 28,
          /**
           * `watch` because the console drives the login and the `enable` here.
           *
           * The screen has to be told what the console did — a login performed by the transport is
           * invisible by nature — so those lines are written into the transcript before it attaches.
           */
          ...(manual ? { manual: true, watch: true } : { watch: true }),
          ...(login
            ? {
                protocol: login.protocol,
                username: login.username,
                ...(login.password ? { password: login.password } : {}),
                ...(login.enableSecret ? { enableSecret: login.enableSecret } : {}),
              }
            : {}),
        });
        sessionIdRef.current = session.id;
        write(`\x1b[90m[${session.protocol.toUpperCase()} ${session.host}${session.port ? `:${session.port}` : ''}]\x1b[0m\r\n`);
      }

      const ws = new WebSocket(api.terminal.socketUrl(sessionIdRef.current));
      socket.current = ws;
      ws.onopen = () => {
        setState('open');
        const term = terminal.current;
        if (term) {
          try {
            fit.current?.fit();
          } catch {
            // Fitted by the resize observer a moment later.
          }
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
          /** The replay may have arrived before the screen had a size; paint what is there now. */
          paintNow(term);
        }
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
           * Read the prompt off the stream.
           *
           * The last line the device printed, with the colour codes taken out: `core-sw-1#` means
           * the session is in `en` and the switch will accept a configuration command, `core-sw-1>`
           * means it is not and the change would be refused. Only the last line is judged, so a
           * `#` inside a table cannot be mistaken for a prompt.
           */
          const plain = message.data.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
          const lastLine = plain.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop() ?? '';
          if (/^[\w.\-]*(?:\([^)]*\))?#$/.test(lastLine)) setPromptMode('enabled');
          else if (/^[\w.\-]*(?:\([^)]*\))?>$/.test(lastLine)) setPromptMode('user');
          if (message.replay) {
            /**
             * A replay replaces the screen, not appends to it.
             *
             * It also clears whatever was queued before the screen existed: the replay *is* the
             * session's own transcript from the beginning, so the greeting written while the screen
             * was being created would otherwise appear twice.
             */
            pending.current = [];
            terminal.current?.reset();
          }
          write(message.data);
        } else if (message.type === 'error' && message.message) {
          write(`\r\n\x1b[31m${message.message}\x1b[0m\r\n`);
        } else if (message.type === 'exit') {
          setState('closed');
          write(`\r\n\x1b[90m[session closed${message.reason ? `: ${message.reason}` : ''}]\x1b[0m\r\n`);
        }
      };
      ws.onerror = () => setState((current) => (current === 'closed' ? current : 'failed'));
      ws.onclose = () => setState((current) => (current === 'closed' ? current : 'closed'));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The switch could not be reached.';
      setState('failed');
      setError(message);
      write(`\x1b[31m${message}\x1b[0m\r\n`);
    }
  }, [deviceId, deviceName, login, manual, sessionId, write]);

  /* One session per opening; leaving the pop-up releases it. */
  useEffect(() => {
    if (!open) {
      void closeSession();
      setState('idle');
      setResult(null);
      setError('');
      return;
    }
    void connect();
    return () => {
      void closeSession();
    };
    // `login` is deliberately not a dependency: the pop-up is opened for one login, and a new
    // object identity on every render would reconnect the session in a loop. `sessionId` is a
    // plain string and is a real dependency: when the sidebar's session arrives a moment after
    // the pop-up opened, the fallback session this pop-up opened is released and the screen
    // re-attaches to the session the page owns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, deviceId, manual, sessionId]);

  useEffect(() => {
    if (!open) return;
    const observer = new ResizeObserver(() => {
      try {
        fit.current?.fit();
      } catch {
        /* hidden pop-up: the next show fits it again */
      }
    });
    if (holder.current) observer.observe(holder.current);
    return () => observer.disconnect();
  }, [open]);

  /** The read, over the session on screen. */
  const runRead = async () => {
    const id = sessionIdRef.current;
    if (!id) {
      setError('There is no switch session to read. Reconnect first.');
      return;
    }
    setReading(true);
    setError('');
    setResult(null);
    write('\r\n\x1b[90m[reading the switch over this session…]\x1b[0m\r\n');
    try {
      const read = await api.terminal.readSession(id);
      setResult(read);
      onFinished(read);
      /**
       * A clean read leaves this screen open, on purpose.
       *
       * Reported requirement: *after the read, if there was no error, close the connection* — which
       * is what a read the console performs on its own does, and the session is opened with
       * `closeAfterRead` for exactly that. This pop-up is the exception, and it has to be: the screen
       * *is* the record of the read, so closing the session at the end of it blanked the very
       * transcript the operator was reading. The state stays `open` and the screen keeps everything;
       * the session is released when the pop-up closes.
       */
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The read failed.';
      setError(message);
      setResult({
        deviceId,
        deviceName,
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
        problem: message,
        privileged: false,
        durationMs: 0,
        addresses: { method: '', observed: 0, matched: 0, message: '' },
      });
    } finally {
      setReading(false);
    }
  };

  /**
   * Type `en` into the session, from here, so the prompt the change needs is reached on screen.
   *
   * Reported requirement: the mini terminal logs in, runs `en`, and only then can Send do the
   * change. On a telnet session this pop-up does not type — it watches — so the `en` goes through
   * the console's own echo channel into the session: the line appears on the screen exactly as if
   * the operator had typed it, and the device answers it.
   */
  const enablePrompt = useCallback(() => {
    const id = sessionIdRef.current;
    if (!id) return;
    api.terminal
      .typeLine(id, 'en')
      .then(() => undefined)
      .catch((cause) => {
        const message = cause instanceof Error ? cause.message : 'The session would not take a command.';
        write(`\x1b[31m${message}\x1b[0m\r\n`);
      });
  }, []);

  /**
   * A change on one port, over the session on screen.
   *
   * Preview first — the exact commands — then execute. Both carry the session id, so the change is
   * made on the connection the operator is reading rather than on a second one: the login, the
   * `enable` and every configuration line are in this transcript. The port must already be in
   * privileged mode, which is what the read (or the `en` above it) leaves behind.
   */
  const runChange = async () => {
    const id = sessionIdRef.current;
    if (!id || !changePort) return;
    setChanging(true);
    setChangeMessage('');
    setError('');
    try {
      const needsValue = changeAction === 'description' || changeAction === 'vlan';
      write(`\r\n\x1b[90m[previewing ${changeAction} on ${changePort}]\x1b[0m\r\n`);
      const preview = await api.switchManager.preview(deviceId, {
        action: changeAction,
        interfaces: [changePort],
        ...(needsValue ? { value: changeAction === 'vlan' ? Number(changeValue) : changeValue } : {}),
        terminalSessionId: id,
      });
      if (preview.blocked.length) {
        setChangeMessage(preview.blocked.join(' '));
        write(`\x1b[31m${preview.blocked.join(' ')}\x1b[0m\r\n`);
        return;
      }
      const done = await api.switchManager.execute(preview.previewId);
      const failed = done.details.filter((detail) => detail.status !== 'succeeded');
      const line = failed.length
        ? `The device did not accept the change: ${failed.map((detail) => detail.message).join(' ')}`
        : `${changePort}: ${done.details.map((detail) => detail.verified || detail.status).join(', ') || done.result}.`;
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

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      {/*
        Centred and wide, because the point is the transcript: the operator reads the commands and
        the answers while they happen, not a spinner with a result at the end.
      */}
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm">
            {initialAction ? 'Send a command' : 'Read device'} — {deviceName}
            <span className="font-mono text-[10px] font-normal text-muted-foreground">{address}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span
              className={cn(
                'rounded-full border px-2 py-0.5 text-[10px]',
                state === 'open'
                  ? 'border-success/40 bg-success/10 text-success'
                  : state === 'connecting'
                    ? 'border-warning/40 bg-warning/10 text-warning'
                    : state === 'closed'
                      ? 'border-border bg-secondary text-muted-foreground'
                      : 'border-error/40 bg-error/10 text-error',
              )}
            >
              {state === 'open' ? 'connected' : state === 'connecting' ? 'connecting…' : state === 'closed' ? 'closed' : state === 'failed' ? 'failed' : 'idle'}
            </span>
            <span className="text-muted-foreground">
              {manual
                ? 'Hand-typed login: type the username, the password and enable on this screen.'
                : `Logging in with ${login?.protocol === 'telnet' ? 'telnet' : 'SSH'}${
                    login?.protocol === 'telnet' ? ' (username, password)' : ` as ${login?.username || 'the stored account'}`
                  }, then en${login?.enableSecret ? ' and the enable password' : ''}.`}
            </span>
            <div className="ml-auto flex items-center gap-1">
              {(state === 'failed' || state === 'closed') && (
                <Button size="xs" variant="outline" onClick={() => void connect()}>
                  Reconnect
                </Button>
              )}
              <Button size="xs" variant="ghost" onClick={() => { terminal.current?.scrollToBottom(); }}>
                <IconArrowDown className="size-3.5" /> Bottom
              </Button>
            </div>
          </div>

          <div className="relative h-72 overflow-hidden rounded-lg border border-border bg-[#0b1120]">
            <div ref={holder} className="absolute inset-0 p-1.5" />
          </div>

          {error && (
            <p className="rounded border border-error/40 bg-error/10 px-2 py-1 text-[11px] text-error">{error}</p>
          )}

          {result && (
            <div
              className={cn(
                'rounded border px-2 py-1.5 text-[11px]',
                result.problem ? 'border-error/40 bg-error/10 text-error' : 'border-success/40 bg-success/10 text-success',
              )}
            >
              {result.problem ? (
                <span>{result.problem}</span>
              ) : (
                <span>
                  Read in {(result.durationMs / 1000).toFixed(1)} s: {result.interfaces ?? 0} ports, {result.vlans ?? 0} VLANs
                  {result.macEntries !== null ? `, ${result.macEntries} MAC entries` : ''}
                  {result.addresses.observed ? `, ${result.addresses.observed} addresses (${result.addresses.matched} on a port)` : ''}.
                  {result.portNote ? ` ${result.portNote}` : ''}
                  {result.macNote ? ` ${result.macNote}` : ''}
                  <span className="text-muted-foreground"> The port map is updated.</span>
                </span>
              )}
            </div>
          )}

          {/* A change on one port, on this screen and over this session. */}
          {interfaces && interfaces.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-secondary/20 p-2">
              {/**
                * The gate, said in one line.
                *
                * Reported requirement: nothing runs on a port until the mini terminal is logged in,
                * `en` has been done, and Send is pressed. The state is shown rather than assumed —
                * a Send button that is greyed out with no reason is the thing that gets reported
                * next.
                */}
              <p
                className={cn(
                  'flex flex-wrap items-center gap-1.5 rounded px-1.5 py-1 text-[10px]',
                  promptMode === 'enabled'
                    ? 'bg-success/10 text-success'
                    : 'bg-warning/10 text-warning',
                )}
              >
                {promptMode === 'enabled' ? (
                  <>
                    <IconPlugConnected className="size-3" /> The switch is at a privileged prompt — Send will run{' '}
                    <span className="font-mono">{changeAction}</span> on <span className="font-mono">{changePort || 'the chosen port'}</span>.
                  </>
                ) : (
                  <>
                    <IconLoader2 className={cn('size-3', state === 'open' && 'animate-spin')} />
                    {state !== 'open'
                      ? 'Connecting to the switch…'
                      : promptMode === 'user'
                        ? 'The switch is at the user prompt (>) — run en above before sending.'
                        : 'Waiting for the switch to answer at a privileged prompt (#'}
                    {promptMode === 'user' && (
                      <Button size="xs" variant="outline" className="h-5 text-[9px]" onClick={enablePrompt}>
                        Send en
                      </Button>
                    )}
                  </>
                )}
              </p>
              <div className="flex flex-wrap items-end gap-1">
              <div className="flex flex-col gap-1">
                <label htmlFor="mini-change-port" className="text-[10px] text-muted-foreground">Port</label>
                <select
                  id="mini-change-port"
                  value={changePort}
                  onChange={(event) => setChangePort(event.target.value)}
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
              <div className="flex flex-col gap-1">
                <label htmlFor="mini-change-action" className="text-[10px] text-muted-foreground">Change</label>
                <select
                  id="mini-change-action"
                  value={changeAction}
                  onChange={(event) => setChangeAction(event.target.value as (typeof PORT_ACTIONS)[number]['value'])}
                  className="h-7 rounded border border-border bg-input px-1 text-[11px]"
                >
                  {PORT_ACTIONS.map((entry) => (
                    <option key={entry.value} value={entry.value}>{entry.label}</option>
                  ))}
                </select>
              </div>
              {(changeAction === 'description' || changeAction === 'vlan') && (
                <div className="flex flex-col gap-1">
                  <label htmlFor="mini-change-value" className="text-[10px] text-muted-foreground">
                    {changeAction === 'vlan' ? 'VLAN id' : 'Description'}
                  </label>
                  <input
                    id="mini-change-value"
                    value={changeValue}
                    onChange={(event) => setChangeValue(event.target.value)}
                    placeholder={changeAction === 'vlan' ? '10' : 'Front door'}
                    className="h-7 w-36 rounded border border-border bg-input px-1 font-mono text-[11px]"
                  />
                </div>
              )}
              <Button
                size="xs"
                className="h-7"
                /**
                 * Send, and nothing before it.
                 *
                 * Reported requirement: the operation runs when the operator presses Send — after
                 * the login and the `en`, with the prompt on screen proving it. Everything before
                 * this button is a preview; the button is the only thing that writes.
                 */
                disabled={changing || !changePort || state !== 'open' || promptMode !== 'enabled'}
                onClick={() => void runChange()}
                title={promptMode === 'enabled' ? 'Run this change on the session above' : 'Wait for a privileged prompt (#) first'}
              >
                {changing ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconPlugConnected className="size-3.5" />} Send
              </Button>
              {changeMessage && (
                <p className="w-full text-[10px] text-muted-foreground">{changeMessage}</p>
              )}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[10px] leading-relaxed text-muted-foreground">
              The login, the enable and every command sent to the switch are printed here. A password is reported as{' '}
              <span className="font-mono">[password sent]</span> rather than echoed: the commands are the record, the secret
              is not.
            </p>
            <div className="flex items-center gap-1">
              <Button size="sm" variant="ghost" onClick={onClose}>
                <IconX className="size-4" /> Close
              </Button>
              <Button size="sm" onClick={() => void runRead()} disabled={reading || state !== 'open'}>
                {reading ? <IconLoader2 className="size-4 animate-spin" /> : <IconPlugConnected className="size-4" />}
                {reading ? 'Reading…' : 'Read device'}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

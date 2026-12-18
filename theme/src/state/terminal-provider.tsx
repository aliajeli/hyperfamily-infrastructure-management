import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, type TerminalSession } from '@/lib/api';

/**
 * Terminal sessions live here, not in a view.
 *
 * A session is a process on the backend; a tab is only a view of it. Keeping the
 * list in a provider means navigating from Switch Manager to Devices and back
 * does not close anything, and the terminal panel can be reopened with the same
 * sessions in the same order. The server is still the authority: this list is
 * reconciled with it on mount, and a session the server no longer has is dropped.
 */

export type TerminalPane = {
  /** Client-side id for the pane; a session can be shown in one pane at a time. */
  id: string;
  sessionId: string;
};

export type TerminalState = {
  sessions: TerminalSession[];
  panes: TerminalPane[];
  activePaneId: string | null;
  layout: 'single' | 'vertical' | 'horizontal';
  open: boolean;
  fullscreen: boolean;
  busy: boolean;
  error: string;
  /** Open the panel, selecting the given session when one is supplied. */
  show: (paneId?: string) => void;
  hide: () => void;
  setFullscreen: (value: boolean) => void;
  setLayout: (layout: 'single' | 'vertical' | 'horizontal') => void;
  activate: (paneId: string) => void;
  /**
   * Open a session for a switch and add it as a pane.
   *
   * `silent` opens the session without showing the panel: the pane is there, the
   * terminal page lists it, and the caller decides where the operator goes. The
   * switch pages use it, because a full-width terminal appearing over a port map
   * is not what clicking "Terminal" there should do.
   */
  /**
   * `manual` opens the switch with no login of its own: the operator types the username, the
   * password and `enable` in the terminal, which is the way in when the stored ones are unknown.
   */
  openSwitchSession: (deviceId: string, options?: { silent?: boolean; manual?: boolean }) => Promise<string | null>;
  openLocalSession: (shell: 'powershell' | 'cmd' | 'bash') => Promise<string | null>;
  closeSession: (sessionId: string) => Promise<void>;
  /**
   * Send text to a session's process.
   *
   * A snippet is a row of commands, and the operator presses it beside a terminal: the pane writes
   * into its own xterm, but a pane may not be mounted while its tab is behind another, so the text
   * goes through the provider's server-side session instead of through whichever xterm happens to
   * exist. Same channel as typing — the session's socket is on the server, not in the browser.
   */
  send: (sessionId: string, text: string) => void;
  reconnect: (sessionId: string) => void;
  /** Bumped to ask a pane to reconnect after a dropped socket. */
  reconnectToken: Record<string, number>;
  refresh: () => Promise<void>;
};

const TerminalContext = createContext<TerminalState | null>(null);

const paneId = () => `pane-${Math.random().toString(36).slice(2, 10)}`;

export function TerminalProvider({ children }: { children: React.ReactNode }) {
  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [panes, setPanes] = useState<TerminalPane[]>([]);
  const [activePaneId, setActivePaneId] = useState<string | null>(null);
  const [layout, setLayout] = useState<'single' | 'vertical' | 'horizontal'>('single');
  const [open, setOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reconnectToken, setReconnectToken] = useState<Record<string, number>>({});

  const refresh = useCallback(async () => {
    try {
      const rows = await api.terminal.sessions();
      setSessions(rows);
      // A pane whose session the server no longer reports is stale.
      setPanes((current) => {
        const alive = new Set(rows.map((row) => row.id));
        const next = current.filter((pane) => alive.has(pane.sessionId));
        return next.length === current.length ? current : next;
      });
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Terminal sessions could not be listed.');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const show = useCallback((id?: string) => {
    setOpen(true);
    if (id) setActivePaneId(id);
  }, []);

  const addPane = useCallback((session: TerminalSession, reveal = true) => {
    const pane: TerminalPane = { id: paneId(), sessionId: session.id };
    setSessions((current) => [...current.filter((row) => row.id !== session.id), session]);
    // A new session becomes its own pane; the layout decides how many are shown,
    // so opening a third session does not silently close the first two.
    setPanes((current) => [...current, pane]);
    setActivePaneId(pane.id);
    if (reveal) setOpen(true);
    return pane.id;
  }, []);

  const openSwitchSession = useCallback(
    async (deviceId: string, options?: { silent?: boolean; manual?: boolean }) => {
      setBusy(true);
      setError('');
      try {
        const session = await api.terminal.create({
          kind: 'ssh',
          deviceId,
          columns: 120,
          rows: 30,
          ...(options?.manual ? { manual: true } : {}),
        });
        return addPane(session, !options?.silent);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'The session could not be opened.');
        // A failure is shown even when the panel was asked to stay closed: a
        // silent failure is what makes the operator think nothing happened.
        setOpen(true);
        return null;
      } finally {
        setBusy(false);
      }
    },
    [addPane],
  );

  const openLocalSession = useCallback(
    async (shell: 'powershell' | 'cmd' | 'bash') => {
      setBusy(true);
      setError('');
      try {
        const session = await api.terminal.create({ kind: 'local', shell, columns: 120, rows: 30 });
        return addPane(session);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'The local shell could not be opened.');
        setOpen(true);
        return null;
      } finally {
        setBusy(false);
      }
    },
    [addPane],
  );

  const closeSession = useCallback(async (sessionId: string) => {
    try {
      await api.terminal.close(sessionId);
    } catch {
      // A session the server already closed still needs to disappear locally.
    }
    setSessions((current) => current.filter((row) => row.id !== sessionId));
    setPanes((current) => {
      const next = current.filter((pane) => pane.sessionId !== sessionId);
      setActivePaneId((active) => (active && next.some((pane) => pane.id === active) ? active : next[0]?.id ?? null));
      return next;
    });
  }, []);

  /**
   * Send to a session over its own socket.
   *
   * The pane component owns the socket for what is typed, so the provider keeps one telemetry-free
   * channel per session here and posts on it. `input` is the same message the pane sends, which is
   * what makes a pasted snippet indistinguishable from typing it.
   */
  type PendingChannel = { socket: WebSocket; queue: string[] };
  const channels = useRef(new Map<string, PendingChannel>());
  const send = useCallback((sessionId: string, text: string) => {
    if (!text) return;
    const flush = (channel: PendingChannel) => {
      if (channel.socket.readyState !== WebSocket.OPEN) return;
      while (channel.queue.length && channel.socket.readyState === WebSocket.OPEN) {
        const next = channel.queue[0];
        try {
          channel.socket.send(JSON.stringify({ type: 'input', data: next }));
          channel.queue.shift();
        } catch {
          // Keep the remaining data in order; never send a later line ahead of it.
          break;
        }
      }
    };
    let channel = channels.current.get(sessionId);
    if (!channel || channel.socket.readyState === WebSocket.CLOSING || channel.socket.readyState === WebSocket.CLOSED) {
      const socket = new WebSocket(api.terminal.socketUrl(sessionId));
      channel = { socket, queue: [] };
      channels.current.set(sessionId, channel);
      socket.onopen = () => flush(channel!);
      socket.onclose = () => {
        if (channels.current.get(sessionId) === channel) channels.current.delete(sessionId);
        if (channel!.queue.length) {
          setError('The terminal connection closed before all queued input was sent. Re-send the pending snippet.');
        }
      };
      socket.onerror = () => setError('The terminal input channel could not be opened.');
    }
    channel.queue.push(text);
    flush(channel);
  }, []);

  const reconnect = useCallback((sessionId: string) => {
    setReconnectToken((current) => ({ ...current, [sessionId]: (current[sessionId] ?? 0) + 1 }));
  }, []);

  const value = useMemo<TerminalState>(
    () => ({
      sessions,
      panes,
      activePaneId,
      layout,
      open,
      fullscreen,
      busy,
      error,
      show,
      hide: () => {
        setOpen(false);
        setFullscreen(false);
      },
      setFullscreen,
      setLayout,
      activate: setActivePaneId,
      openSwitchSession,
      openLocalSession,
      closeSession,
      send,
      reconnect,
      reconnectToken,
      refresh,
    }),
    [
      sessions, panes, activePaneId, layout, open, fullscreen, busy, error, show,
      openSwitchSession, openLocalSession, closeSession, send, reconnect, reconnectToken, refresh,
    ],
  );

  return <TerminalContext.Provider value={value}>{children}</TerminalContext.Provider>;
}

export function useTerminal(): TerminalState {
  const value = useContext(TerminalContext);
  if (!value) throw new Error('useTerminal must be used inside the terminal provider');
  return value;
}

export const sessionFor = (sessions: TerminalSession[], sessionId: string): TerminalSession | undefined =>
  sessions.find((session) => session.id === sessionId);

/** The subtitle a tab shows: what the session is connected to, and how. */
export function sessionSubtitle(session: TerminalSession): string {
  if (session.kind === 'local') return `${session.shell || 'shell'} · this host`;
  return `${session.protocol.toUpperCase()} · ${session.host}${session.port ? `:${session.port}` : ''}`;
}

/**
 * One decision, one place: which transport reaches this device.
 *
 * Reported requirement: some switches answer on telnet and nothing else. Rather than
 * teaching every caller about a second protocol, the choice is made here from the
 * stored `protocol` and both transports are presented as the same object — an
 * `exec`, a `shell` and a `close`. Everything above this file (probe, changes,
 * terminal, the runner that enters privileged mode) is transport-agnostic.
 */
import { openSshSession, type ExecResult, type HostKey, type SshSession, type SshShellChannel } from './ssh.client';
import { openTelnetSession } from './telnet.client';

/** What every caller needs from a session, whichever transport produced it. */
export type CliSession = {
  /** The key the device presented, or null for telnet, which has no such concept. */
  hostKey: HostKey | null;
  /**
   * Telnet only: the login that may be finished by the operator.
   *
   * A `login local` vty asks for an account the console may not have. In the terminal the
   * operator types it, so the login is held open: `noteTypedAccount` takes what was typed,
   * `loginSettled` says whether the login is done, and `loginUsername` is the account the
   * device accepted (empty on a password-only vty).
   */
  transport?: 'telnet';
  loginUsername?: string;
  noteTypedAccount?: (username: string) => void;
  loginSettled?: () => boolean;
  /** Telnet only: why the login stopped, once it stopped for good. */
  loginFailure?: () => string;
  /** Telnet only: true while the login waits for the operator to type the account. */
  waitingForAccount?: () => boolean;
  /** Telnet only: true when the console never drives this login. */
  manual?: boolean;
  exec(command: string, timeoutMs?: number): Promise<ExecResult>;
  shell(columns: number, rows: number): Promise<SshShellChannel>;
  close(): void;
  /**
   * Telnet only: true once the login left the device at a `#` prompt. SSH learns
   * this from `enterEnableMode` instead, so the runner asks one thing of both.
   */
  privilegedOnConnect?: boolean;
  /**
   * Telnet only: what the login handshake did about privileged mode. Present means
   * "the enable step already happened (or was already unnecessary) during login", so
   * the runner must not repeat it.
   */
  privilege?: { connected: boolean; enableAttempted: boolean; output: string };
  /** Telnet only: the last few kilobytes of the device's own words. */
  transcript?: () => string;
};

export type StoredTransport = {
  host: string;
  /** `ssh` or `telnet`; anything else is treated as ssh. */
  protocol: string;
  port: number;
  username: string;
  password: string;
  hostKey: HostKey | null;
  /**
   * The privileged-mode secret. Telnet uses it during login (it is the only reader
   * of that stream); SSH is asked for it by the runner instead.
   */
  enableSecret?: string;
};

export type OpenedTransport = {
  session: CliSession;
  /** Which protocol actually answered, so it can be reported back truthfully. */
  protocol: 'ssh' | 'telnet';
};

/** The port each protocol is expected on, when nothing else is stored. */
export const DEFAULT_PORTS = { ssh: 22, telnet: 23 } as const;

export function normaliseProtocol(value: unknown): 'ssh' | 'telnet' {
  return String(value ?? '').toLowerCase() === 'telnet' ? 'telnet' : 'ssh';
}

export async function openTransport(
  target: StoredTransport,
  options: {
    allowFirstUse?: boolean;
    readyTimeoutMs?: number;
    recoveredCredentials?: boolean;
    /** Telnet only: the operator types the whole login (see `TelnetOptions.manualLogin`). */
    manualLogin?: boolean;
  } = {},
): Promise<OpenedTransport> {
  const protocol = normaliseProtocol(target.protocol);
  if (protocol === 'telnet') {
    const session = await openTelnetSession({
      host: target.host,
      port: target.port || DEFAULT_PORTS.telnet,
      username: target.username,
      password: target.password,
      enableSecret: target.enableSecret,
      /** The other stored secret, tried once if telnet refuses the password. */
      alternatePassword: target.enableSecret,
      readyTimeoutMs: options.readyTimeoutMs,
      /**
       * The terminal logs in with what the operator types.
       *
       * Only the terminal passes this: it is the screen where an account that could not be
       * stored is typed by hand, so the login must not be refused before it starts.
       */
      recoveredCredentials: options.recoveredCredentials,
      manualLogin: options.manualLogin,
    });
    return {
      protocol,
      session: {
        hostKey: null,
        exec: (command, timeoutMs) => session.exec(command, timeoutMs),
        shell: (columns, rows) => session.shell(columns, rows),
        close: () => session.close(),
        privilegedOnConnect: session.privileged,
        privilege: session.privilege,
        transcript: () => session.transcript(),
        /**
         * Passed through, not dropped.
         *
         * The terminal's recovery path reads these to know whether the login finished and which
         * account the device accepted; without them the terminal could not tell a completed
         * login from one still waiting at `Username:`.
         */
        transport: 'telnet' as const,
        /**
         * A getter, not a copy.
         *
         * The recovery login learns the account *after* the session is handed over, so a value
         * copied here would stay empty for ever and the terminal would report nothing to save.
         */
        get loginUsername() {
          return session.loginUsername ?? '';
        },
        noteTypedAccount: (username: string) => session.noteTypedAccount(username),
        loginSettled: () => session.loginSettled(),
        loginFailure: () => session.loginFailure(),
        waitingForAccount: () => session.waitingForAccount?.() ?? false,
        manual: session.manual === true,
      },
    };
  }
  const session: SshSession = await openSshSession({
    host: target.host,
    port: target.port || DEFAULT_PORTS.ssh,
    username: target.username,
    password: target.password,
    hostKey: target.hostKey,
    allowFirstUse: options.allowFirstUse ?? !target.hostKey,
    readyTimeoutMs: options.readyTimeoutMs ?? 15_000,
  });
  return { session, protocol };
}

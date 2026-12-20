import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { IPty } from 'node-pty';
import { DatabaseService } from '../database/database.service';
import { openSecret } from '../cameras/camera-crypto';
import { SshError, enterEnableMode, ensureCiscoPrivilege15, type SshSession, type SshShellChannel } from './ssh.client';
import { promptFromScreen } from './device-session';
import { DEFAULT_PORTS, normaliseProtocol, openTransport } from './transport';
import { TelnetError } from './telnet.client';

export type TerminalKind = 'local' | 'ssh';

export type TerminalSessionInfo = {
  id: string;
  kind: TerminalKind;
  title: string;
  protocol: string;
  host: string;
  port: number | null;
  shell: string;
  status: 'starting' | 'open' | 'closed' | 'failed';
  closeReason: string;
  deviceId: string | null;
  deviceName: string;
  branchName: string;
  ipAddress: string;
  openedAt: string;
  attached: boolean;
  createdAtMs: number;
};

type Runtime = {
  info: TerminalSessionInfo;
  /** Recent output, replayed to a client that attaches after the fact. */
  scrollback: string;
  /** Server-side record of everything the session produced, for the audit log. */
  log: WriteStream | null;
  loggedBytes: number;
  channel: SshShellChannel | null;
  /** Close the underlying SSH/Telnet transport as well as its interactive channel. */
  transportClose?: () => void;
  pty: IPty | null;
  listeners: Set<(message: unknown) => void>;
  /** Prevents operator keystrokes from interleaving with a structured switch operation. */
  inputLocked?: boolean;
  lastActivityMs: number;
  /** Close this session after a read over it that reported no problem (see `create`). */
  closeAfterRead?: boolean;
  /**
   * The console drives this session and the screen only watches.
   *
   * Reported requirement: a *Read device* has to do everything it needs first — log in with the
   * account and password from the settings (telnet), enter `en`, answer the enable password, and
   * only then read — and every one of those lines has to be *visible* in the mini terminal.
   *
   * A login performed by the transport is invisible by nature: it happens between the socket and
   * the state machine, and the terminal a client attaches to only starts receiving once the shell
   * exists. So for a watching session the login and `enable` are written into the session's own
   * transcript by `prologue()`, printed as lines with the password masked, and the keystrokes that
   * arrive from the screen are not forwarded — the console is typing, the operator is reading.
   */
  watch?: boolean;
  /** The line being typed on a hand-logged-in session, and how much output was already judged. */
  typedLine?: string;
  typedSeen?: number;
  close: (reason: string) => void;
  /**
   * A telnet login that is waiting for the operator to type the account.
   *
   * Reported: a telnet vty that asks for a username could not be reached at all once the form
   * stopped demanding one — the client refused before the terminal could help. In the terminal
   * the operator types the account and the password themselves, so the handshake is held open
   * and the keystrokes are routed to it; once the device accepts them, the account is known and
   * can be saved from that same session.
   */
  login?: {
    pendingAccount: boolean;
    typed: string;
    /** The account the device accepted, empty when none was needed or none worked. */
    username: string;
    /** True once the login is done, so the bridge stops intercepting keystrokes. */
    done: boolean;
    /**
     * True when the console does not log in at all: the operator types the username, the
     * password and `enable` on the screen, and every byte goes on the wire.
     */
    manual?: boolean;
    /** Feed the operator's keystrokes to the login while it is unfinished. */
    noteInput?: (data: string) => void;
    /**
     * Bytes typed before the device asked anything.
     *
     * The terminal opens the moment the login starts, and the greeting arrives a few
     * milliseconds later. An operator (or a fast paste) can type ahead of it; those bytes are
     * held here and put on the wire as soon as the device prints `Username:`, so they answer
     * the prompt they were meant for instead of being read as a command.
     */
    pendingWire?: string;
    session: SshSession & {
      transport?: string;
      loginUsername?: string;
      noteTypedAccount?: (username: string) => void;
      loginSettled?: () => boolean;
      /** Why the login stopped, once it stopped for good. */
      loginFailure?: () => string;
      /** True while the login waits for the operator to type the account. */
      waitingForAccount?: () => boolean;
    };
  };
};

/** A scrollback kept in memory per session; a reattach replays at most this much. */
const SCROLLBACK_LIMIT = 256 * 1024;
const LOG_LIMIT_BYTES = 8 * 1024 * 1024;
/** A detached session is kept for this long, then closed so nothing leaks. */
const DETACHED_TTL_MS = 30 * 60 * 1000;

const SHELLS_ALLOWED = ['powershell', 'pwsh', 'cmd', 'bash', 'sh'] as const;
export type ShellName = (typeof SHELLS_ALLOWED)[number];

/**
 * Local shells are a privilege, not a default.
 *
 * The application has no role model, so authorization cannot be "an
 * administrator asked for it". It is an explicit operator decision:
 *   HYPERFAMILY_LOCAL_SHELL=1            enable the feature at all
 *   HYPERFAMILY_LOCAL_SHELL_ALLOW=alice,bob   the only accounts allowed to use it
 * An empty allowlist denies everyone, and the feature is off unless the flag is
 * set. This keeps a local shell unreachable by accident on a shared server.
 */
export function localShellPolicy(): {
  enabled: boolean;
  allow: string[];
  platform: string;
  /** True when nobody was named, so every signed-in account on this host may use it. */
  allowAll: boolean;
} {
  const allow = (process.env.HYPERFAMILY_LOCAL_SHELL_ALLOW ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  /**
   * On the Windows installation this is on unless an operator turns it off.
   *
   * Reported requirement: *the Terminal page must be able to connect to PowerShell and Command
   * Prompt, and it must be active.* It was reachable in the UI and refused by the service, because
   * the feature needed two environment variables that a Windows install of this product never
   * sets — so the buttons were there and every press failed. Windows is the platform where this is
   * packaged (the service, the installer, one operator per machine), so it is enabled there by
   * default: `HYPERFAMILY_LOCAL_SHELL=0` still turns it off, and
   * `HYPERFAMILY_LOCAL_SHELL_ALLOW=alice,bob` still restricts it to those accounts.
   *
   * Everywhere else the old rule stands unchanged: off unless `HYPERFAMILY_LOCAL_SHELL=1` *and* at
   * least one account is named, because a server shared with other people must not hand out a
   * shell by accident.
   */
  const windowsDefault = process.platform === 'win32' && process.env.HYPERFAMILY_LOCAL_SHELL !== '0';
  return {
    enabled: windowsDefault || (process.env.HYPERFAMILY_LOCAL_SHELL === '1' && allow.length > 0),
    allow,
    platform: process.platform,
    allowAll: allow.length === 0 && windowsDefault,
  };
}

export function mayOpenLocalShell(username: string): boolean {
  const policy = localShellPolicy();
  if (!policy.enabled) return false;
  return policy.allowAll || policy.allow.includes(String(username).toLowerCase());
}

/**
 * Commands that are refused in a local session.
 *
 * This is a guard rail against a mis-click, not a sandbox: a real shell cannot be
 * made safe by pattern matching, which is why authorizing the shell is the
 * primary control and this list is the second. It is deliberately short and
 * limited to operations that destroy the host or the installation.
 */
const LOCAL_DENY_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /(^|[;&|]\s*)(format|diskpart)\b/i, reason: 'Disk formatting is refused from this terminal.' },
  { pattern: /\b(format-volume|Remove-Partition|Clear-Disk|Initialize-Disk)\b/i, reason: 'Disk management is refused from this terminal.' },
  { pattern: /\brm\s+(-[a-z]*[rf][a-z]*\s+)+(\/|\/\*|~|C:\\\\?)\s*$/i, reason: 'Refusing to delete a filesystem root.' },
  { pattern: /\bRemove-Item\b[^\n]*-Recurse[^\n]*\b(C:\\|\/)\s*$/i, reason: 'Refusing a recursive delete of a filesystem root.' },
  { pattern: /\b(shutdown|Restart-Computer|Stop-Computer)\b/i, reason: 'Power commands are refused from this terminal.' },
];

/**
 * The device's own screen ends at a CLI prompt — `Switch#`, `core-sw-1>`.
 *
 * This is the evidence that a login is *over*, whatever the handshake believes: a hand-typed
 * login never settles the console's state machine (nothing drove it), and a login whose account
 * was typed around the state machine leaves it waiting for ever. The prompt on screen is the
 * device saying "ask me for commands", and it is what turns the reported *"the terminal answers
 * that it is still stuck in the login section"* into a working terminal. A screen waiting at
 * `Username:` or `Password:` does not match: those end in a colon, never in `#` or `>`.
 */
const SCREEN_AT_PROMPT = /(?:^|[\r\n])[^\r\n]{0,64}?[>#][ \t]*$/;

/** The tail of the screen ends at a login prompt (`Username:`, `User Name:`, `login:`). */
const SCREEN_AT_LOGIN = /(?:user\s*name|username|login|user)\s*[:：]\s*$/i;

@Injectable()
export class TerminalService implements OnModuleInit {
  private readonly logger = new Logger('Terminal');
  private readonly sessions = new Map<string, Runtime>();
  private sweeper?: NodeJS.Timeout;

  constructor(private readonly db: DatabaseService) {}

  /**
   * A terminal is a process. If the service restarted, the rows that still say
   * `open` describe processes that no longer exist, and a client attaching to one
   * would be told it is unavailable. They are closed here, once, with the reason,
   * so the list reflects reality instead of the last run.
   */
  onModuleInit(): void {
    const stale = this.db.connection
      .prepare("SELECT id FROM terminal_sessions WHERE status IN ('starting', 'open')")
      .all() as { id: string }[];
    if (stale.length) {
      this.db.connection
        .prepare(
          `UPDATE terminal_sessions
              SET status = 'closed', close_reason = 'The service restarted while this session was open.',
                  closed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE status IN ('starting', 'open')`,
        )
        .run();
      this.logger.log(`Closed ${stale.length} terminal session(s) left open by the previous run.`);
    }
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref?.();
  }

  private logDirectory(): string {
    const base = process.env.PROGRAMDATA
      ? join(process.env.PROGRAMDATA, 'HyperFamily', 'Infrastructure')
      : join(homedir(), '.hyperfamily', 'infrastructure');
    return join(process.env.HYPERFAMILY_TERMINAL_LOG_DIR ?? base, 'terminal-logs');
  }

  /**
   * Remember the lines the operator typed on a hand-logged-in session.
   *
   * Reported need: type the login by hand once, then have the console collect everything from that
   * session. A read has to ask for a table under *some* command name, and a release that does not
   * have that name answers `% Invalid input`. The lines typed here are the evidence of what this
   * device actually understands: what it accepted is remembered, per device, as an example for
   * that command's family, so the read can use it and the next read needs no terminal at all.
   *
   * Only complete lines are kept, only long enough to be a command, and never a line that looks
   * like a credential — a password typed at `Password:` must not end up in a table.
   */
  private noteTypedCommand(runtime: Runtime, data: string): void {
    const deviceId = runtime.info.deviceId;
    if (!deviceId) return;
    const buffer = (runtime.typedLine ?? '') + data;
    const lines = buffer.split(/\r\n|\r|\n/);
    runtime.typedLine = lines.pop() ?? '';
    /**
     * Only what the device said *since the line before this batch*.
     *
     * Judging a line by output that arrived before it was typed would read an earlier refusal as
     * this line's answer. The window is closed here and reopened by the next keystroke.
     */
    const accepted = runtime.scrollback.slice(runtime.typedSeen ?? 0);
    runtime.typedSeen = runtime.scrollback.length;
    for (const line of lines) {
      const command = line.trim();
      /**
       * A command, not a credential.
       *
       * The password prompt is answered with the stored secret, but a mistyped one, or a session
       * where the console does not answer at all, means arbitrary text can arrive here. A line is
       * only considered when it starts with a word a CLI uses to *read* something and is made of
       * plain command characters.
       */
      if (!/^(show|display|sh)\s+[a-z0-9][a-z0-9 .\/-]*$/i.test(command) || command.length > 80) continue;
      /** The device refused it: not a command this release has. */
      if (/% *(invalid input|incomplete command|ambiguous command|unrecognized)/i.test(accepted)) continue;
      this.rememberCommand(deviceId, command);
    }
  }

  /** Merge one accepted command into the device's learned list. */
  private rememberCommand(deviceId: string, command: string): void {
    const row = this.db.connection
      .prepare('SELECT learned_commands_json AS learned FROM device_services WHERE device_id = ?')
      .get(deviceId) as { learned: string } | undefined;
    let learned: { prefix: string; command: string }[] = [];
    try {
      const parsed = JSON.parse(row?.learned || '[]');
      if (Array.isArray(parsed)) learned = parsed.filter((entry) => typeof entry?.prefix === 'string' && typeof entry?.command === 'string');
    } catch {
      learned = [];
    }
    // The family of the command is its first two words: `show mac …` is the forwarding table.
    const prefix = command.toLowerCase().split(' ').slice(0, 2).join(' ');
    const existing = learned.find((entry) => entry.prefix === prefix);
    if (existing?.command === command) return;
    const next = [...learned.filter((entry) => entry.prefix !== prefix), { prefix, command }].slice(-40);
    this.db.connection
      .prepare(
        `INSERT INTO device_services (device_id, learned_commands_json, updated_at)
         VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(device_id) DO UPDATE SET learned_commands_json = excluded.learned_commands_json,
           updated_at = excluded.updated_at`,
      )
      .run(deviceId, JSON.stringify(next));
  }

  private append(runtime: Runtime, chunk: string): void {
    runtime.scrollback = (runtime.scrollback + chunk).slice(-SCROLLBACK_LIMIT);
    if (!runtime.log) return;
    if (runtime.loggedBytes + Buffer.byteLength(chunk) > LOG_LIMIT_BYTES) {
      runtime.log.write('\r\n[log truncated]\r\n');
      runtime.log.end();
      runtime.log = null;
      return;
    }
    runtime.loggedBytes += Buffer.byteLength(chunk);
    runtime.log.write(chunk);
  }

  private finish(id: string, reason: string, status: 'closed' | 'failed'): void {
    const runtime = this.sessions.get(id);
    if (!runtime) return;
    runtime.info.status = status;
    runtime.info.closeReason = reason;
    runtime.channel?.close();
    runtime.transportClose?.();
    runtime.pty?.kill();
    runtime.log?.end();
    runtime.log = null;
    this.db.connection
      .prepare("UPDATE terminal_sessions SET status = ?, close_reason = ?, closed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
      .run(status, reason.slice(0, 400), id);
    for (const listener of runtime.listeners) {
      try {
        listener({ type: 'exit', reason, status });
      } catch {
        // A broken socket must not stop the other listeners or leak the session.
      }
    }
    runtime.listeners.clear();
  }

  private register(runtime: Runtime): void {
    // Retire one idle/failed session before refusing a new session. finish() must
    // run while the old runtime is still in the map so its channel, PTY, log and
    // database row are actually closed; deleting it first would skip cleanup.
    if (this.sessions.size >= 24) {
      const oldest = [...this.sessions.values()]
        .filter((entry) => entry.info.status === 'closed' || entry.info.status === 'failed')
        .sort((left, right) => left.info.createdAtMs - right.info.createdAtMs)[0];
      if (oldest) {
        this.finish(oldest.info.id, 'Session expired.', 'closed');
        this.sessions.delete(oldest.info.id);
      }
    }

    // Do not grow without bound when all existing sessions are still active.
    if (this.sessions.size >= 24) {
      const reason = 'The terminal has reached its 24-session limit. Close an existing session and retry.';
      runtime.info.status = 'failed';
      runtime.info.closeReason = reason;
      runtime.channel?.close();
      runtime.transportClose?.();
      runtime.pty?.kill();
      runtime.log?.end();
      runtime.log = null;
      this.db.connection
        .prepare("UPDATE terminal_sessions SET status = 'failed', close_reason = ?, closed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
        .run(reason, runtime.info.id);
      throw new ConflictException(reason);
    }
    this.sessions.set(runtime.info.id, runtime);
  }

  private sweep(): void {
    const now = Date.now();
    for (const [id, runtime] of this.sessions) {
      const idle = runtime.info.status === 'closed' || runtime.info.status === 'failed';
      const detached = runtime.listeners.size === 0 && now - runtime.lastActivityMs > DETACHED_TTL_MS;
      if (idle && now - runtime.info.createdAtMs > DETACHED_TTL_MS) this.sessions.delete(id);
      else if (detached) this.finish(id, 'The session was closed after 30 minutes without a client.', 'closed');
    }
  }

  /** Fill in the inventory fields the terminal header shows. */
  /**
   * The connection this session will use: the inventory's, with anything typed for it this once.
   *
   * `overrides` is what the operator typed in the switch's settings pop-up — the protocol, the
   * account, the password and the enable secret — and it applies to *this session only*. Nothing
   * here writes to the database: a session opened with a hand-typed password must not silently
   * replace the stored one for every later read. A field that is not given falls back to the
   * stored value, so the pop-up can change one thing without losing the rest.
   */
  private deviceInfo(
    deviceId: string,
    manual = false,
    overrides?: { protocol?: string; username?: string; password?: string; enableSecret?: string },
  ): {
    name: string; branchName: string; ip: string; port: number; protocol: 'ssh' | 'telnet';
    username: string; password: string; hostKey: { algorithm: string; base64: string } | null;
    title: string;
    vendor: string;
    /** No stored login is used: the operator types it (telnet only). */
    manual?: boolean;
    /** The privileged-mode secret to use for this session, from the stored row or the override. */
    enableSecret?: string;
  } {
    const device = this.db.connection
      .prepare(
        `SELECT d.id, d.name, d.management_ip, d.device_type, b.name AS branch_name
           FROM devices d JOIN branches b ON b.id = d.branch_id WHERE d.id = ?`,
      )
      .get(deviceId) as { id: string; name: string; management_ip: string; device_type: string; branch_name: string } | undefined;
    if (!device) throw new NotFoundException('Device not found.');
    if (device.device_type !== 'switch') throw new BadRequestException('Only registered switches can be opened in a terminal.');
    const credentials = this.db.connection.prepare('SELECT * FROM device_credentials WHERE device_id = ?').get(deviceId) as
      | {
          username: string; password_ciphertext: string; password_iv: string; password_tag: string;
          ssh_port: number; host_key_base64: string; host_key_algorithm: string; protocol?: string;
          enable_ciphertext?: string; enable_iv?: string; enable_tag?: string; vendor?: string;
        }
      | undefined;
    /**
     * Telnet may have no username: the line password is the credential. SSH cannot — the
     * transport hands the account to ssh2 — so only that combination is refused.
     */
    const typedProtocol = overrides?.protocol === undefined ? undefined : normaliseProtocol(overrides.protocol);
    const protocol = typedProtocol ?? normaliseProtocol(credentials?.protocol);
    /**
     * A manual login needs nothing stored.
     *
     * The operator types it, so refusing to open the screen because no credential is saved
     * would be the dead end this path exists to remove — it is the way back in when the saved
     * password is wrong, the account is unknown, or the vty has just been reconfigured.
     */
    if (manual) {
      if (!device.management_ip) throw new BadRequestException('This switch has no management address in the inventory.');
      return {
        name: device.name,
        branchName: device.branch_name,
        ip: device.management_ip,
        port: credentials?.ssh_port ?? DEFAULT_PORTS.telnet,
        protocol,
        vendor: credentials?.vendor ?? 'auto',
        username: overrides?.username ?? credentials?.username ?? '',
        password: '',
        hostKey: null,
        enableSecret: overrides?.enableSecret ?? '',
        title: `${device.name} (${device.management_ip})`,
        manual: true,
      };
    }
    /**
     * A typed login is a login.
     *
     * The settings pop-up exists so the operator can type the account, the password and the
     * enable secret and then press *Read switch* without anything being saved first, so a typed
     * username satisfies the requirement that would otherwise refuse the session.
     */
    const username = overrides?.username ?? credentials?.username ?? '';
    if (!overrides?.password && (!credentials || (!credentials.username && protocol !== 'telnet'))) {
      throw new BadRequestException(
        protocol === 'telnet'
          ? 'Register the telnet password for this switch before opening a terminal.'
          : 'Register SSH credentials for this switch before opening a terminal.',
      );
    }
    if (overrides?.password && !username && protocol !== 'telnet') {
      throw new BadRequestException('An SSH login needs a username as well as a password.');
    }
    if (!device.management_ip) throw new BadRequestException('This switch has no management address in the inventory.');
    const password =
      overrides?.password ??
      (credentials
        ? openSecret({
            ciphertext: credentials.password_ciphertext,
            iv: credentials.password_iv,
            tag: credentials.password_tag,
          })
        : '');
    if (!password) throw new BadRequestException('The stored password could not be read; re-enter it first.');
    const storedEnable =
      credentials?.enable_ciphertext
        ? openSecret({
            ciphertext: credentials.enable_ciphertext,
            iv: credentials.enable_iv ?? '',
            tag: credentials.enable_tag ?? '',
          })
        : '';
    return {
      name: device.name,
      branchName: device.branch_name,
      ip: device.management_ip,
      port: credentials?.ssh_port ?? DEFAULT_PORTS[protocol],
      protocol,
      vendor: credentials?.vendor ?? 'auto',
      username,
      password,
      hostKey: credentials?.host_key_base64
        ? { algorithm: credentials.host_key_algorithm, base64: credentials.host_key_base64 }
        : null,
      enableSecret: overrides?.enableSecret ?? storedEnable,
      title: `${device.name} (${device.management_ip})`,
    };
  }

  private async openSsh(
    deviceId: string,
    actor: { id: string; username: string },
    clientIp: string,
    columns: number,
    rows: number,
    manual = false,
    overrides?: { protocol?: string; username?: string; password?: string; enableSecret?: string },
    closeAfterRead = false,
    watch = false,
  ): Promise<Runtime> {
    const target = this.deviceInfo(deviceId, manual === true, overrides);
    /**
     * A hand-typed login is a telnet idea only.
     *
     * SSH hands the account to the server during the protocol's own authentication, before any
     * shell exists, so there is no prompt on this screen to type into. Saying that plainly beats
     * opening a session that could never log in.
     */
    if (manual && target.protocol !== 'telnet') {
      throw new BadRequestException(
        'A hand-typed login needs telnet: SSH authenticates before the terminal exists. Use the saved credentials for this switch, or switch its connection type to telnet.',
      );
    }
    const info: TerminalSessionInfo = {
      id: randomUUID(),
      kind: 'ssh',
      title: target.title,
      // The kind stays `ssh` for the terminal session record (it is the remote-CLI
      // kind, not a protocol), while the protocol is whatever the device is stored
      // with. Telnet sessions are labelled honestly in the session list.
      protocol: target.protocol,
      host: target.ip,
      port: target.port,
      shell: '',
      status: 'starting',
      closeReason: '',
      deviceId,
      deviceName: target.name,
      branchName: target.branchName,
      ipAddress: target.ip,
      openedAt: new Date().toISOString(),
      attached: false,
      createdAtMs: Date.now(),
    };

    mkdirSync(this.logDirectory(), { recursive: true });
    const logPath = join(this.logDirectory(), `${info.id}.log`);
    const runtime: Runtime = {
      info,
      scrollback: '',
      log: createWriteStream(logPath, { flags: 'a', mode: 0o600 }),
      loggedBytes: 0,
      channel: null,
      pty: null,
      listeners: new Set(),
      lastActivityMs: Date.now(),
      closeAfterRead,
      watch,
      close: (reason) => this.finish(info.id, reason, 'closed'),
    };

    let session: SshSession;
    try {
      /**
       * Telnet logins are started in *recovery* mode: a device that asks for an account the
       * console does not have must not be refused here, because this is the screen where the
       * operator can type it. The shell channel is opened first, so what the device says at the
       * prompt is on screen and the keystrokes have somewhere to go.
       */
      const telnetRecovery = target.protocol === 'telnet';
      let opened: { session: SshSession; bridge: NonNullable<Runtime['login']> } | null = null;
      if (telnetRecovery) {
        opened = await this.openTelnetForTerminal(target, runtime, manual);
        session = opened.session;
        runtime.login = opened.bridge;
      } else {
        session = (
          await openTransport(
            {
              host: target.ip,
              port: target.port,
              username: target.username,
              password: target.password,
              protocol: target.protocol,
              hostKey: target.hostKey,
              /** Used by the runner's own `enable` step (SSH asks for it after the shell opens). */
              enableSecret: target.enableSecret,
            },
            { allowFirstUse: !target.hostKey },
          )
        ).session;
      }
    } catch (error) {
      runtime.log?.end();
      /**
       * Report the transport's own reason.
       *
       * Both transports throw an error that already says what happened ("the device
       * rejected the stored username or password", "nothing is listening on that
       * address and port", "the device closed the connection before the login
       * completed"). Flattening them into "<PROTOCOL> connection failed." threw that
       * away and is exactly the message the operator could do nothing with.
       */
      const message =
        error instanceof SshError || error instanceof TelnetError
          ? error.message
          : `${target.protocol.toUpperCase()} connection failed: ${error instanceof Error ? error.message : String(error)}`;
      info.status = 'failed';
      info.closeReason = message;
      this.db.connection
        .prepare(
          `INSERT INTO terminal_sessions (id, kind, device_id, title, protocol, host, port, actor_user_id, status, close_reason, client_ip, log_path)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(info.id, 'ssh', deviceId, info.title, 'ssh', target.ip, target.port, actor.id, 'failed', message, clientIp, '');
      throw new BadRequestException(message);
    }

    if (!target.hostKey && session.hostKey) {
      // First use pins the key, exactly as the probe does.
      this.db.connection
        .prepare('UPDATE device_credentials SET host_key_base64 = ?, host_key_algorithm = ? WHERE device_id = ?')
        .run(session.hostKey.base64, session.hostKey.algorithm, deviceId);
    }

    runtime.transportClose = () => session.close();
    let channel: SshShellChannel;
    try {
      channel = await session.shell(columns, rows);
    } catch (error) {
      // A transport that authenticated but could not open a shell is still a failed
      // session; close the underlying client and its log before returning the error.
      runtime.transportClose?.();
      runtime.log?.end();
      const message =
        error instanceof SshError || error instanceof TelnetError
          ? error.message
          : `The ${target.protocol.toUpperCase()} shell could not be opened: ${error instanceof Error ? error.message : String(error)}`;
      info.status = 'failed';
      info.closeReason = message;
      this.db.connection
        .prepare(
          `INSERT INTO terminal_sessions (id, kind, device_id, title, protocol, host, port, actor_user_id, status, close_reason, client_ip, log_path)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(info.id, 'ssh', deviceId, info.title, target.protocol, target.ip, target.port, actor.id, 'failed', message, clientIp, '');
      throw new BadRequestException(message);
    }
    runtime.channel = channel;
    runtime.info.status = 'open';
    const openedChannel = channel;
    openedChannel.onData((chunk) => {
      this.append(runtime, chunk);
      for (const listener of runtime.listeners) {
        try {
          listener({ type: 'data', data: chunk });
        } catch {
          // collected below by the attach handler
        }
      }
    });
    openedChannel.onClose((reason) => {
      this.finish(info.id, reason, 'closed');
      session.close();
    });

    /**
     * The transcript of what the console did to get here, printed before anyone attaches.
     *
     * Reported requirement: the mini terminal must show the login and the `enable`, not only the
     * tables. Everything below happened while the screen did not exist, so it is written down as
     * it is done and kept in the scrollback — which is what an attach replays.
     */
    if (watch) {
      const telnetPrivilege = (session as unknown as {
        privilege?: { enableAttempted?: boolean };
      }).privilege;
      for (const line of this.prologue(target, manual, Boolean(telnetPrivilege?.enableAttempted))) {
        this.append(runtime, `${line}\r\n`);
      }
      /**
       * Authentication has finished before this point on SSH. Telnet performs its initial login
       * and enable attempt in one handshake, but IOS can stop at privilege 8 while showing `#`.
       * The level check below runs only after the live screen is at a CLI prompt, then raises it to
       * 15 if needed; it does not race an unfinished username/password exchange.
       */
      /**
       * A `#` alone does not prove IOS privilege 15. This device can show `#` at level 8,
       * so read the numeric level and explicitly run `enable` when the account needs elevation.
       * The command itself also leaves a fresh prompt below the prologue; the operator should not
       * have to press Enter just to get the first usable prompt.
       */
      const telnetTail = this.screenTail(runtime);
      const telnetLoginReady = !runtime.login || (
        SCREEN_AT_PROMPT.test(telnetTail) &&
        !SCREEN_AT_LOGIN.test(telnetTail) &&
        !runtime.login.session.loginFailure?.()
      );
      if (!manual && telnetLoginReady && target.protocol === 'telnet' && target.vendor === 'cisco_iosxe') {
        const outcome = await ensureCiscoPrivilege15(
          runtime.channel,
          target.enableSecret ?? '',
          promptFromScreen(runtime.channel.recent()),
          12_000,
        );
        if (!outcome.entered && (outcome.level === null || target.enableSecret)) {
          this.append(
            runtime,
            '\u001b[33m[privilege 15 was not confirmed; type en and the enable password on this screen]\u001b[0m\r\n',
          );
        }
      } else if (target.protocol !== 'telnet') {
        if (target.enableSecret) {
          const outcome = await enterEnableMode(runtime.channel, target.enableSecret, /#\s*$/, 12_000);
          if (outcome.entered) {
            this.append(runtime, '\u001b[90m[in enable mode]\u001b[0m\r\n');
            // Some SSH CLIs open the shell without painting the privileged prompt until one empty
            // line is submitted. enterEnableMode only nudges while it is negotiating; redraw after
            // it has confirmed the prompt so the sidebar can see it immediately on first open.
            runtime.channel.write('\r');
          } else {
            this.append(
              runtime,
              '\u001b[33m[the enable password was not accepted — the session is not privileged; type en and the password on this screen]\u001b[0m\r\n',
            );
          }
        } else {
          // SSH authentication is complete, but some switches wait for an empty line before
          // displaying their first prompt. Nudge only SSH; TELNET's login flow is unchanged.
          runtime.channel.write('\r');
        }
      } else if (!manual && telnetLoginReady && target.protocol === 'telnet') {
        // The login output and the transcript notes were produced at different times. Redraw the
        // device prompt after the notes so the terminal starts ready for the first command.
        runtime.channel.write('\r');
      }
    }

    this.db.connection
      .prepare(
        `INSERT INTO terminal_sessions (id, kind, device_id, title, protocol, host, port, actor_user_id, status, client_ip, log_path)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(info.id, 'ssh', deviceId, info.title, target.protocol, target.ip, target.port, actor.id, 'open', clientIp, logPath);
    this.audit(actor.id, 'terminal.opened', info.id, { kind: 'ssh', deviceId, clientIp });

    this.register(runtime);
    return runtime;
  }

  /**
   * What the console did to reach a prompt, as lines the operator can read.
   *
   * Telnet account/password lines reflect the saved login; `en` and its secret are shown only if
   * the login handshake actually attempted them. IOS privilege is checked from the numeric level
   * after login, because a `#` prompt can still mean level 8. SSH has no login prompt (the account
   * is handed over during authentication), so its transcript starts with the enable step.
   *
   * Both passwords are printed as `[password sent]`. The *commands* are the record — that is the
   * requirement — and a secret on a shared screen is how it ends up in a screenshot; the enable
   * secret is never stored in this string either, so it cannot leak through the session log.
   */
  private prologue(
    target: { protocol: string; username: string; enableSecret?: string },
    manual = false,
    telnetEnableAttempted = false,
  ): string[] {
    if (manual) return ['\u001b[90m[manual login: everything on this screen is typed by you]\u001b[0m'];
    const lines: string[] = [];
    const protocol = String(target.protocol).toLowerCase() === 'telnet' ? 'telnet' : 'ssh';
    /**
     * The account is named, because it is what was used.
     *
     * Reported requirement, in the operator's own order: over SSH the connection is made with the
     * username and the password from the settings, and *then* `en` and the enable password run
     * before any command. SSH hands the account over during the protocol's own authentication, so
     * there is no login line to show — naming it is the only way the transcript says which account
     * got in. Telnet shows the username as a typed line because the device really asks for it.
     */
    lines.push(
      protocol === 'telnet'
        ? '\u001b[90m[logging in over TELNET]\u001b[0m'
        : `\u001b[90m[logging in over SSH${target.username ? ` with the stored account ${target.username}` : ''}]\u001b[0m`,
    );
    if (protocol === 'telnet') {
      if (target.username) lines.push(target.username);
      lines.push('[password sent]');
      if (telnetEnableAttempted) {
        lines.push('en');
        if (target.enableSecret) lines.push('[enable password sent]');
      }
      // A `#` at a lower IOS privilege level does not mean the Telnet handshake
      // attempted enable; the live privilege check below determines that.
    } else {
      lines.push('en');
      if (target.enableSecret) lines.push('[enable password sent]');
    }
    return lines;
  }

  /**
   * A telnet terminal that can complete its own login from the keyboard.
   *
   * Reported, twice: telnet would not let the console in — first because the form demanded an
   * account, then, once it stopped demanding one, because the device asked for an account the
   * console did not have. The terminal is the one place where that account exists: the operator
   * knows it and types it. So the telnet login here is opened in *recovery* mode:
   *
   *   - the session is created with `recoveredCredentials`, so it does not refuse an empty
   *     username but waits;
   *   - the shell channel is opened immediately, so the device's prompts are on screen;
   *   - while the login is unfinished, keystrokes go to the login state machine as well as to
   *     the screen. The username is collected here (a line at a time) and passed back with
   *     `noteTypedAccount()`; the password, if the device asks for one after the account, is the
   *     stored one and is answered by the same state machine;
   *   - the account the device accepted is kept on the runtime, so `saveLoginAccount()` can store
   *     it and the next read needs no hand-holding.
   *
   * A password typed by the operator would be simpler, but it would be a second secret to hold in
   * memory and log; the stored password is the one thing we already have, and the account is the
   * one thing we do not.
   */
  private async openTelnetForTerminal(
    target: {
      ip: string;
      port: number;
      username: string;
      password: string;
      hostKey: { algorithm: string; base64: string } | null;
      /** The privileged-mode secret, when the pop-up or the stored row supplies one. */
      enableSecret?: string;
    },
    runtime: Runtime,
    manual = false,
  ): Promise<{
    session: SshSession;
    bridge: NonNullable<Runtime['login']>;
  }> {
    const opened = await openTransport(
      {
        host: target.ip,
        port: target.port,
        username: target.username,
        password: target.password,
        protocol: 'telnet',
        hostKey: target.hostKey,
        /**
         * Telnet can attempt enable as part of the login handshake when it lands at `>`.
         * Cisco IOS may instead land at `#` below privilege 15; after the handshake settles, the
         * watching terminal checks `show privilege` and performs a second, explicit elevation if
         * necessary. The login reader itself stays untouched.
         */
        enableSecret: target.enableSecret,
      },
      /**
       * The login resolves at a prompt. On a password-only vty that happens without the
       * operator; on a `login local` vty it waits at `Username:` and the bridge below supplies
       * the answer from the keyboard.
       */
      manual
        ? /**
           * A manual login: no handshake at all. The session resolves on connect and every prompt
           * — `Username:`, `Password:`, `enable` — is answered by the operator's keyboard.
           */
          { allowFirstUse: true, readyTimeoutMs: 120_000, manualLogin: true }
        : { allowFirstUse: true, recoveredCredentials: true, readyTimeoutMs: 120_000 },
    );
    const session = opened.session;
    const channel = await session.shell(120, 32);
    const telnet = session as unknown as {
      loginUsername?: string;
      noteTypedAccount?: (username: string) => void;
      loginSettled?: () => boolean;
      loginFailure?: () => string;
      waitingForAccount?: () => boolean;
    };
    const bridge: NonNullable<Runtime['login']> = {
      pendingAccount: false,
      typed: '',
      username: '',
      done: false,
      /** The console does not drive this one; `input()` writes straight to the device. */
      manual,
      session: session as NonNullable<Runtime['login']>['session'],
    };
    /**
     * The account is typed into the terminal, so it is captured from the operator's own input
     * rather than asked for again: one line ends the account, and the stored password follows.
     */
    bridge.pendingWire = '';
    /**
     * Answer `Username:` with what the operator typed, once the device actually asks.
     *
     * Nothing is written ahead of the prompt: a line sent before it would be read as a command
     * by the device. Once the prompt is here, the buffered line goes on the wire (the screen
     * shows it, and the device answers it) and the login state machine is told which account it
     * was, so it can answer the password that follows with the stored one.
     */
    const pump = () => {
      if (bridge.done) return;
      const tail = (channel.recent?.() ?? '').slice(-400);
      /**
       * The device rests at its CLI prompt: nothing is being asked, so a line typed while the
       * login was still running belongs on the wire now. The flush happens on the data event
       * that carries the prompt itself, so the line lands the moment the login is over.
       */
      if (SCREEN_AT_PROMPT.test(tail)) {
        const held = bridge.pendingWire ?? '';
        bridge.pendingWire = '';
        bridge.typed = '';
        if (held) channel.write(held);
        return;
      }
      /** The handshake is answering the device: the operator's lines wait their turn. */
      if (!telnet.waitingForAccount?.()) return;
      const buffered = bridge.pendingWire ?? '';
      if (!buffered) return;
      /**
       * The device is asking: bytes go out as they are typed.
       *
       * Reported: typing the account into the terminal showed nothing until Enter — the line was
       * held for a prompt that was already on screen, so the device's own echo (what paints a
       * real terminal) never came and the screen looked dead. While the screen rests at
       * `Username:` every byte is written immediately, the echo paints the account as it is
       * typed, and the line ending hands the line to the handshake (`noteTypedAccount`), which
       * answers the password that follows with the stored one.
       */
      if (SCREEN_AT_LOGIN.test(tail.slice(-160))) {
        const newline = buffered.search(/[\r\n]/);
        if (newline === -1) {
          channel.write(buffered);
          bridge.typed = (bridge.typed ?? '') + buffered;
          bridge.pendingWire = '';
          return;
        }
        const head = buffered.slice(0, newline);
        const ending = buffered[newline] === '\r' && buffered[newline + 1] === '\n' ? '\r\n' : buffered[newline];
        channel.write(head + ending);
        const line = `${bridge.typed ?? ''}${head}`.trim();
        bridge.typed = '';
        bridge.pendingWire = buffered.slice(newline + ending.length);
        if (line) telnet.noteTypedAccount?.(line);
        if (bridge.pendingWire) pump();
        return;
      }
      const end = buffered.search(/[\r\n]/);
      if (end === -1) return;
      const line = buffered.slice(0, end).trim();
      // Everything up to and including the line's ending is answered; the rest waits its turn.
      let rest = buffered.slice(end);
      rest = rest.replace(/^[\r\n]+/, '');
      bridge.pendingWire = rest;
      if (!line) {
        pump();
        return;
      }
      channel.write(line + '\r\n');
      telnet.noteTypedAccount?.(line);
    };
    channel.onData(() => pump());
    /**
     * The prompt may already be here.
     *
     * The session is handed over the moment the login reaches `Username:`, so the greeting is
     * usually in the stream before this screen exists — nothing new would arrive to trigger the
     * pump, and a typed account would sit in the buffer while the device waited.
     */
    pump();

    const noteInput = (data: string) => {
      if (bridge.done) return;
      /**
       * While the login is unfinished the typed bytes wait for the prompt instead of going
       * straight out: a line written before `Username:` arrives is read by the device as a
       * command. The caller only hands bytes here while the handshake is still running, or
       * when the device is asking for the account again after a settle — both are the
       * pump's to hold, to flush at the prompt, or to answer live at `Username:`. (This
       * path used to *drop* settled input, and `deliver` used to route settled keystrokes
       * here whenever the echo of the previous one broke the prompt match — together they
       * froze a telnet screen after a single character.)
       */
      bridge.pendingWire = (bridge.pendingWire ?? '') + data.slice(0, 4096);
      /** The prompt is usually already on screen, so a complete line goes out at once. */
      pump();
    };
    /**
     * The session tells us when it is in. Until then the channel is not a shell yet — a read
     * taken before that would type into a login prompt — so the mark is read lazily, when the
     * operator presses the read button.
     */
    bridge.noteInput = noteInput;
    bridge.session = session as NonNullable<Runtime['login']>['session'];
    return { session, bridge };
  }

  /**
   * The account a telnet terminal managed to log in with, so it can be stored.
   *
   * Refused, with the step it is stuck on, while the login is still open: saving an empty
   * account there would write nothing and leave the operator believing it was stored. A
   * password-only login legitimately has no account, and that is said in its own words.
   */
  loginAccount(sessionId: string, actorId: string): { username: string; deviceId: string } {
    const runtime = this.requireOwned(sessionId, actorId);
    const login = runtime.login;
    if (!login) {
      throw new BadRequestException('Only a telnet session logs in with an account typed in the terminal.');
    }
    /**
     * Settled by the handshake — or by the device's own prompt on screen.
     *
     * A hand-typed login never settles the console's state machine (nothing drove it), so the
     * screen is the evidence: at `Username:` the login is genuinely unfinished and the refusal
     * stands; at a CLI prompt it is over and the account can be stored.
     */
    const atLogin = SCREEN_AT_LOGIN.test(this.screenTail(runtime));
    const settled = ((login.session.loginSettled?.() ?? false) || login.done || this.atPrompt(runtime)) && !atLogin;
    if (!settled) {
      const failure = login.session.loginFailure?.() ?? '';
      throw new BadRequestException(
        failure
          ? `This terminal could not log in: ${failure}`
          : 'This terminal is still at its login prompt: finish the login in the terminal (type the account, then the password), then save it.',
      );
    }
    /** The handshake's account, or the one captured from the operator's own typing. */
    const accepted = login.session.loginUsername || login.username;
    if (!accepted) {
      throw new BadRequestException(
        'This login used a line password, so the device never asked for a username — there is no account to save.',
      );
    }
    login.done = true;
    login.username = accepted;
    return { username: accepted, deviceId: runtime.info.deviceId ?? '' };
  }

  private openLocal(actor: { id: string; username: string }, clientIp: string, shell: ShellName, columns: number, rows: number): Runtime {
    if (!mayOpenLocalShell(actor.username)) {
      throw new ForbiddenException(
        'A local shell is not enabled for this account. Set HYPERFAMILY_LOCAL_SHELL=1 and list the account in HYPERFAMILY_LOCAL_SHELL_ALLOW (on Windows it is on unless HYPERFAMILY_LOCAL_SHELL=0, and this account was not named in the allow list).',
      );
    }
    if (!(SHELLS_ALLOWED as readonly string[]).includes(shell)) {
      throw new BadRequestException('Unsupported shell.');
    }
    if (process.platform === 'win32' && (shell === 'bash' || shell === 'sh')) {
      throw new BadRequestException('Only PowerShell and Command Prompt are available on this host.');
    }
    if (process.platform !== 'win32' && (shell === 'powershell' || shell === 'pwsh' || shell === 'cmd')) {
      throw new BadRequestException('Only a POSIX shell is available on this host.');
    }

    // Required lazily: node-pty is a native module and must not break a backend
    // that never opens a local shell (for example on a host without a prebuild).
    let pty: typeof import('node-pty');
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      pty = require('node-pty') as typeof import('node-pty');
    } catch (error) {
      throw new BadRequestException(
        'The local terminal component is not available on this installation: ' + (error as Error).message,
      );
    }

    const command =
      shell === 'cmd'
        ? { file: process.env.ComSpec ?? 'cmd.exe', args: [] as string[] }
        : shell === 'powershell'
          ? { file: 'powershell.exe', args: ['-NoLogo'] }
          : shell === 'pwsh'
            ? { file: 'pwsh', args: ['-NoLogo'] }
            : { file: process.env.SHELL ?? '/bin/bash', args: ['-l'] };

    const id = randomUUID();
    const title = `${shell === 'cmd' ? 'Command Prompt' : shell === 'sh' || shell === 'bash' ? 'Shell' : 'PowerShell'} — ${actor.username}`;
    mkdirSync(this.logDirectory(), { recursive: true });
    const logPath = join(this.logDirectory(), `${id}.log`);
    const runtime: Runtime = {
      info: {
        id,
        kind: 'local',
        title,
        protocol: 'local',
        host: '',
        port: null,
        shell,
        status: 'open',
        closeReason: '',
        deviceId: null,
        deviceName: '',
        branchName: '',
        ipAddress: '',
        openedAt: new Date().toISOString(),
        attached: false,
        createdAtMs: Date.now(),
      },
      scrollback: '',
      log: createWriteStream(logPath, { flags: 'a', mode: 0o600 }),
      loggedBytes: 0,
      channel: null,
      pty: null,
      listeners: new Set(),
      lastActivityMs: Date.now(),
      close: (reason) => this.finish(id, reason, 'closed'),
    };

    let spawned: IPty;
    try {
      spawned = pty.spawn(command.file, command.args, {
        name: 'xterm-256color',
        cols: Math.max(columns, 20),
        rows: Math.max(rows, 5),
        cwd: homedir(),
        env: {
          ...(process.env as Record<string, string>),
          TERM: 'xterm-256color',
          HYPERFAMILY_TERMINAL: 'local',
        },
      });
    } catch (error) {
      runtime.log?.end();
      this.db.connection
        .prepare(
          `INSERT INTO terminal_sessions (id, kind, title, protocol, shell, actor_user_id, status, close_reason, client_ip)
           VALUES (?,?,?,?,?,?,?,?,?)`,
        )
        .run(id, 'local', title, 'local', shell, actor.id, 'failed', (error as Error).message, clientIp);
      throw new BadRequestException('The shell could not be started: ' + (error as Error).message);
    }

    runtime.pty = spawned;
    spawned.onData((chunk: string) => {
      this.append(runtime, chunk);
      for (const listener of runtime.listeners) {
        try {
          listener({ type: 'data', data: chunk });
        } catch {
          // fall through
        }
      }
    });
    spawned.onExit(({ exitCode }) => {
      this.finish(id, `The shell exited with code ${exitCode}.`, 'closed');
    });

    this.db.connection
      .prepare(
        `INSERT INTO terminal_sessions (id, kind, title, protocol, shell, actor_user_id, status, client_ip, log_path)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(id, 'local', title, 'local', shell, actor.id, 'open', clientIp, logPath);
    this.audit(actor.id, 'terminal.opened', id, { kind: 'local', shell, clientIp });

    this.register(runtime);
    return runtime;
  }

  async create(
    actor: { id: string; username: string },
    clientIp: string,
    input: {
      kind: TerminalKind;
      deviceId?: string;
      shell?: ShellName;
      columns?: number;
      rows?: number;
      /** Telnet only: the operator types the whole login instead of the console using stored ones. */
      manual?: boolean;
      /**
       * A login supplied for this session only, not stored anywhere.
       *
       * Reported requirement: the switch's settings card offers "type the connection", and the
       * read then uses what was typed there. Some of that is a whole different device — the
       * protocol, the account, the password, the enable secret — and writing it into the stored
       * rows to open one session would silently change what every later read does. So the values
       * are used for this session and for nothing else. A field that is not given falls back to
       * the stored one.
       */
      credentials?: { protocol?: string; username?: string; password?: string; enableSecret?: string };
      /**
       * Close the session as soon as a read over it has finished without a problem.
       *
       * Reported requirement: after the read, if there was no error, close the connection. A
       * failed read keeps the session open, because that is the screen the operator needs to see
       * what the device actually answered.
       */
      closeAfterRead?: boolean;
      /**
       * The screen watches while the console drives.
       *
       * A read pop-up opens this kind of session: the login and `enable` are done by the console,
       * printed into the transcript first, and the mini terminal shows the whole thing instead of
       * opening a session the operator has to log in to themselves.
       */
      watch?: boolean;
    },
  ): Promise<TerminalSessionInfo> {
    const active = this.db.connection
      .prepare("SELECT COUNT(*) AS count FROM terminal_sessions WHERE actor_user_id = ? AND status IN ('starting', 'open')")
      .get(actor.id) as { count: number };
    if (active.count >= 24) {
      throw new BadRequestException('This account already has 24 active terminal sessions. Close an existing session before opening another.');
    }
    const columns = Number(input.columns ?? 120);
    const rows = Number(input.rows ?? 32);
    const safeColumns = Number.isInteger(columns) && columns >= 20 && columns <= 500 ? columns : 120;
    const safeRows = Number.isInteger(rows) && rows >= 5 && rows <= 200 ? rows : 32;

    const runtime =
      input.kind === 'ssh'
        ? await this.openSsh(
            String(input.deviceId ?? ''),
            actor,
            clientIp,
            safeColumns,
            safeRows,
            input.manual === true,
            input.credentials,
            input.closeAfterRead === true,
            input.watch === true,
          )
        : this.openLocal(actor, clientIp, (input.shell ?? 'powershell') as ShellName, safeColumns, safeRows);
    return runtime.info;
  }

  list(actorId: string): TerminalSessionInfo[] {
    return this.db.connection
      .prepare(
        `SELECT s.id, s.kind, s.title, s.protocol, s.host, s.port, s.shell, s.status, s.close_reason,
                s.device_id, s.opened_at, d.name AS device_name, b.name AS branch_name, d.management_ip
           FROM terminal_sessions s
           LEFT JOIN devices d ON d.id = s.device_id
           LEFT JOIN branches b ON b.id = d.branch_id
          WHERE s.actor_user_id = ? AND s.status IN ('starting', 'open')
          ORDER BY s.opened_at DESC`,
      )
      .all(actorId)
      .map((row) => {
        const typed = row as Record<string, string | number | null>;
        return {
          id: typed.id as string,
          kind: typed.kind as TerminalKind,
          title: typed.title as string,
          protocol: typed.protocol as string,
          host: (typed.host as string) ?? '',
          port: (typed.port as number | null) ?? null,
          shell: (typed.shell as string) ?? '',
          status: typed.status as TerminalSessionInfo['status'],
          closeReason: (typed.close_reason as string) ?? '',
          deviceId: (typed.device_id as string | null) ?? null,
          deviceName: (typed.device_name as string) ?? '',
          branchName: (typed.branch_name as string) ?? '',
          ipAddress: (typed.management_ip as string) ?? '',
          openedAt: typed.opened_at as string,
          attached: this.sessions.get(typed.id as string)?.listeners.size ? true : false,
          createdAtMs: Date.parse(typed.opened_at as string) || Date.now(),
        };
      });
  }

  /**
   * Attach a websocket to an existing session. The caller has already proved the
   * session cookie and the origin; ownership is checked again here so an id
   * guessed by another account cannot be used.
   */
  attach(
    sessionId: string,
    actorId: string,
    send: (message: unknown) => void,
  ): { replay: string; detach: () => void; session: TerminalSessionInfo } {
    const runtime = this.sessions.get(sessionId);
    if (!runtime) throw new NotFoundException('This terminal session is no longer open.');
    const owner = this.db.connection
      .prepare('SELECT actor_user_id FROM terminal_sessions WHERE id = ?')
      .get(sessionId) as { actor_user_id: string | null } | undefined;
    if (!owner || owner.actor_user_id !== actorId) {
      throw new ForbiddenException('This terminal session belongs to another account.');
    }
    if (runtime.info.status !== 'open') {
      throw new BadRequestException('This session is already closed.');
    }

    const listener = (message: unknown) => send(message);
    runtime.listeners.add(listener);
    runtime.lastActivityMs = Date.now();
    runtime.info.attached = true;
    this.db.connection
      .prepare("UPDATE terminal_sessions SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
      .run(sessionId);

    return {
      replay: runtime.scrollback,
      session: runtime.info,
      detach: () => {
        runtime.listeners.delete(listener);
        runtime.info.attached = runtime.listeners.size > 0;
        runtime.lastActivityMs = Date.now();
      },
    };
  }

  /** Pause interactive input while a structured operation owns this terminal channel. */
  lockInput(sessionId: string, actorId: string): () => void {
    const runtime = this.requireOwned(sessionId, actorId);
    if (runtime.info.kind !== 'ssh' || runtime.info.status !== 'open') {
      throw new BadRequestException('Only an open switch terminal can be locked for a configuration operation.');
    }
    if (runtime.inputLocked) throw new BadRequestException('A structured operation is already using this terminal.');
    runtime.inputLocked = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      runtime.inputLocked = false;
      runtime.lastActivityMs = Date.now();
    };
  }

  input(sessionId: string, actorId: string, data: string): void {
    const runtime = this.requireOwned(sessionId, actorId);
    if (runtime.info.status !== 'open') throw new BadRequestException('This session is closed.');
    if (runtime.inputLocked) throw new BadRequestException('Terminal input is paused while a structured switch operation is running.');
    const bounded = String(data ?? '').slice(0, 8192);
    /**
     * A terminal is a terminal: what is typed goes to the device.
     *
     * Reported requirement: hand-typed commands in the switch's terminal have to work *like in
     * any other terminal* — typed inside the screen itself, and answered by the switch. A
     * watching session used to refuse every keystroke ("driven by the console"), which was the
     * mini terminal's rule and became the deadlock behind the reported telnet fault: the screen
     * said "finish the login in the terminal" while the terminal refused the very typing that
     * would finish it. The session is still one session — the console's reads share it — and
     * *where* a byte goes is decided by the login state in `deliver`, not by who opened the
     * screen.
     */
    if (runtime.info.kind === 'local') {
      for (const rule of LOCAL_DENY_PATTERNS) {
        if (rule.pattern.test(bounded)) {
          this.append(runtime, '\r\n[refused] ' + rule.reason + '\r\n');
          return;
        }
      }
      runtime.pty?.write(bounded);
      return;
    }
    this.deliver(runtime, bounded);
  }

  /**
   * Put bytes on the wire, honouring the login the session is in.
   *
   * Shared by keystrokes and by the deliberate one-line door (`typeLine`), so a command typed
   * into the screen and a command sent as one whole line behave identically:
   *
   *  - a hand-typed login: every byte is the operator's, straight to the device — and the first
   *    complete line typed at a login prompt is remembered as the account, because a manual
   *    login has no state machine to record it;
   *  - a console-driven login still unfinished: the line is handed to the login state machine,
   *    which answers the password that follows with the stored one;
   *  - a login the device has already finished — proven by its prompt on screen even when the
   *    state machine never noticed — and everything after it: straight to the device.
   */
  private deliver(runtime: Runtime, data: string): void {
    const login = runtime.login;
    if (login && !login.done && login.manual) {
      /**
       * The account, remembered while the device is asking for one.
       *
       * `noteTypedAccount()` is a no-op on a manual session (its handshake never ran), so the
       * account is captured here — the first complete line typed while the screen rests at
       * `Username:` — which is what *Save account* stores afterwards.
       */
      if (/\r|\n/.test(data) && SCREEN_AT_LOGIN.test(this.screenTail(runtime))) {
        const buffer = (runtime.typedLine ?? '') + data;
        const complete = buffer.split(/\r\n|\r|\n/);
        complete.pop();
        const account = complete[0]?.trim();
        if (account) login.username = account.slice(0, 120);
      }
      this.noteTypedCommand(runtime, data);
      /**
       * Hand-typed login: every byte is the operator's.
       *
       * The username, the password and `enable` are typed by a person, so nothing is buffered,
       * nothing is held back, and the console's own login machine takes no part. What the device
       * answers is exactly what they would see over telnet.
       */
      runtime.channel?.write(data);
      return;
    }
    if (login && !login.done) {
      const failed = Boolean(login.session.loginFailure?.());
      const settled = login.session.loginSettled?.() ?? false;
      const atCli = this.atPrompt(runtime);
      const atLogin = SCREEN_AT_LOGIN.test(this.screenTail(runtime));
      /**
       * Where the bytes go is read off the device's own screen, in this order:
       *
       *  - the login stopped for good (`loginFailure`) — the screen is a plain telnet client,
       *    which is what makes a device that refused the stored password usable by hand;
       *  - the device rests at `#`/`>` — the login is over, whatever the handshake believes:
       *    the line goes straight to the switch, and the first one records that it is done;
       *  - the handshake is settled and the screen is not asking for an account — the login
       *    is over too, and the bytes go straight to the switch. The echo of what was just
       *    typed (`Switch#a`) is not a prompt, so this must not be judged by the prompt
       *    match alone: reported, only *one* character could be typed after an automatic
       *    telnet login, because the echo of the first broke the match and every following
       *    keystroke fell into the note-input path, which dropped settled input. A device
       *    asking for the account again after a settle is the exception — that prompt is
       *    the keyboard's to answer, and the bytes are handed to the pump;
       *  - anything else — mid-handshake — the handshake owns these bytes: the pump holds
       *    them (live while the account is being typed, otherwise until the device reaches
       *    its prompt), so a line typed during a login lands at the prompt instead of in
       *    the middle of the exchange.
       */
      if (failed) {
        runtime.channel?.write(data);
        return;
      }
      if (atCli) {
        if (!settled) {
          /** The prompt on screen settled it; record that, so the next byte takes the short path. */
          login.done = true;
          login.username = login.session.loginUsername ?? login.username;
        }
        runtime.channel?.write(data);
        return;
      }
      if (settled && !atLogin) {
        runtime.channel?.write(data);
        return;
      }
      login.noteInput?.(data);
      return;
    }
    runtime.channel?.write(data);
  }

  /** The tail of what the device has printed, for judging prompts off the screen. */
  private screenTail(runtime: Runtime): string {
    const channel = runtime.channel as { recent?: () => string } | null;
    return (channel?.recent?.() ?? '').slice(-400);
  }

  /** True when the device's own screen rests at a CLI prompt: the login is over. */
  private atPrompt(runtime: Runtime): boolean {
    return SCREEN_AT_PROMPT.test(this.screenTail(runtime));
  }

  /**
   * Send one whole line to the device on the operator's behalf.
   *
   * This is the deliberate door — a button that sends a command as one line (`en` above a port
   * change, a login account typed into the send box) — and it now takes exactly the same path as
   * a keystroke typed into the screen (`deliver`): during an unfinished login the line belongs to
   * the login state machine, after it (or once the device shows its prompt) it goes straight to
   * the switch. A line sent while the login is genuinely still open is *refused with the step it
   * is stuck on* rather than held in silence behind an echo that claimed it was sent.
   *
   * The line is validated as a single short command line; this is not a general write channel,
   * and a client that passes a secret gets it printed, because the screen is the record.
   */
  typeLine(sessionId: string, actorId: string, line: string): { sent: string } {
    const runtime = this.requireOwned(sessionId, actorId);
    if (runtime.info.status !== 'open') throw new BadRequestException('This session is closed.');
    if (!runtime.channel) throw new BadRequestException('This session has no open channel.');
    if (runtime.info.kind === 'local') throw new BadRequestException('This is a local shell, not a switch session.');
    if (runtime.inputLocked) throw new BadRequestException('Terminal input is paused while a structured switch operation is running.');
    const text = String(line ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!text) throw new BadRequestException('There is no command to send.');
    if (text.length > 200) throw new BadRequestException('That command is too long to send this way.');
    const login = runtime.login;
    if (login && !login.done && !login.manual) {
      const finished = login.session.loginSettled?.() ?? false;
      const failed = Boolean(login.session.loginFailure?.());
      const answering = Boolean(login.session.waitingForAccount?.());
      if (!finished && !failed && !answering && !this.atPrompt(runtime)) {
        throw new BadRequestException(
          'This terminal is still at its login prompt: finish the login in the terminal, then send the command.',
        );
      }
    }
    this.deliver(runtime, `${text}\r`);
    // Never persist the input value: a password or enable secret must not enter audit JSON.
    this.audit(actorId, 'terminal.line', sessionId, { inputLength: text.length });
    return { sent: '[input sent]' };
  }

  /**
   * Put a line on the session's screen, as the console.
   *
   * The read uses this to announce each command before it is sent (see `readFromTerminal`), which
   * is what makes the mini terminal show the commands even on a device that does not echo them.
   * The line goes into the scrollback as well as to the attached screen, so a pop-up opened a
   * moment late still replays it.
   */
  echo(sessionId: string, actorId: string, line: string): void {
    const runtime = this.requireOwned(sessionId, actorId);
    if (runtime.info.status !== 'open') return;
    this.append(runtime, `\u001b[36m${line}\u001b[0m\r\n`);
    for (const listener of runtime.listeners) {
      try {
        listener({ type: 'data', data: `\u001b[36m${line}\u001b[0m\r\n` });
      } catch {
        // A broken socket must not stop the read.
      }
    }
  }

  resize(sessionId: string, actorId: string, columns: number, rows: number): void {
    const runtime = this.requireOwned(sessionId, actorId);
    const cols = Math.min(Math.max(Number(columns) || 120, 20), 500);
    const safeRows = Math.min(Math.max(Number(rows) || 32, 5), 200);
    runtime.pty?.resize(cols, safeRows);
    runtime.channel?.resize(cols, safeRows);
  }

  close(sessionId: string, actorId: string): void {
    this.requireOwned(sessionId, actorId);
    this.finish(sessionId, 'Closed by the operator.', 'closed');
    this.sessions.delete(sessionId);
    this.audit(actorId, 'terminal.closed', sessionId, {});
  }

  /**
   * Close a session on the console's own initiative, after a read it ran.
   *
   * Reported requirement: when the read finishes without an error, the connection is closed.
   * The operator's terminal is a way *into* the switch, not a place to leave open in the
   * background — but a read that failed keeps it open, because that is the screen showing what
   * the device actually answered.
   */
  closeQuietly(sessionId: string, reason = 'Closed after the switch was read.'): void {
    const runtime = this.sessions.get(sessionId);
    if (!runtime) return;
    this.finish(sessionId, reason, 'closed');
    this.sessions.delete(sessionId);
  }

  /**
   * The live shell a read can borrow, plus the device it is connected to.
   *
   * Reported requirement: open the terminal, log in, run `enable`, and *then* press a button
   * to collect the switch's data from the session that is already open. That is exactly what
   * this returns: the same channel the operator is typing into, and the switch behind it. The
   * read runs through the normal adapter over this channel, so nothing about the result
   * depends on how the session was opened — only that it is logged in and privileged, which
   * the operator has already proved by doing it in front of themselves.
   *
   * A local shell is refused: there is no switch behind it, and pretending otherwise would
   * read the workstation.
   */
  /** Whether this session asked to be closed once a read over it succeeded. */
  closesAfterRead(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.closeAfterRead === true;
  }

  readTarget(sessionId: string, actorId: string): {
    deviceId: string;
    deviceName: string;
    protocol: string;
    channel: SshShellChannel;
    /**
     * True when the device's own prompt was `#`.
     *
     * Telnet records this from its login handshake; SSH's shell prints it too, but the
     * channel here is read-only about its history, so SSH is reported as unknown and the
     * commands' own answers are the evidence. A read that is not privileged comes back
     * with every command refused, and `describeReadProblem` says so.
     */
    privileged: boolean | null;
  } {
    const runtime = this.requireOwned(sessionId, actorId);
    if (runtime.info.status !== 'open') throw new BadRequestException('This session is closed.');
    if (runtime.info.kind === 'local' || !runtime.info.deviceId) {
      throw new BadRequestException('A read needs a switch session, not a local shell.');
    }
    if (!runtime.channel) throw new BadRequestException('This session has no open channel.');
    /**
     * A read on a telnet session whose login the operator completed by hand: the account is now
     * known, so the session is marked done and the read proceeds. An incomplete login is refused
     * with the step it is stuck on, instead of typing `show version` into a password prompt.
     */
    /**
     * A hand-typed login is not the console's to judge.
     *
     * `loginSettled()` is false for a manual session by definition — the handshake never ran —
     * so the guard below would refuse every read on the one screen that exists to make the read
     * possible. What the switch answers is the evidence there: a prompt it refuses commands at
     * produces a read that reports every command as refused, and nothing is claimed.
     */
    const manualLogin = (runtime.login?.session as { manual?: boolean } | undefined)?.manual === true;
    if (runtime.login && !runtime.login.done && !manualLogin) {
      /**
       * Settled by the handshake — or by the device's own prompt on screen.
       *
       * Reported fault: a login the operator completed by hand (the account typed into the
       * terminal while the console's state machine stood aside) left `loginSettled()` false for
       * ever, and every command afterwards was answered *"still at its login prompt"* while the
       * screen showed a perfectly good `Switch#`. The prompt is the device's word, and it wins;
       * a screen resting at `Username:` or `Password:` still refuses, because there the login
       * really is unfinished.
       */
      const atLogin = SCREEN_AT_LOGIN.test(this.screenTail(runtime));
      const settled = ((runtime.login.session.loginSettled?.() ?? false) || this.atPrompt(runtime)) && !atLogin;
      if (!settled) {
        /**
         * A login that *stopped* is reported in the device's own terms.
         *
         * "Still at its login prompt" is only true while the login is still running; a refused
         * password or a device that went quiet has a reason, and that reason is what the
         * operator needs, not an invitation to keep typing.
         */
        const failure = runtime.login.session.loginFailure?.() ?? '';
        throw new BadRequestException(
          failure
            ? `This terminal could not log in: ${failure}`
            : 'This terminal is still at its login prompt: finish the login in the terminal, then read the switch.',
        );
      }
      runtime.login.done = true;
      runtime.login.username = runtime.login.session.loginUsername ?? runtime.login.username;
    }
    if (runtime.login && manualLogin) runtime.login.done = true;
    return {
      deviceId: runtime.info.deviceId,
      deviceName: runtime.info.deviceName,
      protocol: runtime.info.protocol,
      channel: runtime.channel,
      // Unknown from here on purpose: the prompt is the device's own evidence, and the read
      // reports what the commands answered rather than guessing at privilege.
      privileged: null,
    };
  }

  private requireOwned(sessionId: string, actorId: string): Runtime {
    const runtime = this.sessions.get(sessionId);
    if (!runtime) throw new NotFoundException('This terminal session is no longer open.');
    const owner = this.db.connection
      .prepare('SELECT actor_user_id FROM terminal_sessions WHERE id = ?')
      .get(sessionId) as { actor_user_id: string | null } | undefined;
    if (!owner || owner.actor_user_id !== actorId) {
      throw new ForbiddenException('This terminal session belongs to another account.');
    }
    return runtime;
  }

  auditLog(sessionId: string, actorId: string): { path: string; exists: boolean } {
    const row = this.db.connection
      .prepare('SELECT log_path, actor_user_id FROM terminal_sessions WHERE id = ?')
      .get(sessionId) as { log_path: string; actor_user_id: string | null } | undefined;
    if (!row) throw new NotFoundException('Session not found.');
    if (row.actor_user_id !== actorId) throw new ForbiddenException('This terminal session belongs to another account.');
    return { path: row.log_path, exists: Boolean(row.log_path) };
  }

  private audit(actorId: string, action: string, entityId: string, details: Record<string, unknown>): void {
    this.db.connection
      .prepare('INSERT INTO audit_events (id, actor_user_id, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)')
      .run(randomUUID(), actorId || null, action, 'terminal_session', entityId, JSON.stringify(details));
  }
}
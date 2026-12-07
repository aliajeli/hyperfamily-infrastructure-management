/**
 * Telnet transport.
 *
 * Reported requirement: some switches in the field — older Cisco IOS images, and
 * anything behind a serial-to-Ethernet box — are reachable over telnet and nothing
 * else. The session model is deliberately the same as the SSH one, so every caller
 * (probe, changes, terminal) keeps working without knowing which transport it got:
 * there is an `exec(command)` that collects output up to the device's prompt, and a
 * `shell()` that hands over the raw byte stream.
 *
 * Telnet's negotiation is answered rather than ignored. A device that sends `IAC
 * WILL ECHO` and gets no reply will usually refuse to talk at all, so the option
 * bytes are consumed here, the options this client does not implement are refused
 * with `WONT`/`DONT`, and the terminal stream the operator sees never contains them.
 */
import { createConnection, type Socket } from 'node:net';

/** Telnet command bytes, as in RFC 854. */
const IAC = 255;
const DONT = 254;
const DO = 253;
const WONT = 252;
const WILL = 251;
const SB = 250;
const SE = 240;
const GA = 249;

/** The device answered, but not usefully: it is not a telnet CLI, or it closed. */
export class TelnetError extends Error {
  constructor(
    message: string,
    readonly kind: 'auth' | 'network' | 'timeout' | 'closed' | 'protocol',
  ) {
    super(message);
    this.name = 'TelnetError';
  }
}

export type TelnetOptions = {
  host: string;
  port: number;
  /** Sent once, after the device has stopped negotiating and asked to log in. */
  username: string;
  password: string;
  readyTimeoutMs?: number;
  /**
   * The privileged-mode secret.
   *
   * Supplied here — not by the caller after the session opens — because telnet has
   * one stream and one reader: the login handshake is the only place where the order
   * of what the device said is guaranteed. Doing the `enable` step inside the same
   * state machine is what makes "the prompt after enable is `#`" a fact rather than a
   * race between two writers on one socket. A caller that asks again later
   * (`enterEnableMode`) sees `#` already and does nothing.
   */
  enableSecret?: string;
};

export type TelnetSession = {
  exec(command: string, timeoutMs?: number): Promise<{ output: string; exitCode: number | null; failed?: 'timeout' | 'empty' }>;
  shell(columns: number, rows: number): Promise<TelnetShellChannel>;
  close(): void;
  /** True once a prompt ending in `#` was seen, i.e. the device is privileged. */
  privileged: boolean;
  /**
   * What the login handshake did about privileged mode. The runner reads this so it
   * never asks for `enable` a second time — a second wrong secret is how an account
   * gets locked on firmware that counts attempts.
   */
  privilege: { connected: boolean; enableAttempted: boolean; output: string };
  /** Everything the device said during login and the last command, for diagnostics. */
  transcript(): string;
};

export type TelnetShellChannel = {
  write(data: string): void;
  resize(columns: number, rows: number): void;
  onData(handler: (chunk: string) => void): void;
  onClose(handler: (reason: string) => void): void;
  close(): void;
};

/** A CLI prompt: `Switch#`, `Switch>`, `CompNet>`, `<Switch>`. */
const PROMPT = /(?:^|[\r\n])[^\r\n]{0,80}[#>]\s*$/;
/**
 * The username prompt, in the wordings network gear actually uses:
 * `Username:`, `User Name:`, `User Access Verification` then `login:`, `Login:`,
 * and `User:` on some Comware builds.
 */
const LOGIN_PROMPT = /(?:user\s*name|username|login|user)\s*[:：]\s*$/i;
const PASSWORD_PROMPT = /(?:password|passwd|secret)\s*[:：]\s*$/i;
/** The device was asked for telnet but answered with its own command set. */
const SHELL_PROMPT = /(?:telnet>|^\s*$)/;

/**
 * Strip telnet command sequences from a byte stream and answer the options.
 *
 * The reply is written straight to the socket, because negotiation happens before
 * any user data and must not be reordered behind a command. Options that change how
 * the stream is encoded (BINARY, TTYPE) are accepted; the rest are politely refused,
 * which is what keeps an older device from waiting for an answer it will never get.
 */
export function telnetFilter(onCommand: (verb: number, option: number) => void) {
  let state: 'data' | 'iac' | 'option' | 'sub' | 'sub-end' = 'data';
  let verb = 0;
  let option = 0;
  return (chunk: Buffer): string => {
    let text = '';
    for (const byte of chunk) {
      switch (state) {
        case 'data':
          if (byte === IAC) state = 'iac';
          else text += String.fromCharCode(byte);
          break;
        case 'iac':
          if (byte === IAC) {
            text += '\u00ff';
            state = 'data';
          } else if (byte === WILL || byte === WONT || byte === DO || byte === DONT) {
            verb = byte;
            state = 'option';
          } else if (byte === SB) {
            state = 'sub';
          } else if (byte === GA) {
            state = 'data';
          } else {
            // NOP and friends: consume and carry on.
            state = 'data';
          }
          break;
        case 'option':
          option = byte;
          onCommand(verb, option);
          state = 'data';
          break;
        case 'sub':
          // Sub-negotiation (terminal type, window size); skipped, and the
          // IAC SE that ends it is what returns us to data.
          if (byte === IAC) state = 'sub-end';
          break;
        case 'sub-end':
          state = byte === SE ? 'data' : 'sub';
          break;
      }
    }
    return text;
  };
}

export function telnetReply(verb: number, option: number): Buffer | null {
  // 1 = ECHO, 3 = SUPPRESS GO AHEAD / line mode, 0 = BINARY, 31 = NAWS.
  const acceptable = new Set([0, 1, 3, 31]);
  if (verb === WILL) return Buffer.from(acceptable.has(option) ? [IAC, DO, option] : [IAC, DONT, option]);
  if (verb === DO) return Buffer.from(acceptable.has(option) ? [IAC, WILL, option] : [IAC, WONT, option]);
  return null;
}

export function openTelnetSession(options: TelnetOptions): Promise<TelnetSession> {
  const readyTimeout = options.readyTimeoutMs ?? 15_000;
  return new Promise<TelnetSession>((resolve, reject) => {
    const socket = createConnection({ host: options.host, port: options.port });
    socket.setNoDelay(true);

    let raw = '';
    const dataHandlers: ((chunk: string) => void)[] = [];
    /** Readers of the same filtered stream, used by `exec` so it never sees IAC bytes. */
    const execTextHandlers = new Set<(chunk: string) => void>();
    const closeHandlers: ((reason: string) => void)[] = [];
    let loggedIn = false;
    let sentUser = false;
    let sentPassword = false;
    let sentEnable = false;
    let sentEnableSecret = false;
    /** How much of the raw stream the handshake has already acted on. */
    let consumed = 0;
    /** What the device said around the enable step, for the caller's diagnostics. */
    let enableOutput = '';
    /** The device refused the privileged secret; it is not retried. */
    let enableRejected = false;
    let privileged = false;
    let settled = false;

    const fail = (error: TelnetError) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error);
    };

    const timer = setTimeout(
      () => fail(new TelnetError('The device did not answer the telnet connection in time.', 'timeout')),
      readyTimeout,
    );

    const filter = telnetFilter((verb, option) => {
      const reply = telnetReply(verb, option);
      if (reply) socket.write(reply);
    });

    /**
     * The password is masked on its way *out* of here.
     *
     * A telnet device with echo on prints back everything the client typed, login
     * password included. That text becomes `enableOutput` in the diagnostics and the
     * scrollback of a terminal session, so it is masked at the single point where it
     * leaves this module; `raw` keeps the real text because the login logic needs it.
     */
    const masked = (text: string) => (options.password ? text.split(options.password).join('********') : text);

    const push = (text: string) => {
      if (!text) return;
      raw = (raw + text).slice(-64 * 1024);
      const safe = masked(text);
      for (const handler of dataHandlers) handler(safe);
      for (const handler of execTextHandlers) handler(safe);
      // Login is driven from the same stream the callers read, so a device that
      // greets with `Username:` before anything else is answered immediately.
      if (!loggedIn) answerLogin();
    };

    /**
     * Drive the login, then the enable step, from the device's own prompts.
     *
     * Every branch is a prompt the device printed, so the sequence cannot depend on
     * timing: `Username:` → user, `Password:` → password, `Switch>` → `enable`,
     * `Password:` → the enable secret, `Switch#` → privileged. The session only
     * resolves once it is at a prompt, and that prompt decides `privileged`.
     */
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(buildSession());
    };

    const answerLogin = () => {
      /**
       * Only look at what arrived since the last line was answered.
       *
       * The handshake used to inspect the last 400 characters of everything, which
       * included the device's own error from an *earlier* step. A real switch that
       * prints `Login invalid` and then asks again for the username was therefore
       * reported as "the username or password is wrong" even though it had just
       * accepted the username, and the operator was sent to re-enter credentials that
       * were correct. Each step now gets the text it is actually answering.
       */
      const tail = raw.slice(consumed);
      if (tail.length > 2000) consumed = raw.length - 2000;

      /** One step is answered per call, and only for the prompt that asked. */
      const decide = (): 'user' | 'password' | 'enable-secret' | 'enable' | 'done' | 'wait' => {
        const atPassword = PASSWORD_PROMPT.test(tail);
        const atLogin = LOGIN_PROMPT.test(tail);
        // `Password:` and `Username:` both end in a colon; the password test wins
        // because `Password` is a distinct word and never matches the login prompt.
        if (atPassword && !sentPassword) return 'password';
        if (atPassword && sentEnable && !sentEnableSecret) return 'enable-secret';
        if (atLogin && !sentUser) return 'user';
        if (PROMPT.test(tail) && !atPassword && !atLogin) return 'done';
        return 'wait';
      };

      const rejected = /% ?(bad secrets?|access denied|login invalid|authentication failed)|authentication failed/i.test(tail);
      /**
       * A rejection means different things depending on where it happened.
       *
       * During login it is a credential problem, and the connection fails with the
       * device's own words. During the `enable` step it is *not*: the credentials were
       * fine and only the privileged secret was wrong, so the session is opened
       * unprivileged and the caller reports "the switch would not enter privileged
       * mode" — which is the message an operator can act on.
       */
      if (rejected && !sentEnableSecret) {
        fail(new TelnetError('The device rejected the stored username or password.', 'auth'));
        return;
      }
      if (rejected && sentEnableSecret) {
        enableRejected = true;
        enableOutput = raw.slice(-400);
        loggedIn = true;
        settle();
        return;
      }

      const step = decide();
      if (step === 'user') {
        sentUser = true;
        consumed = raw.length;
        socket.write(options.username + '\r\n');
        return;
      }
      if (step === 'password') {
        sentPassword = true;
        consumed = raw.length;
        socket.write(options.password + '\r\n');
        return;
      }
      if (step === 'enable-secret') {
        sentEnableSecret = true;
        consumed = raw.length;
        socket.write((options.enableSecret ?? '') + '\r\n');
        return;
      }
      if (step !== 'done') return;

      // A prompt: the answer is privileged if it ends in `#`.
      privileged = /#\s*$/.test(tail);
      if (!privileged && !sentEnable && !enableRejected && options.enableSecret) {
        // At `Switch>` with a secret to give: ask for privileged mode now, while this
        // is the only reader of the stream.
        sentEnable = true;
        consumed = raw.length;
        socket.write('enable\r\n');
        return;
      }
      loggedIn = true;
      settle();
    };

    /** Diagnostics with the secrets masked, at the one point they leave the module. */
    const redact = (text: string) =>
      [options.password, options.enableSecret ?? '']
        .filter(Boolean)
        .reduce((masked, secret) => masked.split(secret).join('********'), text);

    const buildSession = (): TelnetSession => ({
      privileged,
      privilege: {
        connected: privileged,
        enableAttempted: sentEnable,
        output: redact(enableOutput || raw.slice(-400)),
      },
      /**
       * Diagnostics, with the secrets masked. A telnet device with echo on prints back
       * everything the client typed, so they would otherwise end up in a transcript
       * that is shown to an operator and written to a log.
       */
      transcript: () => redact(raw.slice(-4000)),
      exec: (command, timeoutMs = 20_000) =>
        execOnStream((data) => socket.write(data), execTextHandlers, command, timeoutMs),
      shell: async (columns) => {
        // NAWS is offered, not assumed: a device that did not agree to it would
        // read the sub-negotiation as garbage. The window size is therefore not
        // pushed from here — a telnet CLI wraps at its own width.
        void columns;
        return shellChannel(socket, () => raw.slice(-2048), dataHandlers, closeHandlers);
      },
      close: () => {
        socket.end();
        socket.destroy();
      },
    });

    socket.on('data', (chunk: Buffer) => push(filter(chunk)));
    socket.on('error', (error: NodeJS.ErrnoException) => {
      const friendly =
        error.code === 'ECONNREFUSED'
          ? 'Nothing is listening on that address and port.'
          : error.code === 'EHOSTUNREACH' || error.code === 'ENETUNREACH'
            ? 'The device address is not reachable from this host.'
            : error.message || 'The telnet connection failed.';
      const wrapped = new TelnetError(friendly, error.code === 'ECONNREFUSED' ? 'network' : 'network');
      if (settled) for (const handler of closeHandlers) handler(wrapped.message);
      else fail(wrapped);
    });
    socket.on('close', () => {
      if (settled) for (const handler of closeHandlers) handler('The device closed the session.');
      else fail(new TelnetError('The device closed the connection before the login completed.', 'closed'));
    });
    socket.on('timeout', () => fail(new TelnetError('The telnet connection timed out.', 'timeout')));

    // A telnet server that speaks a line protocol waits for one line to start.
    socket.write('\r\n');
  });

  function shellChannel(
    socket: Socket,
    recent: () => string,
    dataHandlers: ((chunk: string) => void)[],
    closeHandlers: ((reason: string) => void)[],
  ): TelnetShellChannel {
    // The socket already feeds `push`, which feeds every data handler, so the
    // shell channel is a thin view over the same stream. Keeping one reader is
    // what stops the terminal and the login logic from stealing bytes from
    // each other.
    return {
      write: (data) => socket.write(data),
      resize: () => undefined,
      onData: (handler) => {
        dataHandlers.push(handler);
        /**
         * Replay what the device has already said, **synchronously and before any
         * live chunk**.
         *
         * A CLI prints its prompt the moment the login completes, which is before the
         * caller has attached — and an `enable` step that never sees `Switch>` never
         * sends `enable`. The replay has to be delivered in order: handing it over in
         * a microtask let a live chunk overtake it, so a slow runner could present the
         * session with the prompt *after* the answer it was already reacting to, and
         * the enable step then saw a `>` where it expected `#`.
         */
        const seen = recent();
        if (seen) handler(seen);
      },
      onClose: (handler) => {
        closeHandlers.push(handler);
      },
      close: () => {
        socket.end();
        socket.destroy();
      },
    };
  }
}

/**
 * Run one command and collect everything up to the next prompt.
 *
 * Telnet has no framing of its own: the only end-of-output marker is the device's
 * prompt, so the wait ends there and a wait that times out is reported as such
 * rather than as an empty answer. The text comes from the session's already-filtered
 * stream, so negotiation bytes can never end up in a command's output.
 */
function execOnStream(
  write: (data: string) => void,
  handlers: Set<(chunk: string) => void>,
  command: string,
  timeoutMs: number,
): Promise<{ output: string; exitCode: number | null; failed?: 'timeout' | 'empty' }> {
  return new Promise((resolve) => {
    let output = '';
    let echoed = false;
    let settling = false;
    let done = false;
    const finish = (failed?: 'timeout' | 'empty') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(echoFallback);
      handlers.delete(onData);
      const text = output.trim() ? output : '';
      resolve({ output: text, exitCode: failed ? null : 0, ...(failed ? { failed } : {}) });
    };
    const timer = setTimeout(() => finish('timeout'), timeoutMs);
    /**
     * A telnet server echoes what the client typed, and waiting for that echo is what
     * keeps a prompt left over from the previous command out of this command's
     * output. A server with echo off would never send it, so a short fallback drops
     * the priming window instead of waiting for the timeout.
     */
    const echoFallback = setTimeout(() => {
      if (done || echoed) return;
      // The echo never came (a server with echo off, or one that was slower than
      // this window). Two cases, and they are told apart by whether the device has
      // printed a prompt *after* some content:
      //
      //   - content then a prompt: the whole answer is already here (a fast server
      //     with echo off), so it is kept and finished;
      //   - only the previous prompt: it belongs to the previous command and is
      //     dropped, and `settling` makes the real answer wait for a newline before
      //     a prompt may end the wait.
      if (PROMPT.test(output) && /[\r\n]/.test(output.replace(/^[^\r\n]*/, ''))) {
        echoed = true;
        finish();
        return;
      }
      echoed = true;
      settling = true;
      output = '';
    }, 2500);
    const escaped = command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    /**
     * The echo is searched for *anywhere* in what has arrived, not only at its end.
     *
     * A device may print the echo and the first lines of the answer in one chunk
     * (`show vlan brief\r\nVLAN Name …`). Requiring the echo to be the last thing in
     * the buffer made that chunk look like "still priming", so the wait never ended
     * and the answer was lost — which is exactly the flake this test caught. The text
     * after the echo belongs to the answer and is kept.
     */
    const onData = (text: string) => {
      // One append per chunk: the priming branch already added it, and appending it a
      // second time duplicated the answer's first chunk.
      if (!echoed) {
        output += text;
        const echo = new RegExp(escaped + '[\\s]*').exec(output);
        if (!echo) return;
        echoed = true;
        output = output.slice(echo.index + echo[0].length);
      } else {
        output += text;
      }
      /**
       * `settling` only skips a *bare* prompt (no newline before it) once. The answer
       * itself is `line`, `line`, `prompt` — so a rule that waited for a newline
       * *and then* rejected the prompt on the same chunk swallowed the whole answer
       * and the wait ran to its timeout. Each chunk is judged on its own tail.
       */
      if (settling && !/[\r\n]/.test(output)) return;
      settling = false;
      if (PROMPT.test(output) && output.trim()) finish();
    };
    handlers.add(onData);
    write(command + '\r\n');
  });
}

/** Exposed for the tests: the same prompt the session waits for. */
export const TELNET_PROMPT = PROMPT;
export const TELNET_SHELL_PROMPT = SHELL_PROMPT;

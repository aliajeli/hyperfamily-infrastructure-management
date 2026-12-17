import { Client, type ConnectConfig } from 'ssh2';
import type { Socket } from 'node:net';
import { switchAlgorithms } from './ssh-algorithms';

/**
 * Minimal SSH transport used by the switch adapters and the terminal.
 *
 * Two rules are enforced here rather than in the callers:
 *
 *  1. A password never travels further than this module. It is handed to ssh2
 *     and dropped; it is not attached to errors, logs or returned objects.
 *  2. Host keys are verified. A device with a pinned key must present exactly
 *     that key; a device without one is only accepted when the caller explicitly
 *     allowed a first-time (trust-on-first-use) connection, and the key is then
 *     reported back so it can be pinned. There is no switch to skip this.
 */

export type HostKey = { algorithm: string; base64: string };

export type SshTarget = {
  host: string;
  port: number;
  username: string;
  password: string;
  /** The pinned key, or null for a first-time connection. */
  hostKey: HostKey | null;
};

/**
 * A CLI pager waiting for a keypress: `--More--`, `--More-- or (q)uit`,
 * `<--- More --->`, `---- More ----`, and the backspace-padded forms.
 *
 * A pager that nobody answers looks exactly like a switch that has no ports: the
 * command prints one screen, the wait ends on its timeout, and the table it was
 * printing is truncated by whatever happened to arrive. It must be answered, and
 * its presence must be reported, not silently tolerated.
 */
export const PAGER_PROMPT = /(-{1,2}\s*more\s*-{1,2}|<{1,3}\s*-*\s*more\s*-*\s*>{1,3}|\bmore\b\s*(or\s*\(q\)uit)?)[^\n]*$/i;

export type ExecFailure = 'timeout' | 'rejected' | 'empty';

export type ExecResult = {
  output: string;
  exitCode: number | null;
  /**
   * Set when the command did not produce a usable answer, so a caller can say what
   * happened instead of reporting an empty read as a success.
   */
  failed?: ExecFailure;
  /** True when a pager had to be answered, or was answered and kept coming. */
  paged?: boolean;
  /** How long the command actually took, for the "why was that 63 s" question. */
  durationMs?: number;
};

export type SshSession = {
  /** The key the device actually presented. Null when verification was bypassed by ssh2 itself. */
  hostKey: HostKey | null;
  exec(command: string, timeoutMs?: number): Promise<ExecResult>;
  /** Raw channel for an interactive terminal. */
  shell(columns: number, rows: number): Promise<SshShellChannel>;
  close(): void;
};

export type SshShellChannel = {
  write(data: string): void;
  /** True while data is still arriving for the current command. */
  resize(columns: number, rows: number): void;
  /** Subscribes; the returned function detaches the handler again. */
  onData(handler: (chunk: string) => void): () => void;
  /** Subscribes; the returned function detaches the handler again. */
  onClose(handler: (reason: string) => void): () => void;
  close(): void;
  /**
   * The tail of what the device has already printed.
   *
   * A read taken over the operator's own session has to know where the screen is — which prompt
   * is showing, and what was already said before the command — and the session's history is the
   * only place that is written down. Bounded, so a long session cannot grow it without limit.
   */
  recent(): string;
};

export class SshError extends Error {
  constructor(
    message: string,
    readonly kind: 'auth' | 'hostkey' | 'network' | 'timeout' | 'protocol' | 'closed' | 'noexec',
  ) {
    super(message);
    this.name = 'SshError';
  }
}

/**
 * The algorithm name of a raw SSH host key blob. The blob starts with a
 * length-prefixed string holding its own name, which is exactly what ssh-keyscan
 * prints, so a pinned key can be compared without knowing the algorithm up front.
 */
export function keyAlgorithm(blob: Buffer): string {
  if (blob.length < 4) return '';
  const length = blob.readUInt32BE(0);
  if (length <= 0 || length > 64 || blob.length < 4 + length) return '';
  return blob.subarray(4, 4 + length).toString('ascii');
}

export function toHostKey(blob: Buffer): HostKey {
  return { algorithm: keyAlgorithm(blob), base64: blob.toString('base64') };
}

/** Map an ssh2 failure onto the classifications the API and the UI report. */
export function classifySshError(error: Error & { level?: string; code?: string }): SshError {
  const message = error.message || '';
  const level = error.level ?? '';
  // ssh2 reports the failing authentication methods in a separate field, and its
  // message ("All configured authentication methods failed") says nothing about
  // why. The reason is only useful if it is kept.
  const attempts = (error as Error & { errors?: { message?: string; level?: string }[] }).errors ?? [];
  const detail = attempts.map((attempt) => attempt.message ?? '').filter(Boolean).join(' ');
  const failedMethods = (error as Error & { methods?: string[] }).methods ?? [];
  if (
    attempts.some((attempt) => attempt.level === 'client-authentication') ||
    /authentication|permission denied/i.test(message + ' ' + detail) ||
    level === 'client-authentication' ||
    failedMethods.length > 0
  ) {
    return new SshError('The device rejected the stored username or password.', 'auth');
  }
  if (level === 'client-timeout') {
    return new SshError('The device did not answer in time.', 'timeout');
  }
  if (error.code === 'ECONNREFUSED' || /ECONNREFUSED/.test(message)) {
    return new SshError('Nothing is listening on that address and port.', 'network');
  }
  if (error.code === 'EHOSTUNREACH' || error.code === 'ENETUNREACH' || /ENOTFOUND|EAI_AGAIN/.test(String(error.code ?? ''))) {
    return new SshError('The device address is not reachable from this host.', 'network');
  }
  // A device that implements only an interactive shell answers the exec request
  // with a channel failure or closes the channel without a byte of output. That is
  // not a credential or network problem, and it has its own fallback.
  // ssh2's own phrasing for a rejected channel request is "Unable to exec"; real
  // devices also answer "exec request failed", "channel open failure" or
  // "administratively prohibited".
  if (
    /unable to (exec|open channel|start a shell)/i.test(message) ||
    /(exec|channel)[^.]*(request|open)?[^.]*(failed|rejected|refused|prohibited|unsupported|not supported)/i.test(message) ||
    /administratively prohibited/i.test(message)
  ) {
    return new SshError('The device does not implement the SSH exec channel.', 'noexec');
  }
  if (/handshake|protocol|kex/i.test(message)) {
    // The device's own reason ("no matching key exchange algorithm", "no
    // matching host key format") is the only thing that tells an operator which
    // suite the firmware insists on, so it is kept in parentheses instead of
    // being flattened into the generic sentence.
    const reason = message.replace(/^Handshake failed:\s*/i, '').trim();
    return new SshError(
      'SSH negotiation failed; the device does not accept this client configuration.' +
        (reason ? ` (${reason})` : ''),
      'protocol',
    );
  }
  return new SshError(message ? 'SSH connection failed: ' + message : 'SSH connection failed.', 'network');
}

export type OpenSshOptions = SshTarget & {
  /** Permit a connection whose key is not pinned yet. The key is then returned. */
  allowFirstUse?: boolean;
  readyTimeoutMs?: number;
};

/**
 * Connect and authenticate. Resolves only once the session is usable, so a
 * caller never runs a command against a half-open connection.
 */
export function openSshSession(options: OpenSshOptions): Promise<SshSession> {
  const readyTimeout = options.readyTimeoutMs ?? 15_000;
  const configured = Boolean(options.hostKey?.base64);

  return new Promise<SshSession>((resolve, reject) => {
    const client = new Client();
    let settled = false;
    let presented: HostKey | null = null;

    const fail = (error: SshError) => {
      if (settled) return;
      settled = true;
      client.end();
      reject(error);
    };

    const config: ConnectConfig = {
      host: options.host,
      port: options.port,
      username: options.username,
      password: options.password,
      readyTimeout,
      // Network equipment very often offers only keyboard-interactive with the
      // same password; ssh2 does not fall back on its own.
      tryKeyboard: true,
      // Offer the legacy suites old firmware insists on, after every modern one.
      // Without this, negotiation dies before the password is ever tried.
      algorithms: switchAlgorithms(),
      keepaliveInterval: 30_000,
      hostVerifier: (blob: Buffer) => {
        const key = toHostKey(blob);
        presented = key;
        if (!configured) {
          if (!options.allowFirstUse) {
            fail(new SshError('This device has no pinned host key. Approve the key before connecting.', 'hostkey'));
            return false;
          }
          return true;
        }
        if (key.base64 === options.hostKey?.base64) return true;
        fail(
          new SshError(
            'The SSH host key does not match the key pinned for this device. The connection was refused.',
            'hostkey',
          ),
        );
        return false;
      },
    };

    client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
      finish(prompts.map(() => options.password));
    });
    client.on('error', (error: Error & { level?: string; code?: string }) => fail(classifySshError(error)));
    client.on('ready', () => {
      if (settled) {
        client.end();
        return;
      }
      settled = true;
      resolve({
        hostKey: presented,
        exec: (command, timeoutMs = 20_000) => execOn(client, command, timeoutMs),
        shell: (columns, rows) => openShell(client, columns, rows),
        close: () => client.end(),
      });
    });
    try {
      client.connect(config);
    } catch (error) {
      fail(classifySshError(error as Error));
    }
  });
}

function execOn(client: Client, command: string, timeoutMs: number): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let output = '';
    let exitCode: number | null = null;
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      reject(new SshError('The device did not answer the command in time.', 'timeout'));
    }, timeoutMs);

    client.exec(command, (error, channel) => {
      if (error) {
        clearTimeout(timer);
        finished = true;
        reject(classifySshError(error));
        return;
      }
      channel.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8');
        // Bound the buffer: a switch can print a megabyte of configuration and
        // the operator only needs the head of it plus a marker that it was cut.
        if (output.length > 512 * 1024) {
          output = output.slice(0, 512 * 1024);
          channel.close();
        }
      });
      channel.stderr.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8');
      });
      channel.on('exit', (code: number | null) => {
        exitCode = typeof code === 'number' ? code : null;
      });
      channel.on('close', () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        // Silence over exec is not an answer. Recording it as a failure lets the
        // caller name the transport instead of storing an empty read as success.
        resolve({
          output,
          exitCode,
          durationMs: Date.now() - startedAt,
          ...(output.trim() ? {} : { failed: 'empty' as const }),
        });
      });
    });
  });
}

function openShell(client: Client, columns: number, rows: number): Promise<SshShellChannel> {
  return new Promise((resolve, reject) => {
    client.shell({ term: 'xterm-256color', cols: columns, rows }, (error, stream) => {
      if (error) {
        reject(classifySshError(error));
        return;
      }
      const dataHandlers: ((chunk: string) => void)[] = [];
      const closeHandlers: ((reason: string) => void)[] = [];
      /**
       * Everything the device has already sent, and a replay of it for a handler
       * that subscribes later.
       *
       * A shell starts printing its banner the moment the channel opens, which can
       * be before the first handler is attached (opening the channel is async). A
       * handler that only listened for *future* data missed the prompt entirely and
       * then waited forever — for a command, for enable mode, for a verification
       * read. Keeping the recent output and replaying it on subscribe makes the
       * channel behave the way a caller expects.
       */
      let buffered = '';
      const push = (text: string) => {
        // Bounded: a session that prints a megabyte must not grow the buffer.
        buffered = (buffered + text).slice(-64 * 1024);
        for (const handler of dataHandlers) handler(text);
      };
      stream.on('data', (chunk: Buffer) => push(chunk.toString('utf8')));
      stream.stderr.on('data', (chunk: Buffer) => push(chunk.toString('utf8')));
      stream.on('close', () => {
        for (const handler of closeHandlers) handler('The device closed the session.');
      });
      resolve({
        write: (data) => stream.write(data),
        resize: (nextColumns, nextRows) => stream.setWindow(nextRows, nextColumns, 0, 0),
        onData: (handler) => {
          dataHandlers.push(handler);
          /**
           * Hand over what had already arrived, then keep streaming — and only that.
           *
           * The snapshot is taken when the handler is attached, not when the replay runs: a chunk
           * that arrives in between is delivered live, and replaying it as well would hand the
           * same bytes over twice. A reader that counts characters to tell history from live
           * output (a read over the operator's own session does) depends on that boundary. A
           * handler detached before its turn must not hear the replay either.
           */
          const snapshot = buffered;
          let detached = false;
          queueMicrotask(() => {
            if (snapshot && !detached) handler(snapshot);
          });
          return () => {
            detached = true;
            const index = dataHandlers.indexOf(handler);
            if (index >= 0) dataHandlers.splice(index, 1);
          };
        },
        onClose: (handler) => {
          closeHandlers.push(handler);
          return () => {
            const index = closeHandlers.indexOf(handler);
            if (index >= 0) closeHandlers.splice(index, 1);
          };
        },
        close: () => stream.close(),
        /** What has already arrived, for a caller that needs the screen rather than a stream. */
        recent: () => buffered,
      });
    });
  });
}

/**
 * Run a command through an interactive shell and collect its output.
 *
 * The fallback for firmware that has no exec channel. An interactive CLI has no
 * idea where a command's output ends, so the collector waits for the prompt to
 * come back: the `prompt` pattern is the device's own CLI prompt, matched after
 * the echo of the command. When the pattern does not appear the wait ends on the
 * timeout with whatever arrived, which is still better than failing outright.
 */
export async function runInShell(
  channel: SshShellChannel,
  command: string,
  prompt: RegExp,
  timeoutMs: number,
): Promise<ExecResult> {
  return new Promise<ExecResult>((resolve, reject) => {
    const startedAt = Date.now();
    let output = '';
    let primed = '';
    let echoed = false;
    let settled = false;
    let paged = false;
    let pagerAnswers = 0;
    /**
     * The pager is answered, not waited out.
     *
     * Reported: `show interfaces status` on a 48-port switch took 63 s and returned
     * nothing while `show vlan brief` worked. The switch was paging: it printed one
     * screen, waited for a key, and the wait expired — so the table was truncated
     * before the rows a parser needs had arrived. A space advances it (and is what
     * the CLI expects); `q` would abandon the command.
     */
    const answerPager = (text: string) => {
      /**
       * The prompt can arrive in the same chunk as the pager, so the flag is set
       * whenever a pager token appears at all; the space is only sent when the
       * chunk *ends* in one — that is the moment the device is actually waiting.
       */
      if (!PAGER_PROMPT.test(text)) return;
      paged = true;
      if (!PAGER_PROMPT.test(text.slice(-200))) return;
      pagerAnswers += 1;
      // Bounded: a device that ignores the space must not be fed forever.
      if (pagerAnswers <= 64) channel.write(' ');
    };
    let offData: (() => void) | undefined;
    let offClose: (() => void) | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      /**
       * Detach: a session lives as long as the operator's screen, and a handler that stayed
       * attached after its command finished kept appending every later chunk to a buffer nobody
       * would read again — memory that grew with the whole transcript.
       */
      offData?.();
      offClose?.();
      const durationMs = Date.now() - startedAt;
      if (error) {
        reject(error);
        return;
      }
      /**
       * A wait that ended without the prompt did not produce an answer, even when
       * text arrived. Saying so is the difference between "the switch has no
       * Ethernet ports" and "this read was cut off" — two problems with two
       * different fixes.
       */
      const completed = prompt.test(output) && output.trim().length > 0;
      resolve({
        output,
        exitCode: 0,
        durationMs,
        ...(paged ? { paged: true } : {}),
        ...(completed ? {} : { failed: 'timeout' as const }),
      });
    };
    const timer = setTimeout(() => finish(), timeoutMs);
    offClose = channel.onClose((reason) => finish(new SshError(reason || 'The device closed the session.', 'closed')));
    /**
     * The screen before this command, skipped.
     *
     * A channel replays what the device already printed, so a handler attached after the banner
     * still sees the prompt. That replay is history, and history must not be read as this
     * command's answer: on a session the operator logged in by hand, the screen holds the same
     * command typed earlier, and matching *that* echo returned the whole tail of their session —
     * earlier refusals included — as this command's output. Everything already on the screen
     * when the command is sent is therefore dropped, and the wait starts at the command itself.
     */
    let history = channel.recent().length;
    offData = channel.onData((chunk) => {
      let text = chunk;
      if (history > 0) {
        const skip = Math.min(history, text.length);
        history -= skip;
        text = text.slice(skip);
        if (!text) return;
      }
      // The prompt left over from the previous command (or from connecting) is not
      // the answer. Only a prompt that arrives *after* the command is written ends
      // the wait; treating the old one as the end would return the previous
      // command's output, which is worse than a timeout because it looks correct.
      if (!echoed) {
        primed += text;
        /**
         * The echo arrives as the command followed by CR/LF, and it is matched
         * anywhere in the buffer — not only as a suffix.
         *
         * Reported (telnet review, same defect in shell mode): a device that echoes
         * the command and starts printing the answer in the same read left the wait
         * "still priming", so the answer was thrown away and the command timed out.
         * Text after the echo belongs to this command's answer and is kept.
         */
        const escaped = command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        /**
         * The **last** echo of the command, not the first.
         *
         * Reported: a read on a session the operator had logged in by hand collected nothing.
         * They had already typed the very command the read sends, so the screen held an echo of
         * it from their own typing; matching the first occurrence put this answer's start at
         * that old line, and the read returned the whole tail of their session — earlier
         * refusals, permissions and prompts included — instead of this command's answer. The
         * command just sent is the newest thing on the screen, so its echo is the last one.
         */
        const echo = lastMatch(new RegExp(escaped + '[\\s]*', 'g'), primed);
        if (!echo) {
          // A pager left over from an earlier command still has to be advanced, or
          // the echo of this command lands inside it and is never seen.
          answerPager(primed);
          return;
        }
        echoed = true;
        // Everything before the echo belongs to the previous command; everything
        // after it is already this answer.
        output = primed.slice(echo.index + echo[0].length);
        if (!output.trim()) return;
      }
      output += text;
      answerPager(output);
      if (prompt.test(output) && output.trim().length > 0) finish();
    });
    channel.write(command + '\r');
  });
}

/**
 * Write a block of configuration lines and wait for the prompt after the last one.
 *
 * Reported: a port change felt slow because every line waited for its own prompt — four round
 * trips for `configure terminal` / `interface …` / `shutdown` / `end`, each one a visible beat
 * on the screen. The device processes config lines in order anyway, so the whole block goes out
 * at once and the wait is for the prompt that follows the *last* line: one round trip instead
 * of one per line, with the same output collected for the transcript and the same timeout
 * semantics (a wait that ends without the prompt is reported as a timeout, not as success).
 *
 * The echo is not used as the delimiter here: a device echoes each line *between* the
 * responses of the lines before it, so the block's echo is never contiguous and a matcher
 * built on it would never fire. Completion is the prompt count — one per line — plus, when the
 * last line's echo did arrive, a prompt after it.
 */
export function runConfigLines(
  channel: SshShellChannel,
  lines: string[],
  prompt: RegExp,
  timeoutMs: number,
): Promise<ExecResult> {
  return new Promise<ExecResult>((resolve, reject) => {
    const startedAt = Date.now();
    const lastLine = lines[lines.length - 1] ?? '';
    let output = '';
    let settled = false;
    let paged = false;
    let pagerAnswers = 0;
    let offData: (() => void) | undefined;
    let offClose: (() => void) | undefined;
    const answerPager = (text: string) => {
      if (!PAGER_PROMPT.test(text)) return;
      paged = true;
      if (!PAGER_PROMPT.test(text.slice(-200))) return;
      pagerAnswers += 1;
      if (pagerAnswers <= 64) channel.write(' ');
    };
    const promptCount = () => (output.match(new RegExp(prompt.source, 'g')) ?? []).length;
    const finishedByPrompt = () => {
      if (promptCount() < lines.length) return false;
      const marker = lastLine ? output.lastIndexOf(lastLine) : -1;
      if (marker === -1) return true;
      return prompt.test(output.slice(marker + lastLine.length));
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      offData?.();
      offClose?.();
      const durationMs = Date.now() - startedAt;
      if (error) {
        reject(error);
        return;
      }
      const completed = finishedByPrompt() && output.trim().length > 0;
      resolve({
        output,
        exitCode: 0,
        durationMs,
        ...(paged ? { paged: true } : {}),
        ...(completed ? {} : { failed: 'timeout' as const }),
      });
    };
    const timer = setTimeout(() => finish(), timeoutMs);
    offClose = channel.onClose((reason) => finish(new SshError(reason || 'The device closed the session.', 'closed')));
    /** Everything already on the screen is history; the block's own text starts after it. */
    let history = channel.recent().length;
    offData = channel.onData((chunk) => {
      let text = chunk;
      if (history > 0) {
        const skip = Math.min(history, text.length);
        history -= skip;
        text = text.slice(skip);
        if (!text) return;
      }
      output += text;
      answerPager(output);
      if (finishedByPrompt()) finish();
    });
    channel.write(lines.join('\r\n') + '\r');
  });
}

/**
 * The last match of a repeated pattern, with the shape `exec` would have returned.
 *
 * A screen is a history, and the same command can appear in it more than once — a session the
 * operator logs in by hand re-uses the names the read sends. Finding the last echo is what makes
 * "everything after the echo" mean *this* command's answer.
 */
function lastMatch(pattern: RegExp, text: string): RegExpExecArray | null {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const all = new RegExp(pattern.source, flags);
  let found: RegExpExecArray | null = null;
  for (let match = all.exec(text); match; match = all.exec(text)) {
    found = match;
    // A zero-length match would loop forever otherwise.
    if (match[0] === '') all.lastIndex += 1;
  }
  return found;
}

/**
 * The device is asking for the enable secret.
 *
 * `Switch> enable` answers `Password:` with nothing else on the line. Older IOS
 * prints `Password: `, Comware prints `Password:`, Aruba prints `Password:` too,
 * and some firmware asks `Enter password:`. Matching the prompt rather than a
 * fixed string is what makes this work across them.
 */
export const ENABLE_PROMPT = /(?:password|passwd|secret)\s*[:：]\s*$/i;

/**
 * Enter privileged mode and report whether it worked.
 *
 * Reported problem: the switch has an admin account and `enable` wants a secret
 * before the session becomes privileged. Every read and every change stays
 * available-but-refused at `Switch>`, so the device looked unreadable.
 *
 * The step is driven through the interactive channel because that is where a
 * password prompt can be answered at all: an exec channel has no way to reply to
 * `Password:`.
 */
export async function enterEnableMode(
  channel: SshShellChannel,
  secret: string,
  privilegedPrompt: RegExp,
  timeoutMs = 15_000,
  forceEnable = false,
): Promise<{ entered: boolean; output: string }> {
  return new Promise((resolve) => {
    let output = '';
    let sentEnable = false;
    let sentSecret = false;
    let promptAvailable = false;
    let settled = false;

    let offData: (() => void) | undefined;
    const finish = (entered: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      offData?.();
      resolve({ entered, output });
    };
    const timer = setTimeout(() => finish(false), timeoutMs);

    offData = channel.onData((chunk) => {
      output += chunk;
      const tail = output.slice(-400);
      // Answer the password prompt once. Sending it twice would lock the account
      // on firmware that counts failed attempts.
      if (!sentSecret && ENABLE_PROMPT.test(tail)) {
        promptAvailable = true;
        sentSecret = true;
        channel.write(secret + '\r');
        return;
      }
      if (sentSecret) {
        if (/%\s*(bad secrets|access denied|incorrect|invalid)/i.test(output)) {
          finish(false);
          return;
        }
        // Privileged mode is confirmed by the prompt, not by the absence of an
        // error: a wrong secret on some firmware just prints the same prompt again.
        if (privilegedPrompt.test(tail) && !ENABLE_PROMPT.test(tail)) finish(true);
        return;
      }
      if (!sentEnable && !forceEnable && /[#]\s*$/.test(tail)) {
        promptAvailable = true;
        // The caller normally treats `#` as privileged. Cisco IOS can be configured
        // to show `#` at a lower privilege level, so callers that verified that level
        // can explicitly request an enable attempt even from this prompt.
        finish(true);
        return;
      }
      if (!sentEnable && (forceEnable ? /[#>]\s*$/.test(tail) : /[>]\s*$/.test(tail))) {
        promptAvailable = true;
        if (!secret) {
          /**
           * No secret stored. Asking for enable would leave the device waiting at
           * `Password:` with nobody to answer, which hangs the session; the honest
           * answer is that this connection is not privileged, so the caller can say
           * "add the enable secret" instead of "the device returned nothing".
           */
          finish(false);
          return;
        }
        sentEnable = true;
        channel.write('enable\r');
      }
    });
    // Some shell channels replay the current prompt to a new listener immediately.
    // In that case we've already acted on it; sending an extra CR after `enable`
    // can submit an empty password before the real secret. Nudge only if no prompt
    // was available in the replay/current stream.
    if (!promptAvailable) channel.write('\r');
  });
}

/**
 * Cisco IOS can display `#` while the account is below privilege 15. Confirm the
 * numeric level, then request `enable` even from `#` if the account needs elevation.
 */
export async function ensureCiscoPrivilege15(
  channel: SshShellChannel,
  secret: string,
  prompt: RegExp,
  timeoutMs = 12_000,
): Promise<{ entered: boolean; level: number | null; output: string }> {
  const readLevel = async () => {
    const result = await runInShell(channel, 'show privilege', prompt, timeoutMs);
    const match = result.output.match(/current privilege level is\s+(\d+)/i);
    return { level: match ? Number(match[1]) : null, output: result.output };
  };

  const before = await readLevel();
  if (before.level === null) return { entered: false, level: null, output: before.output };
  if (before.level >= 15) return { entered: true, level: before.level, output: before.output };
  if (!secret) return { entered: false, level: before.level, output: before.output };

  const enabled = await enterEnableMode(channel, secret, /#\s*$/, timeoutMs, true);
  const output = before.output + enabled.output;
  if (!enabled.entered) return { entered: false, level: before.level, output };
  const after = await readLevel();
  return {
    entered: after.level !== null && after.level >= 15,
    level: after.level,
    output: output + after.output,
  };
}

/** A socket-shaped handle kept only so a caller can drop a hung session. */
export type ClosableSocket = Socket;

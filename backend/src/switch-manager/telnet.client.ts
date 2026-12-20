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
   * Try the other password once if the device refuses the first.
   *
   * Reported, twice: telnet still says the credentials are wrong. A device answers a
   * credential it received but did not accept with `% Authentication failed` — and the
   * *same* answer for a password that never arrived intact (a stray control byte, the
   * enable secret saved in the password field, an old password that was replaced). One
   * retry with the enable secret as the password turns that into a working session
   * instead of an error the operator cannot act on, and it is reported as such.
   */
  alternatePassword?: string;
  /**
   * Accept the login the operator just typed into the terminal, when it asked for a username
   * that could not be stored.
   *
   * Reported: the form now (correctly) lets a telnet switch be saved with no account — but this
   * device's vty really does ask for one, and the answer was a dead end. The terminal is the
   * place where the account is already known and already proven: the operator typed it. This
   * flag lets the session use those credentials instead of refusing them, so the terminal opens,
   * and the account can then be saved from the same session.
   */
  recoveredCredentials?: boolean;
  /**
   * A session the console does not try to log in on at all.
   *
   * Reported requirement: open the switch, type the username, the password and `enable`, and then
   * collect everything from that same session. A device whose credentials are not stored — or not
   * right — cannot be logged in by the console, and driving the handshake anyway would answer a
   * prompt with the wrong thing and take the keyboard away from the operator. Here the stream is
   * handed over as soon as it connects and every prompt is answered by what is typed.
   */
  manualLogin?: boolean;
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
  /**
   * The transport this session actually is. Telnet has a single stream, so there is no
   * exec channel to choose and the command transport setting does not apply to it; the
   * runner reads this so it never probes for one.
   */
  transport: 'telnet';
  /**
   * The account the device accepted at login, when one was used.
   *
   * Empty on a password-only vty. It exists so the terminal can offer to **save** the account
   * the operator typed, instead of asking for it again — and so a read taken from that session
   * reports who it logged in as.
   */
  loginUsername: string;
  /**
   * Tell the login handshake what the operator typed at a username prompt.
   *
   * Only used in the recovery path: the empty-username case waits for the operator instead of
   * refusing, and the password that follows is then answered by the same state machine.
   */
  noteTypedAccount(username: string): void;
  /** True once the login is done, so the bridge will not keep hand-holding a settled session. */
  loginSettled(): boolean;
  /** True while the login is waiting for the operator's account at `Username:`. */
  waitingForAccount(): boolean;
  /** True when the console never drives this login; the operator types all of it. */
  manual?: boolean;
  /** A reason the login could not proceed, when it already knows one. */
  loginFailure(): string;
};

export type TelnetShellChannel = {
  write(data: string): void;
  resize(columns: number, rows: number): void;
  /** Subscribes; the returned function detaches the handler again. */
  onData(handler: (chunk: string) => void): () => void;
  /** Subscribes; the returned function detaches the handler again. */
  onClose(handler: (reason: string) => void): () => void;
  close(): void;
  /** The tail of what the device has already printed, for a read over this same session. */
  recent(): string;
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
/**
 * A prompt line, as a line: `Switch#`, `Switch>`, `Switch> ` with the trailing space
 * a real device sends, `<Switch>`, `Switch#show run`.
 *
 * Anchored at the *start of a line* rather than matched loosely, so a line of a
 * `show` table (`Gi1/0/1  connected  20`) or a `Username:` prompt can never be read as
 * the prompt that says "the login finished".
 */
const PROMPT_LINE = /^[\s\u0000-\u001f]*[^\r\n]{0,80}?[#>](?=\s|$)/;
/** The user prompt, without requiring it to be the end of the buffer. */
const USER_PROMPT_ANYWHERE = /(?:user\s*name|username|login|user)\s*[:：]/i;
const PASSWORD_PROMPT_ANYWHERE = /(?:password|passwd|secret)\s*[:：]/i;
/** Why a device refused a credential, in the wordings the field produces. */
const REJECTION = /% ?(?:bad secrets?|access denied|login invalid|authentication failed|authorization failed)|authentication failed|incorrect (?:user ?name|password)|login incorrect|invalid (?:user ?name|password)|access denied/i;
/** Lines a device prints *before* asking for credentials again. */
const RETRY_LINE = /(?:user\s*name|username|login|user|password|passwd)\s*[:：]\s*$/im;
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

/**
 * The line ending the device wants, remembered per host.
 *
 * Reported from the field: credentials that are stored correctly are still refused.
 * One cause is mechanical — a device that expects a bare CR never sees the username
 * arrive when it is sent with CR LF, so it asks again, and the retry is then read as
 * "rejected". Rather than guess, the first login tries CR LF (what RFC 854 specifies)
 * and, when the device asks for the same thing twice, retries with CR only; the
 * ending that worked is remembered for that host so the retry happens once.
 */
const lineEndingByHost = new Map<string, '\r\n' | '\r'>();

export function openTelnetSession(options: TelnetOptions): Promise<TelnetSession> {
  const readyTimeout = options.readyTimeoutMs ?? 15_000;
  return new Promise<TelnetSession>((resolve, reject) => {
    const socket = createConnection({ host: options.host, port: options.port });
    socket.setNoDelay(true);

    let raw = '';
    const dataHandlers: ((chunk: string) => void)[] = [];
    /** Readers of the same filtered stream, used by `exec` so it never sees IAC bytes. */
    const execTextHandlers = new Set<(chunk: string) => void>();
    /** Serialize command transactions: Telnet has one byte stream and one prompt. */
    let execTail: Promise<void> = Promise.resolve();
    /** A timed-out command leaves the unframed stream ambiguous; never reuse it. */
    let execDesynchronized = false;
    const closeHandlers: ((reason: string) => void)[] = [];
    let loggedIn = false;
    /** Which credential step the handshake is at; a step is answered once per attempt. */
    let step: 'user' | 'password' | 'prompt' | 'enable-secret' | 'enable-prompt' | 'done' = 'user';
    /** `enable` has been sent (or the session arrived privileged). */
    let sentEnable = false;
    let sentEnableSecret = false;
    /** How many times each prompt has been answered, so a repeat is recognised. */
    /**
     * True once the device has actually asked for a username.
     *
     * A `Password:` prompt with this still false is a line-password login, and the
     * password belongs there instead of the username.
     */
    let askedUser = false;
    /**
     * The username the device accepted, when it asked for one.
     *
     * Only meaningful for the recovery path (see `recoveredCredentials`): it is what the operator
     * typed into the terminal, and it is handed back so it can be stored rather than retyped.
     */
    let acceptedUsername = '';
    /**
     * The recovery path is waiting for the operator to type the username at this prompt.
     *
     * Nothing is written by the login state machine in that case: the input comes from the
     * terminal, one keystroke at a time, and `noteTypedAccount()` tells this handshake what it
     * was so the password step that follows can be answered by the state machine.
     */
    let waitingForTypedAccount = false;
    let userAnswers = 0;
    let passwordAnswers = 0;
    /** The password that works, once one does; also what the session reports. */
    let passwordUsed = options.password;
    let triedAlternatePassword = false;
    /**
     * The line ending, and whether it was already tried the other way.
     *
     * A device that wants a bare CR drops a line sent with CR LF; it then prints the
     * prompt again. That repeat is the signal to switch, which turns an endless
     * "wrong password" into one retry.
     */
    let lineEnding: '\r\n' | '\r' = lineEndingByHost.get(options.host) ?? '\r\n';
    let triedAlternateEnding = false;
    /** The prompt the device is showing, which is what a retry has to answer. */
    let lastAsked: 'user' | 'password' | 'enable' | '' = '';
    /**
     * How long a prompt is allowed to go unanswered before the other line ending is
     * tried.
     *
     * A credential that never arrives is *silent*: if the suffix swallowed the
     * device's prompt, no new text ever comes and nothing would react. This is the
     * only event left that can notice it, and it is armed for the first answer only.
     */
    let answerTimer: NodeJS.Timeout | undefined;
    const armAnswerWatch = (delayMs = 2_500) => {
      if (!triedAlternateEnding) {
        // Only one watch at a time, and a new answer restarts it.
        if (answerTimer) clearTimeout(answerTimer);
        answerTimer = setTimeout(() => {
          if (settled) return;
          if (!triedAlternateEnding) {
            triedAlternateEnding = true;
            lineEnding = lineEnding === '\r\n' ? '\r' : '\r\n';
            /**
             * Resend the answer to the prompt the device is actually showing, not the
             * last line that was written: the retry exists because a line was dropped,
             * and the outstanding question is the one that has to be answered again.
             */
            if (lastAsked === 'user') {
              step = 'password';
              socket.write(options.username + lineEnding);
            } else if (lastAsked === 'password') {
              step = 'prompt';
              socket.write(passwordUsed + lineEnding);
            } else if (lastAsked === 'enable') {
              if (sentEnableSecret) {
                // The `enable` line already arrived — the device is waiting at its
                // `Password:` for the *secret*. Resending `enable` there would be read
                // as the secret and refused (`% Bad secrets`) on a device that was
                // merely slow; the answer to the prompt actually showing is the secret.
                step = 'enable-prompt';
                if (options.enableSecret) socket.write(options.enableSecret + lineEnding);
              } else {
                step = 'enable-secret';
                socket.write('enable' + lineEnding);
              }
            } else {
              // Nothing has been asked yet: offer the first answer with the new ending.
              step = 'password';
              socket.write(options.username + lineEnding);
            }
          }
          // Whatever happened, the device is now allowed to take its time: the session
          // has to end on a real credential error, not on the connect timeout.
          armAnswerWatch(delayMs);
        }, delayMs);
        return;
      }
      /**
       * The other ending was tried and nothing moved.
       *
       * A silent device is not a credential answer, so it is reported for what it is:
       * it received both lines and said nothing. That is a different thing to fix than
       * a wrong password, and the message says so.
       */
      if (answerTimer) clearTimeout(answerTimer);
      answerTimer = setTimeout(() => {
        if (settled) return;
        fail(
          new TelnetError(
            'The device did not answer the credentials. The username and password were sent with both a CR LF and a bare CR line ending, ' +
              'and it stayed silent at its ' + (lastAsked || 'login') + ' prompt.',
            'timeout',
          ),
        );
      }, 8_000);
    };
    const clearAnswerWatch = () => {
      if (answerTimer) clearTimeout(answerTimer);
      answerTimer = undefined;
    };
    /** The device refused the credentials outright, in its own words. */
    let rejection = '';
    /** The password was rejected once and will be resent with the other ending. */
    let resendingPassword = false;
    /** How much of the raw stream the handshake has already acted on. */
    let consumed = 0;
    /** What the device said around the enable step, for the caller's diagnostics. */
    let enableOutput = '';
    /** The device refused the privileged secret; it is not retried. */
    let enableRejected = false;
    let privileged = false;
    let settled = false;
    /**
     * The session was already handed to the caller while the login was still open.
     *
     * Reported: the terminal could not open on a `login local` vty at all — the promise only
     * resolves once the login is done, and the login needs the account typed *into that very
     * screen*, so the screen waited two minutes for a keystroke it never got. The recovery
     * login therefore delivers the session as soon as it is waiting for the operator, and the
     * rest of the handshake runs on the already-delivered object.
     */
    let delivered = false;
    /** Why the login did not finish, once it is too late for a rejection to say so. */
    let loginFailureText = '';
    /**
     * Post-settle prompt answering: a device may restart its login *after* the handshake has
     * finished — a refused enable secret, an AAA server that gave up, a vty that recycles. The
     * console used to settle and go silent there, and the operator was left typing the account
     * by hand into a screen that showed nothing until Enter. The prompts are answered instead,
     * from the stored credentials, without tearing the session down.
     */
    /** How much of the stream the post-settle answers have acted on. */
    let postSettleConsumed = 0;
    /** What the post-settle exchange is currently waiting for. */
    let postSettleStep: 'idle' | 'login-password' | 'enable-password' = 'idle';
    /** Login restarts answered after the settle, bounded so a looping device cannot run forever. */
    let postSettleLogins = 0;
    /** `en` was sent by the post-settle answers (the enable cycle runs at most once there). */
    let postSettleEnableSent = false;
    /** Login passwords answered after the settle, bounded so a looping device cannot run for ever. */
    let postSettlePasswordAnswers = 0;

    const fail = (error: TelnetError) => {
      if (settled) return;
      settled = true;
      if (answerTimer) clearTimeout(answerTimer);
      if (nudgeTimer) clearTimeout(nudgeTimer);
      clearTimeout(timer);
      socket.destroy();
      /**
       * A login that fails after the session was delivered has nobody left to reject: the
       * terminal is already attached. The reason is kept for `loginFailure()` so the screen can
       * say what happened instead of staying silent.
       */
      if (delivered) {
        loginFailureText = error.message;
        return;
      }
      reject(error);
    };

    /**
     * The timeout names what the device was doing when time ran out.
     *
     * Reported: "it still cannot read anything", with a switch whose configuration shows
     * `aaa authentication login telnet group tacacs+ local`. In that setup the login is
     * checked against a TACACS+ server first, and a device that cannot reach it *stalls*
     * at the prompt instead of answering: there is no prompt to match, so the client can
     * only report silence. Saying which step was in progress turns "it does nothing" into
     * "it stopped before it asked for a password", which is a fault an operator can take
     * to the network team.
     */
    /**
     * What the client was waiting for when the device went quiet.
     *
     * Reported with a real configuration: `aaa authentication login telnet group tacacs+
     * local` on the vty. A TACACS+/RADIUS server that is unreachable makes the login
     * *stall* — no prompt arrives at all — so the only honest report is silence plus the
     * step it happened in. "It does nothing" becomes "it stopped while the login was
     * being checked", which is a fault for the network team, not the password.
     */
    const silentReason = (): string => {
      const where =
        step === 'user' || step === 'password'
          ? 'the login was being checked'
          : step === 'enable-secret' || step === 'enable-prompt'
            ? 'the enable secret was being checked'
            : 'the command prompt was expected';
      const hint =
        step === 'user' || step === 'password'
          ? ' A configuration with `aaa authentication login ... group tacacs+` checks every login against' +
            ' that server first, so a TACACS+/RADIUS host that cannot be reached makes the device wait instead of answering.'
          : '';
      return `The device did not answer the telnet connection in time (it went quiet while ${where}).${hint}`;
    };

    /**
     * The login timeout, in one place.
     *
     * A recovery login hands the session to the terminal *before* it is finished, so this timer
     * is armed twice and cancelled once: when the session is handed over, the operator is given
     * the whole patience again from the moment the account was typed.
     */
    let timer = setTimeout(
      () => fail(new TelnetError(silentReason(), 'timeout')),
      readyTimeout,
    );
    const restartTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(new TelnetError(silentReason(), 'timeout')), readyTimeout);
    };
    /**
     * The opening nudge for a server that waits for one line before it says anything.
     *
     * Armed, not sent: a line written into a login prompt is a *login attempt*, and a device
     * that counts attempts answers it with `% Login invalid` before any configured credential
     * exists to refuse — which failed the whole automatic login on the client's own opening
     * byte, while a hand-typed session (which never sent such a line) walked straight in.
     * The nudge now goes out only while the device has said nothing at all: every switch that
     * greets on connect never sees it, and a server that truly waits for a line still gets one.
     */
    let nudgeTimer: NodeJS.Timeout | undefined;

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
    const masked = (text: string) =>
      [options.password, options.alternatePassword ?? '', options.enableSecret ?? '']
        .filter(Boolean)
        .reduce((safe, secret) => safe.split(secret).join('********'), text);

    const push = (text: string) => {
      if (!text) return;
      raw = (raw + text).slice(-64 * 1024);
      const safe = masked(text);
      for (const handler of dataHandlers) handler(safe);
      for (const handler of execTextHandlers) handler(safe);
      // Login is driven from the same stream the callers read, so a device that
      // greets with `Username:` before anything else is answered immediately.
      if (!loggedIn) answerLogin();
      /**
       * After the handshake — or immediately after a settle that happened *inside* the call
       * above: a device can print `% Authentication failed` and a fresh `Username:` in the
       * same chunk, and that prompt must not wait for a next chunk that never comes.
       */
      if (loggedIn) answerAfterSettle();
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
      if (answerTimer) clearTimeout(answerTimer);
      if (nudgeTimer) clearTimeout(nudgeTimer);
      clearTimeout(timer);
      /**
       * Whatever the device said *around* this settle and has not been answered yet — a
       * rejection followed by `Username:` in the same chunk, for instance — belongs to the
       * post-settle answers, which start reading from here rather than skipping it.
       */
      postSettleConsumed = consumed;
      // Delivered early (recovery login): the caller already holds this session.
      if (delivered) return;
      resolve(buildSession());
    };

    /**
     * Hand the session over while the login is still waiting for the operator's account.
     *
     * The channel has to exist before the password prompt arrives, because the keystrokes that
     * answer `Username:` come from that channel. Everything the caller reads later
     * (`loginSettled`, `loginUsername`, `loginFailure`) is a live read of this closure, so the
     * partially finished handshake keeps working on the delivered session.
     */
    const deliverForRecovery = () => {
      if (delivered) return;
      delivered = true;
      if (answerTimer) clearTimeout(answerTimer);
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
      /**
       * While the operator is typing the account, the handshake stays out of the way.
       *
       * The device's `Username:` prompt is answered from the keyboard in the terminal, byte
       * for byte. Acting on the prompt here would answer it a second time — with the empty
       * stored username — and the account the operator typed would be reported as one that was
       * never asked for. `noteTypedAccount()` resumes the handshake at the password step.
       */
      if (waitingForTypedAccount) return;
      /**
       * A manual session is the operator's.
       *
       * Nothing is sent from here: the login, `enable` and every command come from the keyboard,
       * so an answer from the state machine would be a second answer to a prompt the operator is
       * already typing at.
       */
      if (options.manualLogin) return;

      const tail = raw.slice(consumed);
      if (!tail.trim()) return;

      /**
       * A prompt line anywhere in the text, and what the prompt actually says.
       *
       * The prompt is matched as a line, and only the last one counts: a device prints
       * its banner first and its prompt last. `#` is privileged, `>` is not.
       */
      const promptMatch = [...tail.matchAll(new RegExp(PROMPT_LINE.source, 'gm'))].pop();
      const atPrompt = Boolean(promptMatch) && !PASSWORD_PROMPT.test(tail) && !LOGIN_PROMPT.test(tail);
      const promptIsPrivileged = Boolean(promptMatch && promptMatch[0].includes('#'));

      /**
       * A rejection only counts against an answer this handshake actually sent.
       *
       * A banner that mentions `access denied`, or the device refusing the client's own
       * opening line, arrive before any configured credential exists to refuse. Failing on
       * those blamed the stored username and password for text that was never about them —
       * the automatic login died while a hand-typed session, which answers nothing, walked
       * straight in. Once a credential *has* been sent the device's own words are evidence
       * and are handled exactly as before.
       */
      const rejected =
        REJECTION.test(tail) && (userAnswers > 0 || passwordAnswers > 0 || sentEnableSecret);
      if (rejected) {
        clearAnswerWatch();
        /**
         * A rejection means different things depending on where it happened.
         *
         * During the `enable` step it is *not* a credential problem: the login was
         * fine and only the privileged secret was wrong, so the session opens
         * unprivileged and the caller reports that — the message an operator can act
         * on. During login it is a credential problem, but before it is reported the
         * line ending gets one chance to be the real cause.
         */
        if (sentEnableSecret) {
          enableRejected = true;
          enableOutput = raw.slice(-400);
          loggedIn = true;
          settle();
          return;
        }
        // The device's own line, not the prompt that follows it: the message is what an
        // operator compares against the switch configuration.
        const deviceLine =
          tail
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find((line) => line && REJECTION.test(line)) ?? '';
        /**
         * One retry with the other stored secret.
         *
         * The device answered — it received *something* — but refused it. The most
         * common reason in this product is that the connection password and the
         * privileged secret were swapped when they were saved, or that the password was
         * changed on the switch and the new one was typed into the enable field. Trying
         * the other secret once costs one login attempt and turns a dead end into a
         * working session; whichever one works is remembered for the rest of the
         * session, so commands are not sent on a half-finished login.
         */
        if (!triedAlternatePassword && options.alternatePassword && options.alternatePassword !== passwordUsed) {
          triedAlternatePassword = true;
          passwordUsed = options.alternatePassword;
          passwordAnswers = 0;
          consumed = raw.length;
          /**
           * The retry starts from whatever the device is showing *now*: a refused
           * password usually sends it back to `Username:`, some builds keep the
           * password prompt. The answer is written immediately rather than waiting for
           * another prompt, because the prompt that triggers the retry is already in
           * the text being read.
           */
          if (USER_PROMPT_ANYWHERE.test(tail)) {
            /**
             * Only an account that exists is resent.
             *
             * A password-only vty that refuses the password asks for it again, sometimes with
             * a `Username:` line in the text being read (a reused buffer, or a banner). Sending
             * an empty username there would answer the password prompt with a blank line and
             * report the retry as "an account was tried" when no account exists.
             */
            if (options.username) {
              step = 'password';
              lastAsked = 'user';
              acceptedUsername = options.username;
              socket.write(options.username + lineEnding);
            } else {
              step = 'prompt';
              lastAsked = 'password';
              socket.write(passwordUsed + lineEnding);
            }
          } else {
            step = 'prompt';
            lastAsked = 'password';
            socket.write(passwordUsed + lineEnding);
          }
          armAnswerWatch();
          return;
        }
        rejection = deviceLine;
        fail(
          new TelnetError(
            (rejection
              ? 'The device rejected the login: ' + rejection.slice(0, 200) + '.'
              : 'The device rejected the login.') +
              /**
               * What was tried, named exactly.
               *
               * Reported with telnet: the message said "the stored username or password" even
               * when no username was stored — a password-only vty — and said "two passwords"
               * without saying which. Naming what was actually sent is what makes the next
               * step obvious, and it differs per setup: an account (username + password), a
               * line password (no username), and the enable secret as the only retry.
               */
              (askedUser && acceptedUsername
                ? ' An account was tried (username and password) and refused.'
                : askedUser
                  ? ' The device asked for a username, but none is stored: this vty needs an account, so add one above.'
                  : ' A line password was tried (no username, because none is stored) and refused.') +
              (options.alternatePassword && options.alternatePassword !== options.password
                ? ' The enable secret was then tried as the password, and refused too.'
                : ' The enable secret was not used as a password.') +
              /**
               * What the device asked for, which is the clue that separates a wrong
               * password from a wrong *kind* of login: a vty with `password …` and
               * `login` never asks for a username, and telling the operator that is
               * what turns this message into an action.
               */
              (askedUser
                ? ' The device asked for a username as well, so this is the account, not the login style:' +
                  ' either the password is not the one this account has, or the authentication method list' +
                  ' checks a server first (`aaa authentication login … group tacacs+ local`) and that server' +
                  ' is not answering. Prove the password without the server in the way: create a temporary' +
                  ' account with `username test privilege 15 secret 0 <password>` and try it; if that works,' +
                  ' the stored password was wrong. If it also fails, the vty is not checking local accounts —' +
                  ' put `login local` on the `line vty` lines (they have no `login authentication` of their own,' +
                  ' so they use the default list) or reorder the list to `aaa authentication login telnet local' +
                  ' group tacacs+`.'
                : ' The device never asked for a username — that is a vty with `password …` and `login`,' +
                  ' which ignores the username and checks only that one line password.') +
              ' The vty lines must accept telnet (`transport input telnet` or `all`), and their ' +
              '`login` method decides which of the two shapes above applies. To get in regardless, ' +
              'open the switch and press "Log in by hand": the username, the password and `enable` ' +
              'are then typed in the terminal, and one press of "Read switch" collects everything ' +
              'from that session.',
            'auth',
          ),
        );
        return;
      }

      /**
       * The login prompts are matched anywhere, not only at the end of the buffer.
       *
       * Reported: a device that prints `User Name:` followed by other text (a banner
       * line, or its own `
`) never had the username sent, because the prompt was
       * only accepted as the very last thing received. Any prompt in the new text
       * means the device is waiting for that answer.
       */
      const atPassword = PASSWORD_PROMPT_ANYWHERE.test(tail);
      const atUser = !atPassword && USER_PROMPT_ANYWHERE.test(tail);

      /**
       * A prompt for something the handshake is not waiting for means the line it sent
       * did not arrive.
       *
       * Reported: correct credentials refused over telnet. A device that only accepts a
       * bare CR drops a line sent with CR LF and asks the same question again — no
       * error, just the prompt. The retry itself is decided by the answer watch (which
       * also covers a device that stays *silent*), so nothing is sent from here. One
       * exception is worth keeping: a second rejection after the other ending was tried
       * is a real credential error, and the rejection branch above handles it.
       */
      if (atUser) lastAsked = 'user';
      if (atPassword && (step === 'password' || step === 'enable-secret' || step === 'enable-prompt'))
        lastAsked = step === 'password' ? 'password' : 'enable';

      if (atUser) {
        /**
         * Whenever the device asks for the account — as the first step, or again because it
         * restarted the login after a refusal. Answering only when `step` happened to be
         * `user` left a re-asked `Username:` on screen until the answer watch resent the
         * *password* at it, which is where a correct login turned into
         * `% Authentication failed`. The bound keeps a device that loops on its login prompt
         * from being answered for ever.
         */
        if (userAnswers >= 5) {
          fail(
            new TelnetError(
              'The device kept asking for a username after the account was sent five times, so the login cannot complete. ' +
                'Open the terminal on this switch and press "Log in by hand" to type the account yourself.',
              'auth',
            ),
          );
          return;
        }
        askedUser = true;
        userAnswers += 1;
        consumed = raw.length;
        step = 'password';
        /**
         * A device that asks for a username gets one — unless none is stored.
         *
         * Reported: the form asked for a username and a password even when telnet was the
         * chosen transport. A telnet login may legitimately be a password only, so an empty
         * username must not turn into an empty line sent at the prompt: the password prompt
         * that follows is the credential, and it is answered below.
         */
        if (!options.username) {
          /**
           * The device wants an account and none is stored.
           *
           * Reported: with telnet, the form asked for a username because the client would
           * answer an empty one — which a `login local` vty refuses, and which a
           * password-only vty never asks for. Waiting out the timeout here would report
           * "the device went quiet", which is the wrong fault: the fix is one field in the
           * form, so the message names it.
           *
           * The terminal takes the other branch. There the operator has *just typed* the
           * account in front of us, so refusing to use it made the one screen that can solve
           * this the one screen that could not: the login typed at the terminal is used, and
           * handed back with the session so it can be stored.
           */
          if (!options.recoveredCredentials) {
            fail(
              new TelnetError(
                'The device asked for a username, but none is stored for this switch: this vty needs an account.' +
                  ' Open the terminal on this switch and log in by hand — the account you type there can then be saved.',
                'auth',
              ),
            );
            return;
          }
          // Recovery: take what the operator typed. Nothing is sent here — the shell bridge
          // answers the prompt with the operator's own input, and this handshake only reads
          // the password that follows.
          waitingForTypedAccount = true;
          /** The terminal is opened *now*: the account it waits for is typed on that screen. */
          deliverForRecovery();
          return;
        }
        /**
         * The account that is being sent is remembered.
         *
         * It is what the terminal reports so the operator can save it, and what a read reports
         * as the login it used. A password-only vty never reaches this branch, so its value
         * stays empty — which is the honest answer there.
         */
        acceptedUsername = options.username;
        /**
         * The device asked for the account *again*: the line never arrived.
         *
         * A device that only accepts a bare CR drops a CR LF line and re-asks the same
         * question — no error, just the prompt (its own words from the field). That re-ask
         * is incoming data saying which ending is wrong, so the ending flips here, on the
         * prompt itself — not on a timer that a device which keeps talking never allows
         * to fire, which is how correct credentials used to end at "sent five times".
         */
        if (userAnswers > 1 && !triedAlternateEnding) {
          triedAlternateEnding = true;
          lineEnding = lineEnding === '\r\n' ? '\r' : '\r\n';
        }
        socket.write(options.username + lineEnding);
        armAnswerWatch();
        return;
      }
      /**
       * A `Password:` the device asks *before* it ever asked for a username.
       *
       * Reported, again: `% Authentication failed` with a password that works. One
       * mechanical cause is a vty that uses a **line password** — `line vty 0 4` +
       * `password …` + `login`, with no `login local` — which asks for the password
       * only: there is no `Username:` prompt at all. This client was waiting for a
       * username, so it answered the password prompt with the *username*, and the device
       * refused it. The prompt itself says which of the two it wants, so the password is
       * sent when no username was ever asked for. Nothing is guessed: when the device
       * asked for a username, that is still what is sent.
       */
      const askedPasswordOnly = step === 'user' && !askedUser;
      if (atPassword && (step === 'password' || askedPasswordOnly)) {
        /** Mirrors the username bound: a device that re-asks for ever is not answered for ever. */
        if (passwordAnswers >= 5) {
          fail(
            new TelnetError(
              'The device kept asking for the password after it was sent five times, so the login cannot complete. ' +
                'Open the terminal on this switch and press "Log in by hand" to type the account yourself.',
              'auth',
            ),
          );
          return;
        }
        passwordAnswers += 1;
        /** Asked again for the password: the line never arrived — flip the ending, once. */
        if (passwordAnswers > 1 && !triedAlternateEnding) {
          triedAlternateEnding = true;
          lineEnding = lineEnding === '\r\n' ? '\r' : '\r\n';
        }
        consumed = raw.length;
        step = 'prompt';
        socket.write(passwordUsed + lineEnding);
        armAnswerWatch();
        return;
      }
      if (atPassword && (step === 'enable-secret' || step === 'enable-prompt')) {
        /** Asked again for the secret: the line never arrived — flip the ending, once. */
        if (step === 'enable-prompt' && !triedAlternateEnding) {
          triedAlternateEnding = true;
          lineEnding = lineEnding === '\r\n' ? '\r' : '\r\n';
        }
        consumed = raw.length;
        step = 'enable-prompt';
        sentEnableSecret = true;
        if (options.enableSecret) socket.write(options.enableSecret + lineEnding);
        return;
      }
      if (!atPrompt) return;

      /**
       * A prompt. What happens next follows from `step`, never from a `sent…` flag that
       * stays true for ever: a device that asks the same question twice is answered
       * twice, which is what a device that dropped the first line needs.
       */
      consumed = raw.length;
      privileged = promptIsPrivileged || privileged;

      if (step === 'user' || step === 'password') {
        // A prompt before the credentials were sent: the device opened a shell with no
        // login (a serial box, or `line vty ... no login`). It is usable — and when a
        // privileged secret is stored, the enable step still belongs to this handshake:
        // a shell resting at `>` is exactly where `en` goes next, login or no login, so
        // the same `enable` → secret → `#` cycle runs here instead of leaving the
        // session unprivileged for the operator to type `en` into.
        if (!privileged && !sentEnable && !enableRejected && options.enableSecret && !promptIsPrivileged) {
          sentEnable = true;
          step = 'enable-secret';
          socket.write('enable' + lineEnding);
          armAnswerWatch();
          return;
        }
        step = 'done';
        loggedIn = true;
        settle();
        return;
      }
      if (step === 'enable-secret') {
        // `enable` was answered without asking for anything: already privileged, or a
        // device that does not use a secret. Nothing left to try.
        step = 'done';
        loggedIn = true;
        settle();
        return;
      }
      if (!privileged && !sentEnable && !enableRejected && options.enableSecret) {
        sentEnable = true;
        step = 'enable-secret';
        socket.write('enable' + lineEnding);
        armAnswerWatch();
        return;
      }
      step = 'done';
      loggedIn = true;
      settle();
    };

    /**
     * Answer the device's prompts *after* the handshake has finished.
     *
     * Reported: after `% Authentication failed` the switch asked for `Username:` again and the
     * console said nothing — it had settled the login and stopped reading prompts, so the
     * operator was left typing the account by hand into a screen that showed nothing until
     * Enter. A device that restarts its login is still talking to us, and the answer is always
     * the same one a network engineer would give it: `Username:` → the stored account,
     * `Password:` → the stored password (the enable secret when `enable` is what asked), `>` →
     * `en` once — and never `en` again after the secret was refused. Bounded, and it never
     * tears the session down: a dead login here would destroy a screen the operator is using.
     */
    const answerAfterSettle = () => {
      /** The keyboard owns the account prompt when the handshake is waiting for it typed. */
      if (waitingForTypedAccount) return;
      const tail = raw.slice(postSettleConsumed);
      if (!tail.trim()) return;
      /** The enable step was refused: no more `en`, whatever the device prints next. */
      if (postSettleStep === 'enable-password' && REJECTION.test(tail)) {
        enableRejected = true;
        postSettleStep = 'idle';
      }
      /**
       * Only what the device is resting on *now* counts: the tail-anchored prompts — a banner
       * that merely mentions `Login:` mid-text must not be answered with the account.
       */
      const atPassword = PASSWORD_PROMPT.test(tail);
      const atUser = !atPassword && LOGIN_PROMPT.test(tail);
      const cliMatch = tail.match(/(?:^|[\r\n])[^\r\n]{0,64}?[>#][ \t]*$/);
      const atPrompt = Boolean(cliMatch);
      if (atUser) {
        postSettleConsumed = raw.length;
        if (postSettleLogins >= 4) {
          /**
           * The device is looping on its login: the handshake has answered four times, so the
           * account prompt goes to the keyboard — the same hand-over a first login with no
           * stored account uses, so typing there is live and the password that follows is
           * still answered by the console.
           */
          waitingForTypedAccount = true;
          return;
        }
        postSettleLogins += 1;
        if (options.username) {
          acceptedUsername = options.username;
          socket.write(options.username + lineEnding);
          postSettleStep = 'login-password';
        } else {
          waitingForTypedAccount = true;
        }
        return;
      }
      if (atPassword) {
        postSettleConsumed = raw.length;
        if (postSettleStep === 'enable-password') {
          if (!enableRejected && options.enableSecret) socket.write(options.enableSecret + lineEnding);
          postSettleStep = 'idle';
          return;
        }
        if (postSettleStep === 'login-password') {
          /**
           * The password of a login *this console* restarted — sent whatever the device
           * refused before, bounded like every other answer here.
           */
          if (postSettlePasswordAnswers >= 6) return;
          postSettlePasswordAnswers += 1;
          socket.write(passwordUsed + lineEnding);
          postSettleStep = 'idle';
          return;
        }
        /**
         * A `Password:` this console did not provoke: the enable question asked by a
         * driver holding the session (a change entering privileged mode), or a device
         * that asks on its own. Answering it here would race the real driver with a
         * second line — the secret and the login password both landing at one prompt,
         * the loser read as a command. Whoever asked, answers.
         */
        return;
      }
      if (!atPrompt) return;
      postSettleConsumed = raw.length;
      const privilegedPrompt = Boolean(cliMatch && cliMatch[0].includes('#'));
      if (privilegedPrompt) {
        privileged = true;
        return;
      }
      /** The device handed over a shell: `en` with the stored secret, once, if it was never refused. */
      if (!enableRejected && options.enableSecret && !postSettleEnableSent) {
        postSettleEnableSent = true;
        postSettleStep = 'enable-password';
        socket.write('enable' + lineEnding);
      }
    };

    /**
     * Every line written to the device goes out in the ending the device accepts.
     *
     * The handshake, a command (`exec`) and the terminal all write through this one
     * point, so a device that only accepts a bare CR gets that ending from its own
     * first answer onwards — not only during the login. Before this, the login adapted
     * and then every command was sent with CR LF and silently ignored, which looked
     * like a switch that answers nothing.
     */
    const writeLine = (data: string) => {
      if (lineEnding === '\r\n') {
        socket.write(data);
        return;
      }
      socket.write(data.replace(/\r\n/g, lineEnding));
    };

    /** Diagnostics with the secrets masked, at the one point they leave the module. */
    const redact = (text: string) =>
      [options.password, options.alternatePassword ?? '', options.enableSecret ?? '']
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
      /**
       * Telnet is a stream, not two channels: there is no exec channel and no shell
       * channel to choose between. Saying so lets the runner skip the exec probe that
       * used to cost this transport 8 seconds per read before any command was sent.
       */
      transport: 'telnet' as const,
      /** Read live: the recovery login learns the account after this object was handed over. */
      get loginUsername() {
        return acceptedUsername;
      },
      noteTypedAccount: (username: string) => {
        /**
         * The account the operator typed is the account, full stop: it is marked accepted and
         * the password prompt that follows is answered by this handshake with the stored
         * password. Nothing is validated here — the device is the one that decides.
         */
        if (!waitingForTypedAccount) return;
        waitingForTypedAccount = false;
        acceptedUsername = username.slice(0, 120);
        askedUser = true;
        step = 'password';
        /**
         * Everything received so far is behind us.
         *
         * The `Username:` prompt and the echo of what was typed are part of the same stream, and
         * the password prompt comes after them. The next thing to answer is that password.
         */
        /**
         * If the device has *already* asked for the password, that prompt is answered now.
         *
         * In the terminal the account is typed and echoed, and the device usually prints
         * `Password:` in the same breath — before the operator's Enter reaches this handshake.
         * Consuming that text would leave the login waiting for a prompt that already arrived,
         * so the stream is rewound to the password prompt when there is one and the answer is
         * sent immediately.
         */
        // The prompt is matched case-insensitively, like everywhere else (`Password:`).
        const passwordAt = [
          ...raw.matchAll(new RegExp(PASSWORD_PROMPT_ANYWHERE.source, PASSWORD_PROMPT_ANYWHERE.flags + 'g')),
        ].pop();
        consumed = passwordAt?.index ?? raw.length;
        armAnswerWatch();
        answerLogin();
        /**
         * A fresh patience for the answer that follows.
         *
         * The operator may sit at the login prompt for as long as they like — that is not the
         * device going quiet. Once the account is in, the password step gets the full timeout
         * from this moment.
         */
        restartTimer();
      },
      loginSettled: () => loggedIn,
      /**
       * A manual session is never "settled" by the console, and that is not a failure: the
       * terminal does not put it through the login guard at all. Saying so here is what keeps a
       * read on that session honest.
       */
      manual: options.manualLogin === true,
      /**
       * True while the login is waiting for the operator to type the account.
       *
       * The terminal uses this to decide whether keystrokes belong on the wire: before the
       * account they do (that is the login), and after it they do not, because the console
       * answers the password that follows with the stored one — sending the operator's typing
       * as well would answer the same prompt twice.
       */
      waitingForAccount: () => waitingForTypedAccount,
      loginFailure: () => (settled && !loggedIn ? loginFailureText || 'The login did not complete.' : ''),
      exec: (command, timeoutMs = 20_000) => {
        const result = execTail.then(async () => {
          // A timeout or disconnect destroys command/prompt framing on this single stream.
          // Returning a failure is safer than sending another command into an unknown state.
          if (execDesynchronized || socket.destroyed) {
            return { output: '', exitCode: null, failed: 'timeout' as const };
          }
          const response = await execOnStream(writeLine, execTextHandlers, command, timeoutMs);
          if (response.failed === 'timeout') {
            execDesynchronized = true;
            socket.destroy();
          }
          return response;
        });
        // A failed command must not poison the queue; the next command still gets its turn.
        // The stream guard above ensures that "turn" cannot write after a timeout.
        execTail = result.then(() => undefined, () => undefined);
        return result;
      },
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

    /**
     * A manual session opens immediately.
     *
     * There is nothing to wait for: the device's first prompt is answered by the operator, so the
     * screen has to exist before it arrives.
     */
    if (options.manualLogin) socket.once('connect', () => deliverForRecovery());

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

    // A telnet server that speaks a line protocol waits for one line to start — but only
    // while it has said nothing itself. See `nudgeTimer`: silence is the signal, the
    // device's own greeting stops it, so a login prompt is never answered with an empty
    // attempt the device would count against the stored credentials.
    nudgeTimer = setTimeout(() => {
      if (settled || raw) return;
      socket.write(lineEnding);
    }, 1_000);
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
        const seen = recent();
        if (seen) handler(seen);
        return () => {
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
      close: () => {
        socket.end();
        socket.destroy();
      },
      recent,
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
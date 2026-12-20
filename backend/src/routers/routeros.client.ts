import { connect as connectTcp, type Socket } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { createHash } from 'node:crypto';

/**
 * Minimal MikroTik RouterOS API client, read-only.
 *
 * Every company router is a MikroTik device. This client speaks the binary
 * RouterOS API (TCP 8291, or TLS 8292 when the router has a certificate
 * configured) and issues ONLY `print`-class commands: identity, resources,
 * interfaces and addresses. There is deliberately no code path that sends a
 * `set`, `add`, `remove` or `/system reboot` — changing router configuration is
 * not this product's job unless an operator does it by hand at the terminal.
 *
 * Wire format (verified against a working implementation of the protocol):
 * every string is prefixed by a variable-length length descriptor (1 byte for
 * lengths < 128, 2 bytes with the top bits `10` below 16384, and so on) and a
 * sentence is ended by a zero-length string (a single 0x00 byte). A reply
 * sentence starts with `!re`, `!done`, `!trap` or `!fatal`; the remaining
 * strings are `=key=value` attributes.
 *
 * Transport note: RouterOS API is plaintext by default, exactly like the
 * router's own configuration interface. This client therefore only ever talks
 * to the management address recorded in the inventory, never to a broadcast or
 * a discovered host, and credentials never appear in any message it throws.
 */

export type RouterOsKind = 'auth' | 'network' | 'timeout' | 'protocol';

export class RouterOsError extends Error {
  constructor(message: string, readonly kind: RouterOsKind) {
    super(message);
    this.name = 'RouterOsError';
  }
}

/** Default RouterOS API ports: plain and API-over-TLS. */
export const ROUTEROS_PORT = 8728;
export const ROUTEROS_TLS_PORT = 8729;
const CONNECT_TIMEOUT_MS = 8_000;
const IDLE_TIMEOUT_MS = 10_000;
/** Upper bound on one reply, so a misbehaving device cannot exhaust memory. */
const MAX_SENTENCE_BYTES = 2 * 1024 * 1024;
const MAX_SENTENCES = 4_096;

/** Encode one string with its RouterOS length descriptor. */
export function encodeString(value: string): Buffer {
  const payload = Buffer.from(value, 'utf8');
  const length = payload.length;
  if (length < 0x80) return Buffer.concat([Buffer.from([length]), payload]);
  if (length < 0x4000) {
    const header = Buffer.alloc(2);
    header.writeUInt16BE(length | 0x8000, 0);
    return Buffer.concat([header, payload]);
  }
  if (length < 0x200000) {
    const header = Buffer.alloc(3);
    header.writeUIntBE(length | 0xc00000, 0, 3);
    return Buffer.concat([header, payload]);
  }
  if (length < 0x10000000) {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(length | 0xe0000000, 0);
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.alloc(5);
  header[0] = 0xf0;
  header.writeUInt32BE(length, 1);
  return Buffer.concat([header, payload]);
}

/** Encode a full request: its strings, then the zero-length sentence end. */
export function encodeSentence(strings: string[]): Buffer {
  return Buffer.concat([...strings.map(encodeString), Buffer.from([0])]);
}

/** One length descriptor: how many bytes it occupies and what length it says. */
function readLength(buffer: Buffer, offset: number): { size: number; length: number } | null {
  if (offset >= buffer.length) return null;
  const first = buffer[offset];
  if (first < 0x80) return { size: 1, length: first };
  if ((first & 0xc0) === 0x80) {
    if (offset + 1 >= buffer.length) return null;
    return { size: 2, length: ((first & 0x3f) << 8) | buffer[offset + 1] };
  }
  if ((first & 0xe0) === 0xc0) {
    if (offset + 2 >= buffer.length) return null;
    return { size: 3, length: ((first & 0x1f) << 16) | (buffer[offset + 1] << 8) | buffer[offset + 2] };
  }
  if ((first & 0xf0) === 0xe0) {
    if (offset + 3 >= buffer.length) return null;
    return { size: 4, length: ((first & 0x0f) << 24) | (buffer[offset + 1] << 16) | (buffer[offset + 2] << 8) | buffer[offset + 3] };
  }
  if ((first & 0xf8) === 0xf0) {
    if (offset + 4 >= buffer.length) return null;
    return { size: 5, length: buffer.readUInt32BE(offset + 1) };
  }
  throw new RouterOsError('The router sent a byte sequence this client does not understand.', 'protocol');
}

/**
 * Incremental sentence decoder. Feed it socket chunks; it yields complete
 * sentences (arrays of decoded strings) and stops a reply that grows past the
 * bounds above instead of buffering forever.
 */
export class SentenceDecoder {
  private buffer = Buffer.alloc(0);
  private strings: string[] = [];
  private complete: string[][] = [];
  private bytesSeen = 0;

  push(chunk: Buffer): string[][] {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    this.bytesSeen += chunk.length;
    if (this.bytesSeen > MAX_SENTENCE_BYTES) {
      throw new RouterOsError('The router reply exceeded the size this client accepts.', 'protocol');
    }
    for (;;) {
      const descriptor = readLength(this.buffer, 0);
      if (!descriptor) break;
      if (this.buffer.length < descriptor.size + descriptor.length) break;
      const value = this.buffer.subarray(descriptor.size, descriptor.size + descriptor.length).toString('utf8');
      this.buffer = this.buffer.subarray(descriptor.size + descriptor.length);
      if (descriptor.length === 0) {
        // Zero-length string: the sentence ends here.
        this.complete.push(this.strings);
        this.strings = [];
        if (this.complete.length > MAX_SENTENCES) {
          throw new RouterOsError('The router sent more reply rows than this client accepts.', 'protocol');
        }
      } else {
        this.strings.push(value);
      }
    }
    const drained = this.complete;
    this.complete = [];
    return drained;
  }
}

/** Turn `=key=value` strings into a flat record; the reply type is separate. */
function attributesOf(sentence: string[]): { reply: string; attributes: Record<string, string> } {
  const [first = '', ...rest] = sentence;
  const attributes: Record<string, string> = {};
  for (const line of rest) {
    if (!line.startsWith('=')) continue;
    const separator = line.indexOf('=', 1);
    if (separator < 0) continue;
    attributes[line.slice(1, separator)] = line.slice(separator + 1);
  }
  return { reply: first, attributes };
}

export type RouterOsConnectionOptions = {
  host: string;
  port?: number;
  secure?: boolean;
  timeoutMs?: number;
};

/**
 * One authenticated RouterOS session. A connection runs a handful of read-only
 * commands and is closed by the caller; nothing is pooled or kept warm, which
 * keeps an operator-triggered read to a single short-lived TCP connection and
 * puts no background load on the router at all.
 */
export class RouterOsConnection {
  private socket: Socket;
  private decoder = new SentenceDecoder();
  private pending: { resolve: (sentences: string[][]) => void; reject: (error: Error) => void } | null = null;
  /** Every sentence of the current reply so far; TCP may split them at any byte. */
  private collected: string[][] = [];
  private settled = false;
  private idleTimer?: NodeJS.Timeout;
  private connectTimer?: NodeJS.Timeout;
  private readonly timeoutMs: number;

  private constructor(socket: Socket, timeoutMs: number) {
    this.socket = socket;
    this.timeoutMs = timeoutMs;
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('error', (error) => this.fail(new RouterOsError(this.describe(error), 'network')));
    socket.on('close', () => this.fail(new RouterOsError('The router closed the connection.', 'network')));
    this.armIdleTimer();
  }

  static open(options: RouterOsConnectionOptions): Promise<RouterOsConnection> {
    const timeoutMs = options.timeoutMs ?? CONNECT_TIMEOUT_MS;
    const secure = options.secure === true;
    // Explicit per-device settings take precedence. Keep the environment override
    // only as a backwards-compatible fallback for callers without one.
    const configuredPort = process.env.HYPERFAMILY_ROUTEROS_PORT;
    const port = options.port ?? (configuredPort ? Number(configuredPort) : (secure ? ROUTEROS_TLS_PORT : ROUTEROS_PORT));
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return Promise.reject(new RouterOsError('The configured RouterOS API port is invalid.', 'protocol'));
    }
    return new Promise((resolve, reject) => {
      const onError = (error: Error): void => {
        clearTimeout(timer);
        reject(new RouterOsError(error.message, 'network'));
      };
      const socket: Socket = secure
        ? connectTls({ host: options.host, port, rejectUnauthorized: false, servername: undefined }, onConnected)
        : connectTcp({ host: options.host, port }, onConnected);
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new RouterOsError('The router did not accept the connection in time.', 'timeout'));
      }, timeoutMs);
      socket.once('error', onError);
      function onConnected(this: void): void {
        clearTimeout(timer);
        socket.removeListener('error', onError);
        resolve(new RouterOsConnection(socket, timeoutMs));
      }
    });
  }

  /** Login with a username and password (RouterOS 6.43+ plain form first). */
  async login(username: string, password: string): Promise<void> {
    const sentences = await this.send(['/login', `=name=${username}`, `=password=${password}`]);
    const done = this.doneOf(sentences, 'auth');
    // Older RouterOS answers with an MD5 challenge instead of accepting the
    // password directly; answer it the way the protocol specifies.
    const challenge = done?.ret;
    if (challenge && /^[0-9a-f]{32}$/i.test(challenge)) {
      const material = Buffer.concat([Buffer.from([0]), Buffer.from(password, 'utf8'), Buffer.from(challenge, 'hex')]);
      const response = '00' + createHash('md5').update(material).digest('hex');
      const second = await this.send(['/login', `=name=${username}`, `=response=${response}`]);
      this.doneOf(second, 'auth');
    }
  }

  /**
   * A reply is successful when it contains `!done` and no `!trap`/`!fatal`
   * anywhere in it: RouterOS may send the trap and the closing `!done` in one
   * TCP segment, so only checking the last sentence would read a rejection as
   * a success. Returns the `!done` attributes (which carry the login `ret`).
   */
  private doneOf(sentences: string[][], kind: RouterOsKind): Record<string, string> | null {
    if (!sentences.length) throw new RouterOsError('The router answered with no reply.', 'protocol');
    const trap = sentences.find((sentence) => sentence[0] === '!trap' || sentence[0] === '!fatal');
    if (trap) throw this.trapError(attributesOf(trap).attributes, kind);
    const done = sentences.find((sentence) => sentence[0] === '!done');
    if (!done) throw new RouterOsError('The router reply did not close with !done.', 'protocol');
    return attributesOf(done).attributes;
  }

  /**
   * Run one read-only command and collect every `!re` row until `!done`.
   * A `!trap` becomes a RouterOsError with the router's own message — never
   * with any part of the credentials that were sent.
   */
  async command(command: string): Promise<Record<string, string>[]> {
    const sentences = await this.send([command]);
    const rows: Record<string, string>[] = [];
    for (const sentence of sentences) {
      const { reply, attributes } = attributesOf(sentence);
      if (reply === '!trap' || reply === '!fatal') throw this.trapError(attributes, 'protocol');
      if (reply === '!re') rows.push(attributes);
      // `!done` closes the exchange; anything else is ignored as unknown.
    }
    return rows;
  }

  close(): void {
    this.settled = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.socket.destroy();
  }

  private send(strings: string[], drainLogin = false): Promise<string[][]> {
    if (this.settled) return Promise.reject(new RouterOsError('The connection is already closed.', 'network'));
    this.armIdleTimer();
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      this.collected = [];
      this.socket.write(encodeSentence(strings), (error) => {
        if (error) {
          this.pending = null;
          reject(new RouterOsError('The request could not be sent to the router.', 'network'));
        }
      });
      // The reply is resolved by onData when !done/!trap arrives. `drainLogin`
      // exists only to document intent at the call site; collection is uniform.
      void drainLogin;
    });
  }

  private onData(chunk: Buffer): void {
    this.armIdleTimer();
    if (!this.pending) return;
    let sentences: string[][];
    try {
      sentences = this.decoder.push(chunk);
    } catch (error) {
      this.fail(error instanceof Error ? error : new RouterOsError('The router reply could not be parsed.', 'protocol'));
      return;
    }
    // Replies arrive in arbitrary TCP chunks: a `!re` row may land one chunk
    // before the `!done` that closes the exchange, so everything decoded so far
    // is accumulated and only handed over once a terminal sentence appears.
    this.collected.push(...sentences);
    const terminal = this.collected.find((sentence) => {
      const [reply] = sentence;
      return reply === '!done' || reply === '!trap' || reply === '!fatal';
    });
    if (!terminal) return;
    const resolve = this.pending?.resolve;
    const collected = this.collected;
    this.pending = null;
    this.collected = [];
    resolve?.(collected);
  }

  private fail(error: Error): void {
    if (this.settled) return;
    this.settled = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const reject = this.pending?.reject;
    this.pending = null;
    reject?.(error);
  }

  private armIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.fail(new RouterOsError('The router stopped answering.', 'timeout'));
    }, this.timeoutMs);
    this.idleTimer.unref?.();
  }

  private trapError(attributes: Record<string, string>, fallback: RouterOsKind): RouterOsError {
    const message = attributes.message ?? attributes.reason ?? 'The router refused the request.';
    const looksLikeCredentials = /password|login|user/i.test(message);
    const kind: RouterOsKind = fallback === 'auth' || looksLikeCredentials ? 'auth' : fallback;
    const friendly = kind === 'auth'
      ? 'The router rejected the stored username or password.'
      : message.slice(0, 300);
    return new RouterOsError(friendly, kind);
  }

  private describe(error: NodeJS.ErrnoException): string {
    if (error.code === 'ECONNREFUSED') return 'The router refused the API connection; check that the API service is enabled.';
    if (error.code === 'EHOSTUNREACH' || error.code === 'ENETUNREACH') return 'The router is not reachable from this server.';
    if (error.code === 'ENOTFOUND') return 'The router address could not be resolved.';
    if (error.code === 'ECONNRESET') return 'The router reset the API connection.';
    if (/certificate|TLS|SSL/i.test(error.message)) return 'The TLS certificate of the router could not be verified.';
    return 'The router API connection failed.';
  }
}

/** Row shapes the service reads, kept here so parsers are unit-testable. */
export function parseResource(rows: Record<string, string>[]): Record<string, string> | null {
  return rows[0] ?? null;
}

export function parseUptimeSeconds(uptime: string | undefined): number | null {
  if (!uptime) return null;
  // RouterOS uptime: 1w2d3h4m5s (any part may be missing).
  const matches = [...uptime.matchAll(/(\d+)([wdhms])/g)];
  if (!matches.length) return null;
  const units: Record<string, number> = { w: 604800, d: 86400, h: 3600, m: 60, s: 1 };
  let total = 0;
  for (const [, amount, unit] of matches) total += Number(amount) * (units[unit] ?? 0);
  return total;
}

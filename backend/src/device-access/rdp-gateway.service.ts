import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { isIPv4, createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type { TLSSocket, PeerCertificate } from 'node:tls';
import { randomBytes } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { AuthService } from '../auth/auth.service';

const RDCLEANPATH_VERSION = 3390;
const MAX_HANDSHAKE_BYTES = 64 * 1024;
const MAX_WS_MESSAGE_BYTES = 4 * 1024 * 1024;
const MAX_BUFFERED_WS_BYTES = 16 * 1024 * 1024;
const TICKET_TTL_MS = 60 * 1000;
const MAX_PENDING_TICKETS = 256;
const RDP_SOCKET_TIMEOUT_MS = 15 * 1000;
const RDP_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const SOCKET_PATH = '/api/v1/device-access/rdp/socket';

export type RdpTicket = {
  userId: string;
  deviceId: string;
  host: string;
  port: number;
  expiresAt: number;
};

type UpgradeDecision =
  | { ok: true; userId: string }
  | { ok: false; status: number; reason: string };

type RdcRequest = {
  destination: string;
  proxyAuth: string;
  x224ConnectionRequest: Buffer;
  host: string;
  port: number;
};

type RdpHandshake = {
  x224Response: Buffer;
  certificateChain: Buffer[];
  socket: TLSSocket;
};

function derLength(length: number): Buffer {
  if (!Number.isSafeInteger(length) || length < 0) throw new Error('Invalid DER length.');
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  let value = length;
  while (value > 0) {
    bytes.unshift(value & 0xff);
    value >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derWrap(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derInteger(value: number): Buffer {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid DER integer.');
  const bytes: number[] = [];
  let current = value;
  do {
    bytes.unshift(current & 0xff);
    current = Math.floor(current / 256);
  } while (current > 0);
  if ((bytes[0] & 0x80) !== 0) bytes.unshift(0);
  return derWrap(0x02, Buffer.from(bytes));
}

function derUtf8(value: string): Buffer {
  return derWrap(0x0c, Buffer.from(value, 'utf8'));
}

function derOctets(value: Buffer): Buffer {
  return derWrap(0x04, value);
}

function derContext(index: number, value: Buffer): Buffer {
  return derWrap(0xa0 + index, value);
}

function derSequence(value: Buffer): Buffer {
  return derWrap(0x30, value);
}

type DerTlv = { tag: number; value: Buffer; totalLength: number };

function readDerTlv(data: Buffer, offset: number): DerTlv {
  if (offset < 0 || offset + 2 > data.length) throw new Error('Truncated DER value.');
  const tag = data[offset];
  const firstLength = data[offset + 1];
  let length = 0;
  let lengthBytes = 1;
  if (firstLength < 0x80) {
    length = firstLength;
  } else {
    const count = firstLength & 0x7f;
    if (count === 0 || count > 4 || offset + 2 + count > data.length) throw new Error('Invalid DER length.');
    lengthBytes += count;
    for (let index = 0; index < count; index += 1) {
      length = length * 256 + data[offset + 2 + index];
    }
  }
  const headerLength = 1 + lengthBytes;
  const end = offset + headerLength + length;
  if (length > MAX_HANDSHAKE_BYTES || end > data.length) throw new Error('Truncated or oversized DER value.');
  return { tag, value: data.subarray(offset + headerLength, end), totalLength: headerLength + length };
}

function readDerChildren(value: Buffer): DerTlv[] {
  const children: DerTlv[] = [];
  let offset = 0;
  while (offset < value.length) {
    if (children.length >= 32) throw new Error('Too many DER fields.');
    const field = readDerTlv(value, offset);
    children.push(field);
    offset += field.totalLength;
  }
  return children;
}

function readExplicitValue(field: DerTlv, expectedTag: number): Buffer {
  const inner = readDerTlv(field.value, 0);
  if (inner.tag !== expectedTag || inner.totalLength !== field.value.length) {
    throw new Error('Invalid RDCleanPath field encoding.');
  }
  return inner.value;
}

function readDerInteger(value: Buffer): number {
  if (value.length < 1 || value.length > 4 || (value[0] & 0x80) !== 0) throw new Error('Invalid RDCleanPath version.');
  let result = 0;
  for (const byte of value) result = result * 256 + byte;
  return result;
}

function parseDestination(destination: string): { host: string; port: number } {
  const separator = destination.lastIndexOf(':');
  if (separator <= 0) throw new Error('Invalid RDP destination.');
  const host = destination.slice(0, separator);
  const portText = destination.slice(separator + 1);
  const port = Number(portText);
  if (!isIPv4(host) || !/^\d{1,5}$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('RDP destination must be a registered IPv4 address and TCP port.');
  }
  return { host, port };
}

/** Decode the initial RDCleanPath envelope emitted by the IronRDP WASM client. */
export function parseRdcRequest(input: Buffer): RdcRequest {
  if (!Buffer.isBuffer(input) || input.length < 8 || input.length > MAX_HANDSHAKE_BYTES) {
    throw new Error('Invalid RDCleanPath request size.');
  }
  const outer = readDerTlv(input, 0);
  if (outer.tag !== 0x30 || outer.totalLength !== input.length) throw new Error('Invalid RDCleanPath request envelope.');

  let version: number | undefined;
  let destination = '';
  let proxyAuth = '';
  let x224ConnectionRequest: Buffer | undefined;
  for (const field of readDerChildren(outer.value)) {
    switch (field.tag & 0x1f) {
      case 0:
        version = readDerInteger(readExplicitValue(field, 0x02));
        break;
      case 2:
        destination = readExplicitValue(field, 0x0c).toString('utf8');
        break;
      case 3:
        proxyAuth = readExplicitValue(field, 0x0c).toString('utf8');
        break;
      case 6:
        x224ConnectionRequest = Buffer.from(readExplicitValue(field, 0x04));
        break;
      default:
        break;
    }
  }
  if (version !== RDCLEANPATH_VERSION) throw new Error('Unsupported RDCleanPath protocol version.');
  if (!destination || destination.length > 255 || /[\u0000-\u001f]/.test(destination)) throw new Error('Missing or invalid RDP destination.');
  if (!proxyAuth || proxyAuth.length > 256 || /[\u0000-\u001f]/.test(proxyAuth)) throw new Error('Missing or invalid RDP access ticket.');
  if (!x224ConnectionRequest || x224ConnectionRequest.length < 7 || x224ConnectionRequest.length > 16 * 1024) {
    throw new Error('Missing or invalid X.224 connection request.');
  }
  const parsed = parseDestination(destination);
  return { destination, proxyAuth, x224ConnectionRequest, ...parsed };
}

/** Build the RDCleanPath response containing the server's X.224 answer and TLS certificate chain. */
export function buildRdcResponse(host: string, port: number, x224Response: Buffer, certificateChain: Buffer[]): Buffer {
  if (!isIPv4(host) || !Number.isInteger(port) || port < 1 || port > 65535 || certificateChain.length === 0) {
    throw new Error('Invalid RDCleanPath handshake response.');
  }
  const certificateSequence = derSequence(Buffer.concat(certificateChain.map(derOctets)));
  return derSequence(Buffer.concat([
    derContext(0, derInteger(RDCLEANPATH_VERSION)),
    derContext(6, derOctets(x224Response)),
    derContext(7, certificateSequence),
    derContext(9, derUtf8(host + ':' + port)),
  ]));
}

export function buildRdcError(errorCode: number, httpStatusCode?: number): Buffer {
  const errorFields = [derContext(0, derInteger(errorCode))];
  if (httpStatusCode !== undefined) errorFields.push(derContext(1, derInteger(httpStatusCode)));
  return derSequence(Buffer.concat([
    derContext(0, derInteger(RDCLEANPATH_VERSION)),
    derContext(1, derSequence(Buffer.concat(errorFields))),
  ]));
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function authorizeRdpUpgrade(
  request: IncomingMessage,
  authenticate: (token?: string) => { id: string; username: string },
): UpgradeDecision {
  const origin = request.headers.origin;
  if (!origin) return { ok: false, status: 403, reason: 'Origin header is required.' };
  let suppliedOrigin: string;
  try {
    suppliedOrigin = new URL(origin).origin;
  } catch {
    return { ok: false, status: 403, reason: 'Invalid origin.' };
  }
  const forwardedProto = String(request.headers['x-forwarded-proto'] ?? '').split(',')[0].trim();
  const protocol = forwardedProto === 'https' ? 'https' : 'http';
  const expectedOrigin = protocol + '://' + (request.headers.host ?? '');
  if (suppliedOrigin !== expectedOrigin) return { ok: false, status: 403, reason: 'Cross-origin RDP websocket rejected.' };
  const token = readCookie(request.headers.cookie, 'hf_session');
  if (!token) return { ok: false, status: 401, reason: 'A signed-in session is required.' };
  try {
    const user = authenticate(token);
    return { ok: true, userId: user.id };
  } catch {
    return { ok: false, status: 401, reason: 'The session is not valid.' };
  }
}

function rawDataBuffer(data: Buffer | ArrayBuffer | Buffer[]): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function tpktFrameLength(data: Buffer): number | null {
  if (data.length === 0) return null;
  if (data[0] === 0x03) {
    if (data.length < 4) return null;
    const length = data.readUInt16BE(2);
    if (length < 7 || length > MAX_HANDSHAKE_BYTES) throw new Error('Invalid TPKT/X.224 response length.');
    return length;
  }
  const length = data[0] + 1;
  if (length < 7 || length > MAX_HANDSHAKE_BYTES) throw new Error('Invalid X.224 response length.');
  return length;
}

type PeerCertificateWithIssuer = PeerCertificate & { issuerCertificate?: PeerCertificateWithIssuer };

function extractCertificateChain(peer: PeerCertificate): Buffer[] {
  const chain: Buffer[] = [];
  const seen = new Set<string>();
  let current: PeerCertificateWithIssuer | undefined = peer as PeerCertificateWithIssuer;
  while (current?.raw) {
    const fingerprint = current.fingerprint256 || current.raw.toString('hex');
    if (seen.has(fingerprint)) break;
    seen.add(fingerprint);
    chain.push(Buffer.from(current.raw));
    const issuer: PeerCertificateWithIssuer | undefined = current.issuerCertificate;
    if (!issuer || issuer === current) break;
    current = issuer;
  }
  return chain;
}

function connectRdp(host: string, port: number, x224Request: Buffer): Promise<RdpHandshake> {
  return new Promise((resolve, reject) => {
    const rawSocket: Socket = createConnection({ host, port });
    let handshakeBuffer = Buffer.alloc(0);
    let finished = false;
    const timeout = setTimeout(() => fail(new Error('RDP handshake timed out.')), RDP_SOCKET_TIMEOUT_MS);
    timeout.unref?.();

    const fail = (error: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      rawSocket.destroy();
      reject(error);
    };

    const onData = (chunk: Buffer) => {
      try {
        handshakeBuffer = Buffer.concat([handshakeBuffer, chunk]);
        if (handshakeBuffer.length > MAX_HANDSHAKE_BYTES) throw new Error('RDP handshake response is too large.');
        const frameLength = tpktFrameLength(handshakeBuffer);
        if (frameLength === null || handshakeBuffer.length < frameLength) return;
        const x224Response = Buffer.from(handshakeBuffer.subarray(0, frameLength));
        const extra = handshakeBuffer.subarray(frameLength);
        rawSocket.pause();
        rawSocket.removeListener('data', onData);
        if (extra.length > 0) rawSocket.unshift(extra);

        const tlsSocket = tlsConnect({
          socket: rawSocket,
          rejectUnauthorized: false,
          ...(isIPv4(host) ? {} : { servername: host }),
        });
        tlsSocket.setTimeout(0);
        tlsSocket.once('secureConnect', () => {
          if (finished) {
            tlsSocket.destroy();
            return;
          }
          const certificateChain = extractCertificateChain(tlsSocket.getPeerCertificate(true));
          if (certificateChain.length === 0) {
            fail(new Error('The RDP endpoint did not provide a TLS certificate.'));
            tlsSocket.destroy();
            return;
          }
          finished = true;
          clearTimeout(timeout);
          resolve({ x224Response, certificateChain, socket: tlsSocket });
        });
        tlsSocket.once('error', fail);
      } catch (error) {
        fail(error instanceof Error ? error : new Error('RDP handshake failed.'));
      }
    };

    rawSocket.on('data', onData);
    rawSocket.once('error', fail);
    rawSocket.once('connect', () => rawSocket.write(x224Request));
    rawSocket.setTimeout(RDP_SOCKET_TIMEOUT_MS, () => fail(new Error('RDP endpoint did not answer the X.224 request.')));
  });
}

/**
 * Internal browser-to-RDP bridge.
 *
 * The first WebSocket binary message is an RDCleanPath PDU. Its access token is
 * consumed once and bound to the signed-in user and one registered device IP/port.
 * The client cannot choose an arbitrary TCP destination.
 */
@Injectable()
export class RdpGatewayService implements OnModuleDestroy {
  private readonly logger = new Logger('RdpGateway');
  private readonly tickets = new Map<string, RdpTicket>();
  private server?: WebSocketServer;
  private heartbeat?: NodeJS.Timeout;

  constructor(private readonly auth: AuthService) {}

  createTicket(input: { userId: string; deviceId: string; host: string; port: number }) {
    if (!input.userId || !input.deviceId || !isIPv4(input.host) || !Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
      throw new Error('A valid registered RDP target is required.');
    }
    const now = Date.now();
    for (const [key, ticket] of this.tickets) {
      if (ticket.expiresAt <= now) this.tickets.delete(key);
    }
    if (this.tickets.size >= MAX_PENDING_TICKETS) throw new Error('Too many pending RDP connection requests. Try again shortly.');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = now + TICKET_TTL_MS;
    this.tickets.set(token, { userId: input.userId, deviceId: input.deviceId, host: input.host, port: input.port, expiresAt });
    return { authToken: token, expiresAt: new Date(expiresAt).toISOString() };
  }

  consumeTicket(token: string, userId: string, host: string, port: number): RdpTicket {
    const ticket = this.tickets.get(token);
    this.tickets.delete(token);
    if (!ticket || ticket.expiresAt <= Date.now()) throw new Error('RDP access ticket is invalid or expired.');
    if (ticket.userId !== userId) throw new Error('RDP access ticket belongs to another signed-in user.');
    if (ticket.host !== host || ticket.port !== port) throw new Error('RDP destination does not match the registered device.');
    return ticket;
  }

  onModuleDestroy(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const client of this.server?.clients ?? []) client.terminate();
    this.server?.close();
    this.tickets.clear();
  }

  attach(app: INestApplication): void {
    if (this.server) return;
    const httpServer = app.getHttpServer() as import('node:http').Server;
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_MESSAGE_BYTES });
    this.server = wss;

    httpServer.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      let url: URL;
      try {
        url = new URL(request.url ?? '/', 'http://' + (request.headers.host ?? 'localhost'));
      } catch {
        socket.destroy();
        return;
      }
      // Other websocket paths belong to their own gateway; never consume their upgrade.
      if (url.pathname !== SOCKET_PATH) return;

      const decision = authorizeRdpUpgrade(request, (token) => this.auth.authenticate(token));
      if (!decision.ok) {
        const body = JSON.stringify({ error: decision.reason });
        socket.write(
          'HTTP/1.1 ' + decision.status + ' ' + (decision.status === 401 ? 'Unauthorized' : 'Forbidden') + '\r\n' +
          'Content-Type: application/json\r\n' +
          'Content-Length: ' + Buffer.byteLength(body) + '\r\n' +
          'Connection: close\r\n\r\n' + body,
        );
        socket.destroy();
        return;
      }

      wss.handleUpgrade(request, socket, head, (client) => {
        wss.emit('connection', client, request, decision.userId);
      });
    });

    wss.on('connection', (client: WebSocket, _request: IncomingMessage, userId: string) => {
      let cleaned = false;
      let targetSocket: TLSSocket | null = null;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (targetSocket && !targetSocket.destroyed) targetSocket.destroy();
        if (client.readyState === WebSocket.OPEN) client.close();
      };
      client.on('error', (error) => this.logger.warn('RDP websocket error: ' + error.message));
      client.once('message', (raw, isBinary) => {
        void (async () => {
          try {
            if (!isBinary) throw new Error('RDP handshake must be a binary RDCleanPath request.');
            const request = parseRdcRequest(rawDataBuffer(raw));
            this.consumeTicket(request.proxyAuth, userId, request.host, request.port);
            const handshake = await connectRdp(request.host, request.port, request.x224ConnectionRequest);
            targetSocket = handshake.socket;
            if (cleaned || client.readyState !== WebSocket.OPEN) {
              targetSocket.destroy();
              return;
            }
            const response = buildRdcResponse(request.host, request.port, handshake.x224Response, handshake.certificateChain);
            client.send(response, { binary: true }, (error) => {
              if (error) {
                cleanup();
                return;
              }
              this.relay(client, handshake.socket, cleanup);
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : 'RDP connection failed.';
            this.logger.warn('RDP connection rejected: ' + message);
            if (client.readyState === WebSocket.OPEN) {
              try {
                client.send(buildRdcError(1, 502), { binary: true }, () => client.close(1011, 'RDP connection failed.'));
              } catch {
                client.close(1011, 'RDP connection failed.');
              }
            }
            cleanup();
          }
        })();
      });
      client.once('close', cleanup);
    });

    this.heartbeat = setInterval(() => {
      for (const client of wss.clients) {
        const alive = client as WebSocket & { isAlive?: boolean };
        if (alive.isAlive === false) {
          alive.terminate();
          continue;
        }
        alive.isAlive = false;
        alive.ping();
      }
    }, 25_000);
    this.heartbeat.unref?.();
    wss.on('connection', (client: WebSocket) => {
      const alive = client as WebSocket & { isAlive?: boolean };
      alive.isAlive = true;
      client.on('pong', () => { alive.isAlive = true; });
    });
  }

  private relay(client: WebSocket, socket: TLSSocket, cleanup: () => void): void {
    socket.setTimeout(RDP_IDLE_TIMEOUT_MS, cleanup);
    socket.on('data', (data: Buffer) => {
      if (client.readyState !== WebSocket.OPEN) {
        cleanup();
        return;
      }
      if (client.bufferedAmount > MAX_BUFFERED_WS_BYTES) {
        this.logger.warn('RDP websocket exceeded the outbound backpressure limit.');
        client.close(1013, 'RDP connection is too slow.');
        cleanup();
        return;
      }
      client.send(data, { binary: true }, (error) => { if (error) cleanup(); });
    });
    client.on('message', (raw, isBinary) => {
      if (!isBinary) {
        cleanup();
        return;
      }
      const data = rawDataBuffer(raw);
      if (data.length > MAX_WS_MESSAGE_BYTES || socket.destroyed) {
        cleanup();
        return;
      }
      socket.write(data);
    });
    socket.once('end', cleanup);
    socket.once('close', cleanup);
    socket.once('error', (error) => {
      this.logger.warn('RDP target socket error: ' + error.message);
      cleanup();
    });
  }
}

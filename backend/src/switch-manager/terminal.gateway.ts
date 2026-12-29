import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { AuthService } from '../auth/auth.service';
import { TerminalService } from './terminal.service';

/**
 * Terminal transport.
 *
 * A terminal websocket is not authenticated by the URL: the browser sends its
 * session cookie with the upgrade request, and that cookie is validated here
 * before any terminal object is touched. The `Origin` header must match the
 * request host, so a page on another origin cannot open a socket even with a
 * cookie, and a connection without a valid session is rejected during the
 * handshake rather than accepted and ignored.
 *
 * The protocol is small and textual so it is easy to inspect:
 *   client → {"type":"input","data":"ls\n"} | {"type":"resize","cols":120,"rows":32} | {"type":"ping"}
 *   server → {"type":"data","data":"..."} | {"type":"ready",...} | {"type":"pong"}
 */

const MAX_MESSAGE_BYTES = 64 * 1024;
const PING_INTERVAL_MS = 25_000;

type UpgradeDecision = { ok: true; userId: string; username: string } | { ok: false; status: number; reason: string };

export function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    return decodeURIComponent(part.slice(index + 1).trim());
  }
  return undefined;
}

/**
 * Validate an upgrade request. Pure, so the decision can be tested without a
 * server: this is where "no unauthenticated websocket" is actually enforced.
 */
export function authorizeUpgrade(
  request: IncomingMessage,
  authenticate: (token?: string) => { id: string; username: string },
  expectedOrigin: string,
): UpgradeDecision {
  const origin = request.headers.origin;
  // A browser always sends Origin for a websocket. A missing Origin means the
  // client is not a browser page, which is exactly the case this rejects.
  if (!origin) return { ok: false, status: 403, reason: 'Origin header is required.' };
  let supplied: string;
  try {
    supplied = new URL(origin).origin;
  } catch {
    return { ok: false, status: 403, reason: 'Invalid origin.' };
  }
  if (supplied !== expectedOrigin) return { ok: false, status: 403, reason: 'Cross-origin websocket rejected.' };

  const token = readCookie(request.headers.cookie, 'hf_session');
  if (!token) return { ok: false, status: 401, reason: 'A signed-in session is required.' };
  try {
    const user = authenticate(token);
    return { ok: true, userId: user.id, username: user.username };
  } catch {
    return { ok: false, status: 401, reason: 'The session is not valid.' };
  }
}

/**
 * `@Injectable()` is required, not decorative: without it TypeScript emits no
 * `design:paramtypes` for the constructor, Nest instantiates the gateway with no
 * arguments, and the upgrade handler silently loses its dependencies.
 */
@Injectable()
export class TerminalGateway implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('TerminalGateway');
  private server?: WebSocketServer;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly terminals: TerminalService,
    private readonly auth: AuthService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      for (const client of this.server?.clients ?? []) {
        const socket = client as WebSocket & { isAlive?: boolean };
        if (socket.isAlive === false) {
          socket.terminate();
          continue;
        }
        socket.isAlive = false;
        socket.ping();
      }
    }, PING_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.server?.close();
  }

  /**
   * Take over the upgrade for `/api/v1/terminal/socket`. Every other path is
   * left to Nest, so this cannot interfere with the REST API.
   */
  attach(app: INestApplication): void {
    const httpServer = app.getHttpServer() as import('node:http').Server;
    const wss = new WebSocketServer({ noServer: true });
    this.server = wss;

    httpServer.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      let url: URL;
      try {
        url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
      } catch {
        socket.destroy();
        return;
      }
      if (url.pathname !== '/api/v1/terminal/socket') {
        // The RDP gateway owns its own authenticated upgrade path. Other
        // unknown upgrade paths must be closed instead of leaving raw sockets open.
        if (url.pathname === '/api/v1/device-access/rdp/socket' || url.pathname === '/api/v1/device-access/remote/socket') return;
        socket.destroy();
        return;
      }

      const forwardsTls = String(request.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https';
      const expectedOrigin = `${forwardsTls ? 'https' : 'http'}://${request.headers.host ?? ''}`;
      const decision = authorizeUpgrade(request, (token) => this.auth.authenticate(token), expectedOrigin);
      if (!decision.ok) {
        const body = JSON.stringify({ error: decision.reason });
        socket.write(
          `HTTP/1.1 ${decision.status} ${decision.status === 401 ? 'Unauthorized' : 'Forbidden'}\r\n` +
            'Content-Type: application/json\r\n' +
            `Content-Length: ${Buffer.byteLength(body)}\r\n` +
            'Connection: close\r\n\r\n' +
            body,
        );
        socket.destroy();
        return;
      }

      const sessionId = url.searchParams.get('sessionId') ?? '';
      wss.handleUpgrade(request, socket, head, (client) => {
        wss.emit('connection', client, request, decision, sessionId);
      });
    });

    wss.on(
      'connection',
      (client: WebSocket, _request: IncomingMessage, decision: UpgradeDecision, sessionId: string) => {
        if (!decision.ok) {
          client.close(1008, 'Unauthorized');
          return;
        }
        let detach: (() => void) | null = null;
        const send = (message: unknown) => {
          if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(message));
        };

        try {
          const attachment = this.terminals.attach(sessionId, decision.userId, send);
          detach = attachment.detach;
          const { session } = attachment;
          send({
            type: 'ready',
            session: {
              id: session.id,
              kind: session.kind,
              title: session.title,
              protocol: session.protocol,
              host: session.host,
              port: session.port,
              shell: session.shell,
              deviceName: session.deviceName,
              branchName: session.branchName,
            },
          });
          if (attachment.replay) send({ type: 'data', data: attachment.replay, replay: true });
        } catch (error) {
          send({ type: 'error', message: error instanceof Error ? error.message : 'The session could not be attached.' });
          client.close(1008, 'Unavailable');
          return;
        }

        const socket = client as WebSocket & { isAlive?: boolean };
        socket.isAlive = true;
        client.on('pong', () => {
          socket.isAlive = true;
        });

        client.on('message', (raw: Buffer) => {
          if (raw.length > MAX_MESSAGE_BYTES) {
            send({ type: 'error', message: 'Message too large.' });
            return;
          }
          let message: { type?: string; data?: string; cols?: number; rows?: number };
          try {
            message = JSON.parse(raw.toString('utf8')) as typeof message;
          } catch {
            send({ type: 'error', message: 'Messages must be JSON.' });
            return;
          }
          try {
            if (message.type === 'input') {
              this.terminals.input(sessionId, decision.userId, String(message.data ?? ''));
            } else if (message.type === 'resize') {
              this.terminals.resize(sessionId, decision.userId, Number(message.cols ?? 120), Number(message.rows ?? 32));
            } else if (message.type === 'ping') {
              send({ type: 'pong' });
            } else if (message.type === 'close') {
              this.terminals.close(sessionId, decision.userId);
            } else {
              send({ type: 'error', message: 'Unknown message type.' });
            }
          } catch (error) {
            send({ type: 'error', message: error instanceof Error ? error.message : 'The terminal rejected the input.' });
          }
        });

        client.on('close', () => {
          detach?.();
        });
        client.on('error', (error) => {
          this.logger.warn('Terminal socket error: ' + (error as Error).message);
        });
      },
    );
  }
}

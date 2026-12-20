import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { validIpv4 } from '../inventory/device-status';
import { openSecret, sealSecret } from '../cameras/camera-crypto';
import { RouterOsConnection, RouterOsError, parseUptimeSeconds } from './routeros.client';

type Input = Record<string, unknown>;

export type RouterSource = {
  deviceId: string;
  deviceName: string;
  branchName: string;
  host: string;
  port: number;
  secure: boolean;
  hasCredentials: boolean;
  lastCheckedAt: string | null;
};

export type RouterTestResult = {
  ok: boolean;
  error: string;
  errorKind: '' | RouterOsError['kind'];
  latencyMs: number | null;
  identity: string | null;
  version: string | null;
};

export type RouterInfo = {
  deviceId: string;
  host: string;
  identity: string;
  boardName: string;
  version: string;
  architecture: string;
  serialNumber: string;
  uptime: string;
  uptimeSeconds: number | null;
  cpuLoadPercent: number | null;
  freeMemoryBytes: number | null;
  totalMemoryBytes: number | null;
  addresses: { address: string; interface: string; network: string; disabled: boolean }[];
  readAt: string;
};

export type RouterInterface = {
  name: string;
  type: string;
  macAddress: string;
  mtu: string;
  /** 'up' when the running flag is present, 'down' when the device says so, '' when silent. */
  status: 'up' | 'down' | 'unknown';
  comment: string;
};

const CREDENTIAL_FIELDS = ['username', 'password'] as const;

/**
 * MikroTik RouterOS management, read-only.
 *
 * Scope for this product: connectivity stays with the ICMP monitor that already
 * exists; this service answers the questions an operator asks about a router —
 * what is it, how long has it been up, how loaded is it, which addresses does
 * it hold, which interfaces are running — and nothing else. Every API call is
 * operator-triggered and short-lived: one TCP connection, a few `print`
 * commands, closed. No schedule polls the API, so a router never sees traffic
 * it was not asked for, and no code path here can change router configuration.
 */
@Injectable()
export class RoutersService {
  constructor(private readonly db: DatabaseService) {}

  /** Router devices and whether an API account is stored for them. */
  listSources(): RouterSource[] {
    const rows = this.db.connection
      .prepare(`SELECT d.id, d.name, d.management_ip, b.name AS branch_name, c.username, c.password_ciphertext, c.api_port, c.api_secure,
                       (SELECT last_checked_at FROM monitoring_checks m WHERE m.device_id = d.id) AS last_checked_at
        FROM devices d
        JOIN branches b ON b.id = d.branch_id
        LEFT JOIN router_credentials c ON c.device_id = d.id
        WHERE d.device_type = 'router'
        ORDER BY b.name COLLATE NOCASE, d.name COLLATE NOCASE`)
      .all() as {
        id: string; name: string; management_ip: string; branch_name: string;
        username: string | null; password_ciphertext: string | null; api_port: number | null; api_secure: number | null; last_checked_at: string | null;
      }[];
    return rows.map((row) => ({
      deviceId: row.id,
      deviceName: row.name,
      branchName: row.branch_name,
      host: row.management_ip,
      port: row.api_port ?? (row.api_secure ? 8729 : 8728),
      secure: row.api_secure === 1,
      hasCredentials: Boolean(row.username) && Boolean(row.password_ciphertext),
      lastCheckedAt: row.last_checked_at,
    }));
  }

  saveCredentials(deviceId: string, username: string, password: string, actorId: string, port = 8728, secure = false) {
    const device = this.db.connection
      .prepare('SELECT id, device_type FROM devices WHERE id = ?')
      .get(deviceId) as { id: string; device_type: string } | undefined;
    if (!device) throw new NotFoundException('Device not found.');
    if (device.device_type !== 'router') {
      throw new BadRequestException('Only router devices accept RouterOS API credentials.');
    }
    if (!/^[0-9a-zA-Z._-]{1,64}$/.test(username)) throw new BadRequestException('Username is not valid.');
    if (password.length > 200) throw new BadRequestException('Password is too long.');
    this.validateConnection(port, secure);
    const sealed = sealSecret(password);
    this.db.connection
      .prepare(`INSERT INTO router_credentials (device_id, username, password_ciphertext, password_iv, password_tag, api_port, api_secure, updated_at)
        VALUES (?,?,?,?,?,?,?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(device_id) DO UPDATE SET username=excluded.username, password_ciphertext=excluded.password_ciphertext,
          password_iv=excluded.password_iv, password_tag=excluded.password_tag, api_port=excluded.api_port,
          api_secure=excluded.api_secure, updated_at=excluded.updated_at`)
      .run(deviceId, username, sealed.ciphertext, sealed.iv, sealed.tag, port, secure ? 1 : 0);
    this.audit(actorId, 'router.credentials_saved', deviceId, { username });
    return { deviceId, hasCredentials: Boolean(username && sealed.ciphertext), port, secure };
  }

  updateConnection(deviceId: string, port: number, secure: boolean, actorId: string) {
    this.validateConnection(port, secure);
    const result = this.db.connection.prepare(`UPDATE router_credentials SET api_port = ?, api_secure = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE device_id = ?`).run(port, secure ? 1 : 0, deviceId);
    if (result.changes === 0) throw new BadRequestException('Save the RouterOS API credentials before changing connection settings.');
    this.audit(actorId, 'router.connection_updated', deviceId, { port, secure });
    return { deviceId, port, secure };
  }

  private validateConnection(port: number, secure: boolean): void {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BadRequestException('API port must be an integer from 1 to 65535.');
    if (typeof secure !== 'boolean') throw new BadRequestException('Connection type is invalid.');
  }

  clearCredentials(deviceId: string, actorId: string) {
    this.db.connection.prepare('DELETE FROM router_credentials WHERE device_id = ?').run(deviceId);
    this.audit(actorId, 'router.credentials_cleared', deviceId, {});
    return { deviceId, hasCredentials: false };
  }

  /** Test an account against the router without storing it; the stored one is used when omitted. */
  async testCredentials(deviceId: string, username?: string, password?: string): Promise<RouterTestResult> {
    const source = this.listSources().find((item) => item.deviceId === deviceId);
    if (!source) throw new NotFoundException('Router not found.');
    const stored = this.credentialRow(deviceId);
    const resolvedUser = username?.trim() || stored?.username || '';
    let resolvedPassword = password;
    if (resolvedPassword === undefined || resolvedPassword === '') {
      if (!stored?.password_ciphertext) {
        return { ok: false, error: 'Router API credentials are not configured for this device.', errorKind: 'auth', latencyMs: null, identity: null, version: null };
      }
      try {
        resolvedPassword = openSecret({ ciphertext: stored.password_ciphertext, iv: stored.password_iv, tag: stored.password_tag });
      } catch {
        return { ok: false, error: 'The stored password could not be decrypted. Re-enter the credentials.', errorKind: 'auth', latencyMs: null, identity: null, version: null };
      }
    }
    if (!source.host || !validIpv4(source.host)) {
      return { ok: false, error: 'No valid management IPv4 address is recorded for this router.', errorKind: 'network', latencyMs: null, identity: null, version: null };
    }
    const started = Date.now();
    let connection: RouterOsConnection | null = null;
    try {
      connection = await RouterOsConnection.open({ host: source.host, port: stored?.api_port ?? (stored?.api_secure ? 8729 : 8728), secure: stored?.api_secure === 1 });
      await connection.login(resolvedUser, resolvedPassword);
      const resources = await connection.command('/system/resource/print');
      return {
        ok: true,
        error: '',
        errorKind: '',
        latencyMs: Date.now() - started,
        identity: resources[0]?.['board-name'] ?? null,
        version: resources[0]?.version ?? null,
      };
    } catch (error) {
      const failure = error instanceof RouterOsError ? error : new RouterOsError('Router API request failed.', 'network');
      return { ok: false, error: failure.message, errorKind: failure.kind, latencyMs: Date.now() - started, identity: null, version: null };
    } finally {
      connection?.close();
    }
  }

  /** Identity, resources and addresses in one short session. */
  async info(deviceId: string): Promise<RouterInfo> {
    const { connection, host } = await this.session(deviceId);
    try {
      // One connection carries one command at a time: the protocol has no tags
      // in this client, so parallel sends would clobber each other's reply.
      const identity = await connection.command('/system/identity/print');
      const resources = await connection.command('/system/resource/print');
      const addresses = await connection.command('/ip/address/print');
      const resource = resources[0] ?? {};
      const number = (value: string | undefined): number | null => {
        if (value === undefined || value === '') return null;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
      };
      return {
        deviceId,
        host,
        identity: identity[0]?.name ?? resource['board-name'] ?? '',
        boardName: resource['board-name'] ?? '',
        version: resource.version ?? '',
        architecture: resource.architecture ?? '',
        serialNumber: resource['serial-number'] ?? '',
        uptime: resource.uptime ?? '',
        uptimeSeconds: parseUptimeSeconds(resource.uptime),
        cpuLoadPercent: number(resource['cpu-load']),
        freeMemoryBytes: number(resource['free-memory']),
        totalMemoryBytes: number(resource['total-memory']),
        addresses: addresses.map((row) => ({
          address: row.address ?? '',
          interface: row.interface ?? '',
          network: row.network ?? '',
          disabled: row.disabled === 'yes',
        })),
        readAt: new Date().toISOString(),
      };
    } catch (error) {
      throw this.asHttp(error);
    } finally {
      connection.close();
    }
  }

  /** Interface table: name, type, MAC, MTU and the running state the device reports. */
  async interfaces(deviceId: string): Promise<{ deviceId: string; interfaces: RouterInterface[]; readAt: string }> {
    const { connection } = await this.session(deviceId);
    try {
      const rows = await connection.command('/interface/print');
      return {
        deviceId,
        interfaces: rows.map((row) => {
          // RouterOS marks state with a `R`/`X` flag word or a status field
          // depending on version; both are honoured, silence stays unknown.
          const flags = `${row.flags ?? ''} ${row.status ?? ''}`;
          // RouterOS API versions expose running state as either an R/X flag or a boolean-like property.
          const running = String(row.running ?? '').trim().toLowerCase();
          const status: RouterInterface['status'] =
            running === 'true' || running === 'yes' || running === '1' || /\bup\b|running|\bR\b/i.test(flags)
              ? 'up'
              : running === 'false' || running === 'no' || running === '0' || /\bdown\b|not\s*running|\bX\b/i.test(flags)
                ? 'down'
                : 'unknown';
          return {
            name: row.name ?? '',
            type: row.type ?? '',
            macAddress: row['mac-address'] ?? '',
            mtu: row.mtu ?? '',
            status,
            comment: row.comment ?? '',
          };
        }),
        readAt: new Date().toISOString(),
      };
    } catch (error) {
      throw this.asHttp(error);
    } finally {
      connection.close();
    }
  }

  private credentialRow(deviceId: string) {
    return this.db.connection
      .prepare('SELECT * FROM router_credentials WHERE device_id = ?')
      .get(deviceId) as { device_id: string; username: string; password_ciphertext: string; password_iv: string; password_tag: string; api_port: number | null; api_secure: number | null } | undefined;
  }

  /** Open one authenticated, read-only session for a registered router. */
  private async session(deviceId: string): Promise<{ connection: RouterOsConnection; host: string }> {
    const source = this.listSources().find((item) => item.deviceId === deviceId);
    if (!source) throw new NotFoundException('Router not found.');
    if (!source.host || !validIpv4(source.host)) {
      throw new BadRequestException('This router has no valid management IPv4 address.');
    }
    const credential = this.credentialRow(deviceId);
    if (!credential?.username || !credential.password_ciphertext) {
      throw new BadRequestException('Router API credentials are not configured for this device.');
    }
    let password: string;
    try {
      password = openSecret({ ciphertext: credential.password_ciphertext, iv: credential.password_iv, tag: credential.password_tag });
    } catch {
      throw new BadRequestException('The stored password could not be decrypted. Re-enter the credentials.');
    }
    let connection: RouterOsConnection;
    try {
      connection = await RouterOsConnection.open({ host: source.host, port: credential.api_port ?? (credential.api_secure ? 8729 : 8728), secure: credential.api_secure === 1 });
    } catch (error) {
      throw this.asHttp(error);
    }
    try {
      await connection.login(credential.username, password);
    } catch (error) {
      connection.close();
      throw this.asHttp(error);
    }
    return { connection, host: source.host };
  }

  /** A transport failure becomes the sentence the operator reads; secrets never appear in it. */
  private asHttp(error: unknown): unknown {
    if (error instanceof RouterOsError) {
      return new BadRequestException(error.message);
    }
    return error;
  }

  private audit(actorId: string, action: string, deviceId: string, details: Record<string, unknown>): void {
    this.db.connection
      .prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(), actorId, action, 'device', deviceId, JSON.stringify(details));
  }
}

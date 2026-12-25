import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { openSecret, sealSecret } from './camera-crypto';
import { fetchChannels, fetchDeviceInfo, HikvisionError, isapiDiagnose, probeCredentials } from './hikvision.client';

type Input = Record<string, unknown>;

/** Device rows that can carry cameras: NVRs and standalone cameras. */
const CAMERA_HOST_TYPES = new Set(['nvr', 'camera']);

export type CameraSource = {
  deviceId: string;
  deviceName: string;
  branchName: string;
  host: string;
  secure: boolean;
  hasCredentials: boolean;
};

export type CameraProbePayload = {
  source: CameraSource;
  reachable: boolean;
  error: string;
  errorKind: '' | HikvisionError['kind'];
  deviceInfo: { model: string; serial: string; firmware: string } | null;
  channels: {
    id: string;
    name: string;
    /** 'online' | 'offline' | 'unknown' — a failed request never yields offline */
    state: 'online' | 'offline' | 'unknown';
    ip: string;
    managementPort: string;
    detectResult: string;
    streaming: boolean;
    sourceInputPort: string;
  }[];
  checkedAt: string;
  latencyMs: number | null;
  /** Which endpoint listed the channels, plus what every other path answered. */
  discovery: {
    source: string;
    authoritative: boolean;
    attempted: {
      path: string; httpStatus: number; contentType: string; bytes: number;
      result: string; error: string; parse: unknown;
    }[];
  };
};

/** Read-only ISAPI paths shown in the diagnostics panel, in probe order. */
const DIAGNOSTIC_PATHS = [
  '/ISAPI/System/deviceInfo',
  '/ISAPI/ContentMgmt/InputProxy/channels',
  '/ISAPI/ContentMgmt/InputProxy/channels/status',
  '/ISAPI/System/Video/inputs/channels',
  '/ISAPI/ContentMgmt/StreamingProxy/channels',
  '/ISAPI/ContentMgmt/StreamingProxy/channels/status',
  '/ISAPI/Streaming/channels',
];

@Injectable()
export class CamerasService {
  constructor(private readonly db: DatabaseService) {}

  private credentialRow(deviceId: string) {
    const shared = this.db.connection.prepare(`
      SELECT d.id AS device_id,c.username,c.password_ciphertext,c.password_iv,c.password_tag
      FROM devices d
      LEFT JOIN device_access a ON a.device_id=d.id
      LEFT JOIN credential_type_assignments t ON t.device_type=d.device_type
      JOIN access_credentials c ON c.id=COALESCE(a.credential_id,t.credential_id)
      WHERE d.id=?
    `).get(deviceId) as { device_id: string; username: string; password_ciphertext: string; password_iv: string; password_tag: string } | undefined;
    if (shared) return shared;
    return this.db.connection
      .prepare('SELECT * FROM camera_credentials WHERE device_id = ?')
      .get(deviceId) as { device_id: string; username: string; password_ciphertext: string; password_iv: string; password_tag: string } | undefined;
  }

  /** Camera-capable devices. Passwords are never returned, only whether one exists. */
  listSources(): (CameraSource & { hasCredentials: boolean })[] {
    const rows = this.db.connection
      .prepare(`SELECT d.id, d.name, d.management_ip, b.name AS branch_name,
        COALESCE(shared.username,c.username) AS username,COALESCE(shared.password_ciphertext,c.password_ciphertext) AS password_ciphertext,COALESCE(a.secure,0) AS secure
        FROM devices d
        JOIN branches b ON b.id = d.branch_id
        LEFT JOIN camera_credentials c ON c.device_id = d.id
        LEFT JOIN device_access a ON a.device_id=d.id
        LEFT JOIN credential_type_assignments td ON td.device_type=d.device_type
        LEFT JOIN access_credentials shared ON shared.id=COALESCE(a.credential_id,td.credential_id)
        WHERE d.device_type IN ('nvr','camera')
        ORDER BY b.name COLLATE NOCASE, d.name COLLATE NOCASE`)
      .all() as {
        id: string;
        name: string;
        management_ip: string;
        branch_name: string;
        username: string | null;
        password_ciphertext: string | null;
        secure: number;
      }[];
    return rows.map((row) => ({
      deviceId: row.id,
      deviceName: row.name,
      branchName: row.branch_name,
      host: row.management_ip,
      secure: Boolean(row.secure),
      hasCredentials: Boolean(row.username) && Boolean(row.password_ciphertext),
    }));
  }

  saveCredentials(deviceId: string, username: string, password: string) {
    const device = this.db.connection
      .prepare('SELECT id, device_type, name FROM devices WHERE id = ?')
      .get(deviceId) as { id: string; device_type: string; name: string } | undefined;
    if (!device) throw new NotFoundException('Device not found.');
    if (!CAMERA_HOST_TYPES.has(device.device_type)) {
      throw new BadRequestException('Only NVR and camera devices accept camera credentials.');
    }
    if (!/^[0-9a-zA-Z._-]{1,64}$/.test(username)) throw new BadRequestException('Username is not valid.');
    if (password.length > 200) throw new BadRequestException('Password is too long.');
    const sealed = sealSecret(password);
    this.db.connection.prepare(`
      INSERT INTO camera_credentials (device_id, username, password_ciphertext, password_iv, password_tag, updated_at)
      VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      ON CONFLICT(device_id) DO UPDATE SET username=excluded.username,password_ciphertext=excluded.password_ciphertext,
        password_iv=excluded.password_iv,password_tag=excluded.password_tag,updated_at=excluded.updated_at
    `).run(deviceId, username, sealed.ciphertext, sealed.iv, sealed.tag);

    // Keep the ISAPI credentials and the shared vault synchronized. This lets
    // the same NVR login be assigned, audited and used by the in-app remote view.
    const credentialName = device.name.slice(0, 62) + ' - NVR ' + device.id.slice(0, 8);
    const existing = this.db.connection.prepare('SELECT id FROM access_credentials WHERE name=?').get(credentialName) as {id:string}|undefined;
    const credentialId = existing?.id ?? randomUUID();
    this.db.connection.prepare(`
      INSERT INTO access_credentials(id,name,username,password_ciphertext,password_iv,password_tag,domain)
      VALUES(?,?,?,?,?,?, '')
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,username=excluded.username,password_ciphertext=excluded.password_ciphertext,
        password_iv=excluded.password_iv,password_tag=excluded.password_tag,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    `).run(credentialId,credentialName,username,sealed.ciphertext,sealed.iv,sealed.tag);
    this.db.connection.prepare(`
      INSERT INTO device_access(device_id,port,credential_id,secure)
      VALUES(?,80,?,0)
      ON CONFLICT(device_id) DO UPDATE SET credential_id=excluded.credential_id,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    `).run(deviceId,credentialId);
    return { deviceId, hasCredentials: true };
  }
  /**
   * Test a password against the device without storing it, so the operator can
   * learn that it is wrong before it becomes the saved value. When `password`
   * is omitted the currently stored password is tested instead.
   */
  async testCredentials(deviceId: string, username?: string, password?: string): Promise<{ ok: boolean; error: string; errorKind: '' | HikvisionError['kind']; deviceInfo: { model: string; serial: string; firmware: string } | null; latencyMs: number | null }> {
    const source = this.listSources().find((item) => item.deviceId === deviceId);
    if (!source) throw new NotFoundException('Camera host not found.');
    const stored = this.credentialRow(deviceId);
    const resolvedUser = username?.trim() || stored?.username || '';
    let resolvedPassword = password;
    if (resolvedPassword === undefined || resolvedPassword === '') {
      if (!stored?.password_ciphertext) return { ok: false, error: 'Camera credentials are not configured for this device.', errorKind: 'auth', deviceInfo: null, latencyMs: null };
      try {
        resolvedPassword = openSecret({ ciphertext: stored.password_ciphertext, iv: stored.password_iv, tag: stored.password_tag });
      } catch {
        return { ok: false, error: 'The stored password could not be decrypted. Re-enter the credentials.', errorKind: 'auth', deviceInfo: null, latencyMs: null };
      }
    }
    if (!source.host) return { ok: false, error: 'No management IP is recorded for this device.', errorKind: 'network', deviceInfo: null, latencyMs: null };
    const started = Date.now();
    try {
      const info = await probeCredentials(source.host, source.secure, resolvedUser, resolvedPassword);
      return { ok: true, error: '', errorKind: '', deviceInfo: { model: info.model, serial: info.serial, firmware: info.firmware }, latencyMs: Date.now() - started };
    } catch (error) {
      const failure = error instanceof HikvisionError ? error : new HikvisionError('Camera request failed.', 'network');
      return { ok: false, error: failure.message, errorKind: failure.kind, deviceInfo: null, latencyMs: Date.now() - started };
    }
  }

  clearCredentials(deviceId: string) {
    this.db.connection.prepare('DELETE FROM camera_credentials WHERE device_id = ?').run(deviceId);
    this.db.connection.prepare("UPDATE device_access SET credential_id=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE device_id=?").run(deviceId);
    return { deviceId, hasCredentials: false };
  }

  /**
   * Write what the device reported, without ever deleting a camera on the basis
   * of a failed request.
   *
   * A camera that disappears from the listing is marked Unknown rather than
   * removed, so a device that is briefly unresponsive (or an operator who
   * changes a password and has not yet saved the new one) cannot wipe the
   * inventory. Deleting a device still cascades, which is deliberate.
   */
  private persistChannels(deviceId: string, channels: CameraProbePayload['channels'], checkedAt: string, listedBy: string) {
    const upsert = this.db.connection.prepare(`
      INSERT INTO cameras (id, device_id, channel_id, name, ip, management_port, state, detect_result,
        source_input_port, listed_by, first_seen_at, last_checked_at, updated_at)
      VALUES (@id, @deviceId, @channelId, @name, @ip, @managementPort, @state, @detectResult,
        @sourceInputPort, @listedBy, @checkedAt, @checkedAt, @checkedAt)
      ON CONFLICT(device_id, channel_id) DO UPDATE SET
        name=excluded.name, ip=excluded.ip, management_port=excluded.management_port,
        state=excluded.state, detect_result=excluded.detect_result,
        source_input_port=excluded.source_input_port, listed_by=excluded.listed_by,
        last_checked_at=excluded.last_checked_at, updated_at=excluded.updated_at`);
    this.db.connection.transaction(() => {
      for (const channel of channels) {
        upsert.run({
          id: randomUUID(),
          deviceId,
          channelId: channel.id,
          name: channel.name,
          ip: channel.ip,
          managementPort: channel.managementPort,
          state: channel.state,
          detectResult: channel.detectResult,
          sourceInputPort: channel.sourceInputPort,
          listedBy,
          checkedAt,
        });
      }
      const listed = new Set(channels.map((channel) => channel.id));
      const existing = this.db.connection
        .prepare('SELECT channel_id FROM cameras WHERE device_id = ?')
        .all(deviceId) as { channel_id: string }[];
      const unknown = this.db.connection.prepare(
        `UPDATE cameras SET state = 'unknown', updated_at = @checkedAt WHERE device_id = @deviceId AND channel_id = @channelId`,
      );
      for (const row of existing) {
        if (listed.has(row.channel_id)) continue;
        // Gone from the listing: unknown, not deleted and not offline.
        unknown.run({ deviceId, channelId: row.channel_id, checkedAt });
      }
    })();
  }

  /** Cameras remembered from the last successful probe, grouped by NVR. */
  listStored(deviceId?: string) {
    const rows = this.db.connection.prepare(`
      SELECT c.id, c.device_id, d.name AS device_name, b.name AS branch_name, c.channel_id, c.name,
             c.ip, c.management_port, c.state, c.detect_result, c.source_input_port, c.listed_by,
             c.first_seen_at, c.last_checked_at
        FROM cameras c
        JOIN devices d ON d.id = c.device_id
        JOIN branches b ON b.id = d.branch_id
       ${deviceId ? 'WHERE c.device_id = ?' : ''}
       ORDER BY b.name COLLATE NOCASE, d.name COLLATE NOCASE, CAST(c.channel_id AS INTEGER), c.channel_id
    `).all(...(deviceId ? [deviceId] : [])) as Record<string, string | null>[];
    return rows.map((row) => ({
      id: String(row.id),
      deviceId: String(row.device_id),
      deviceName: String(row.device_name),
      branchName: String(row.branch_name),
      channelId: String(row.channel_id),
      name: String(row.name),
      ip: String(row.ip),
      managementPort: String(row.management_port),
      state: String(row.state),
      detectResult: String(row.detect_result),
      sourceInputPort: String(row.source_input_port),
      listedBy: String(row.listed_by),
      firstSeenAt: String(row.first_seen_at),
      lastCheckedAt: row.last_checked_at ?? null,
    }));
  }

  /** Probe one camera host and return its channels. Never throws for device errors. */
  async probe(deviceId: string): Promise<CameraProbePayload> {
    const source = this.listSources().find((item) => item.deviceId === deviceId);
    if (!source) throw new NotFoundException('Camera host not found.');
    const credential = this.credentialRow(deviceId);
    const checkedAt = new Date().toISOString();
    const base: CameraProbePayload = {
      source: { deviceId: source.deviceId, deviceName: source.deviceName, branchName: source.branchName, host: source.host, secure: source.secure, hasCredentials: source.hasCredentials },
      reachable: false,
      error: '',
      errorKind: '',
      deviceInfo: null,
      channels: [],
      checkedAt,
      latencyMs: null,
      discovery: { source: '', authoritative: false, attempted: [] },
    };
    if (!source.host) return { ...base, error: 'No management IP is recorded for this device.', errorKind: 'network' };
    if (!credential?.username || !credential.password_ciphertext) {
      return { ...base, error: 'Camera credentials are not configured for this device.', errorKind: 'auth' };
    }

    let password: string;
    try {
      password = openSecret({ ciphertext: credential.password_ciphertext, iv: credential.password_iv, tag: credential.password_tag });
    } catch {
      return { ...base, error: 'The stored password could not be decrypted. Re-enter the credentials.', errorKind: 'auth' };
    }

    const started = Date.now();
    try {
      const info = await fetchDeviceInfo(source.host, source.secure, credential.username, password);
      const listed = await fetchChannels(source.host, source.secure, credential.username, password);
      const payload: CameraProbePayload = {
        ...base,
        reachable: true,
        deviceInfo: { model: info.model, serial: info.serial, firmware: info.firmware },
        channels: listed.channels.map((channel) => ({
          id: channel.id,
          name: channel.name,
          // Coerce once, here: an unpublishable state is Unknown, never Offline.
          state: channel.online === true ? 'online' : channel.online === false ? 'offline' : 'unknown',
          ip: channel.ip,
          managementPort: channel.managementPort,
          detectResult: channel.detectResult,
          streaming: Boolean(channel.streaming),
          sourceInputPort: channel.sourceInputPort,
        })),
        discovery: listed.discovery,
        error: listed.channels.length
          ? ''
          : 'The device answered but listed no cameras on any known ISAPI document. Open Diagnose for the exact replies.',
        errorKind: listed.channels.length ? '' : 'unsupported',
        latencyMs: Date.now() - started,
      };
      if (listed.channels.length) this.persistChannels(deviceId, payload.channels, payload.checkedAt, listed.discovery.source);
      return payload;
    } catch (error) {
      const failure = error instanceof HikvisionError ? error : new HikvisionError('Camera request failed.', 'network');
      return { ...base, error: failure.message, errorKind: failure.kind, latencyMs: Date.now() - started };
    }
  }

  /**
   * Ask the device for each known ISAPI document and report what it answered.
   *
   * This exists because "the model is detected but no cameras appear" can mean
   * four different things: the endpoint is not offered, the account lacks the
   * remote permission, the recorder has no inputs configured, or a newer
   * firmware moved the document. The raw answers tell them apart immediately.
   */
  async diagnose(deviceId: string) {
    const source = this.listSources().find((item) => item.deviceId === deviceId);
    if (!source) throw new NotFoundException('Camera host not found.');
    const credential = this.credentialRow(deviceId);
    if (!source.host) return { ok: false, error: 'No management IP is recorded for this device.', results: [] };
    if (!credential?.username || !credential.password_ciphertext) {
      return { ok: false, error: 'Camera credentials are not configured for this device.', results: [] };
    }
    let password: string;
    try {
      password = openSecret({ ciphertext: credential.password_ciphertext, iv: credential.password_iv, tag: credential.password_tag });
    } catch {
      return { ok: false, error: 'The stored password could not be decrypted. Re-enter the credentials.', results: [] };
    }
    const results = [];
    for (const path of DIAGNOSTIC_PATHS) {
      results.push(await isapiDiagnose(source.host, source.secure, path, credential.username, password));
    }
    return { ok: results.some((item) => item.ok), error: '', results };
  }

  /** Probe every camera host in parallel, capped so a slow NVR cannot stall the page. */
  async probeAll(): Promise<CameraProbePayload[]> {
    const sources = this.listSources().filter((source) => source.host && source.hasCredentials);
    const results: CameraProbePayload[] = [];
    for (let index = 0; index < sources.length; index += 4) {
      const slice = sources.slice(index, index + 4);
      results.push(...(await Promise.all(slice.map((source) => this.probe(source.deviceId)))));
    }
    return results;
  }
}

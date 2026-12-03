import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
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
  channels: { id: string; name: string; online: boolean | null; streaming: boolean }[];
  checkedAt: string;
  latencyMs: number | null;
  /** Which endpoint listed the channels, plus what every other path answered. */
  discovery: { source: string; attempted: { path: string; result: string }[] };
};

/** Read-only ISAPI paths shown in the diagnostics panel, in probe order. */
const DIAGNOSTIC_PATHS = [
  '/ISAPI/System/deviceInfo',
  '/ISAPI/ContentMgmt/InputProxy/channels',
  '/ISAPI/ContentMgmt/InputProxy/channels/status',
  '/ISAPI/ContentMgmt/StreamingProxy/channels',
  '/ISAPI/Streaming/channels',
];

@Injectable()
export class CamerasService {
  constructor(private readonly db: DatabaseService) {}

  private credentialRow(deviceId: string) {
    return this.db.connection
      .prepare('SELECT * FROM camera_credentials WHERE device_id = ?')
      .get(deviceId) as { device_id: string; username: string; password_ciphertext: string; password_iv: string; password_tag: string } | undefined;
  }

  /** Camera-capable devices. Passwords are never returned, only whether one exists. */
  listSources(): (CameraSource & { hasCredentials: boolean })[] {
    const rows = this.db.connection
      .prepare(`SELECT d.id, d.name, d.management_ip, b.name AS branch_name, c.username, c.password_ciphertext
        FROM devices d
        JOIN branches b ON b.id = d.branch_id
        LEFT JOIN camera_credentials c ON c.device_id = d.id
        WHERE d.device_type IN ('nvr','camera')
        ORDER BY b.name COLLATE NOCASE, d.name COLLATE NOCASE`)
      .all() as {
        id: string;
        name: string;
        management_ip: string;
        branch_name: string;
        username: string | null;
        password_ciphertext: string | null;
      }[];
    return rows.map((row) => ({
      deviceId: row.id,
      deviceName: row.name,
      branchName: row.branch_name,
      host: row.management_ip,
      secure: false,
      hasCredentials: Boolean(row.username) && Boolean(row.password_ciphertext),
    }));
  }

  saveCredentials(deviceId: string, username: string, password: string) {
    const device = this.db.connection
      .prepare('SELECT id, device_type FROM devices WHERE id = ?')
      .get(deviceId) as { id: string; device_type: string } | undefined;
    if (!device) throw new NotFoundException('Device not found.');
    if (!CAMERA_HOST_TYPES.has(device.device_type)) {
      throw new BadRequestException('Only NVR and camera devices accept camera credentials.');
    }
    if (!/^[0-9a-zA-Z._-]{1,64}$/.test(username)) throw new BadRequestException('Username is not valid.');
    if (password.length > 200) throw new BadRequestException('Password is too long.');
    const sealed = sealSecret(password);
    this.db.connection
      .prepare(`INSERT INTO camera_credentials (device_id, username, password_ciphertext, password_iv, password_tag, updated_at)
        VALUES (?,?,?,?,?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(device_id) DO UPDATE SET username=excluded.username, password_ciphertext=excluded.password_ciphertext,
          password_iv=excluded.password_iv, password_tag=excluded.password_tag, updated_at=excluded.updated_at`)
      .run(deviceId, username, sealed.ciphertext, sealed.iv, sealed.tag);
    return { deviceId, hasCredentials: Boolean(username && sealed.ciphertext) };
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
    return { deviceId, hasCredentials: false };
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
      discovery: { source: '', attempted: [] },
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
      return {
        ...base,
        reachable: true,
        deviceInfo: { model: info.model, serial: info.serial, firmware: info.firmware },
        channels: listed.channels.map((channel) => ({ id: channel.id, name: channel.name, online: channel.online, streaming: Boolean(channel.streaming) })),
        discovery: listed.discovery,
        error: listed.channels.length ? '' : 'The device answered but listed no channels on any known ISAPI endpoint.',
        errorKind: listed.channels.length ? '' : 'unsupported',
        latencyMs: Date.now() - started,
      };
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

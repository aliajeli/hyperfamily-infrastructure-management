import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { openSecret, sealSecret } from './camera-crypto';
import { fetchChannels, fetchDeviceInfo, HikvisionError, type CameraChannel } from './hikvision.client';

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
  channels: { id: string; name: string; online: boolean }[];
  checkedAt: string;
  latencyMs: number | null;
};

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
      const [info, channels] = await Promise.all([
        fetchDeviceInfo(source.host, source.secure, credential.username, password),
        fetchChannels(source.host, source.secure, credential.username, password).catch(() => [] as CameraChannel[]),
      ]);
      return {
        ...base,
        reachable: true,
        deviceInfo: { model: info.model, serial: info.serial, firmware: info.firmware },
        channels: channels.map((channel) => ({ id: channel.id, name: channel.name, online: channel.online })),
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      const failure = error instanceof HikvisionError ? error : new HikvisionError('Camera request failed.', 'network');
      return { ...base, error: failure.message, errorKind: failure.kind, latencyMs: Date.now() - started };
    }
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

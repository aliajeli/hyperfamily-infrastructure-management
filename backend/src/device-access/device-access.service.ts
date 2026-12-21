import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseService } from '../database/database.service';
import { sealSecret } from '../cameras/camera-crypto';

type Input = Record<string, unknown>;
type WinboxUpload = { originalname: string; buffer: Buffer };
const MAX_WINBOX_SIZE = 50 * 1024 * 1024;

@Injectable()
export class DeviceAccessService {
  constructor(private readonly db: DatabaseService) {}

  private audit(actor: string, action: string, id: string, details: Record<string, unknown> = {}) {
    this.db.connection
      .prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(), actor, action, 'device_access', id, JSON.stringify(details));
  }

  settings() {
    const row = this.db.connection
      .prepare("SELECT preference_value FROM app_preferences WHERE preference_key='winbox_path'")
      .get() as { preference_value: string } | undefined;
    return { winboxPath: row?.preference_value ?? '', configured: Boolean(row?.preference_value) };
  }

  saveSettings(path: string, actor: string) {
    const value = path.trim();
    if (value.length > 500) throw new BadRequestException('Winbox path is too long.');
    if (value && (!isAbsolute(value) || !/(?:^|[\\/])winbox(?:64)?\.exe$/i.test(value))) {
      throw new BadRequestException('Path must be an absolute path ending in winbox.exe or winbox64.exe.');
    }
    this.db.connection
      .prepare("INSERT INTO app_preferences(preference_key,preference_value) VALUES('winbox_path',?) ON CONFLICT(preference_key) DO UPDATE SET preference_value=excluded.preference_value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')")
      .run(value);
    this.audit(actor, 'winbox.path_updated', 'settings', { configured: Boolean(value) });
    return { winboxPath: value, configured: Boolean(value) };
  }

  async uploadWinbox(file: WinboxUpload, actor: string) {
    const fileName = basename(String(file?.originalname ?? '').replace(/\\/g, '/')).toLowerCase();
    if (!/^winbox(?:64)?\.exe$/.test(fileName)) {
      throw new BadRequestException('Select winbox.exe or winbox64.exe.');
    }
    if (!Buffer.isBuffer(file?.buffer) || file.buffer.length < 0x40 || file.buffer.length > MAX_WINBOX_SIZE) {
      throw new BadRequestException('The Winbox executable must be a non-empty Windows EXE no larger than 50 MB.');
    }

    const bytes = file.buffer;
    if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) {
      throw new BadRequestException('The selected file is not a valid Windows executable (missing MZ signature).');
    }
    const peOffset = bytes.readUInt32LE(0x3c);
    if (
      peOffset < 0x40 ||
      peOffset > bytes.length - 4 ||
      bytes.toString('ascii', peOffset, peOffset + 4) !== 'PE\u0000\u0000'
    ) {
      throw new BadRequestException('The selected file is not a valid Windows executable (missing PE signature).');
    }

    // The local Windows Service owns the SQLite directory under ProgramData.
    // Store an application-managed copy there so the interactive Winbox URI
    // handler can launch it without needing the source file's original path.
    const managedRoot = resolve(dirname(this.db.filePath), 'winbox');
    const versionDirectory = join(managedRoot, randomUUID());
    const targetPath = join(versionDirectory, fileName);
    const previousPath = this.settings().winboxPath;
    await mkdir(versionDirectory, { recursive: true });

    try {
      await writeFile(targetPath, bytes, { flag: 'wx' });
      const saved = this.saveSettings(targetPath, actor);

      // Remove only an earlier upload in the app-managed directory. Never
      // delete an arbitrary path previously entered by an administrator.
      if (previousPath) {
        const previousDirectory = dirname(resolve(previousPath));
        const relativeDirectory = relative(managedRoot, previousDirectory);
        const isManagedUpload =
          relativeDirectory !== '' &&
          relativeDirectory !== '.' &&
          relativeDirectory !== '..' &&
          !relativeDirectory.startsWith('..' + sep) &&
          !isAbsolute(relativeDirectory);
        if (isManagedUpload && previousDirectory !== versionDirectory) {
          await rm(previousDirectory, { recursive: true, force: true }).catch(() => undefined);
        }
      }

      return {
        ...saved,
        fileName,
        size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    } catch (error) {
      await rm(versionDirectory, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  devices() {
    return this.db.connection
      .prepare("SELECT d.id,d.name,d.device_type,d.management_ip,COALESCE(a.port,2121) port,a.credential_id,c.name credential_name FROM devices d LEFT JOIN device_access a ON a.device_id=d.id LEFT JOIN access_credentials c ON c.id=a.credential_id WHERE d.device_type IN ('router','access_point') ORDER BY d.device_type,d.name")
      .all();
  }

  saveDevice(id: string, port: number, credentialId: string | null, actor: string) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BadRequestException('Port must be from 1 to 65535.');
    const device = this.db.connection.prepare('SELECT device_type FROM devices WHERE id=?').get(id) as { device_type: string } | undefined;
    if (!device) throw new NotFoundException('Device not found.');
    if (!['router', 'access_point'].includes(device.device_type)) throw new BadRequestException('Only routers and access points are supported.');
    if (credentialId && !this.db.connection.prepare('SELECT 1 FROM access_credentials WHERE id=?').get(credentialId)) {
      throw new NotFoundException('Credential not found.');
    }
    this.db.connection
      .prepare("INSERT INTO device_access(device_id,port,credential_id) VALUES(?,?,?) ON CONFLICT(device_id) DO UPDATE SET port=excluded.port,credential_id=excluded.credential_id,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')")
      .run(id, port, credentialId);
    this.audit(actor, 'device_access.updated', id, { port, credentialAssigned: Boolean(credentialId) });
    return this.devices().find((row: any) => row.id === id);
  }

  credentials() {
    return this.db.connection
      .prepare('SELECT c.id,c.name,c.username,c.domain,c.created_at,c.updated_at,(SELECT COUNT(*) FROM device_access a WHERE a.credential_id=c.id) assigned_count FROM access_credentials c ORDER BY c.name COLLATE NOCASE')
      .all();
  }

  private req(value: unknown, key: string, max: number) {
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw new BadRequestException(key + ' is required (max ' + max + ').');
    return value.trim();
  }

  private opt(value: unknown, max: number) {
    if (value === undefined || value === null || value === '') return '';
    if (typeof value !== 'string' || value.length > max) throw new BadRequestException('Invalid domain.');
    return value.trim();
  }

  createCredential(input: Input, actor: string) {
    const name = this.req(input.name, 'name', 100);
    const username = this.req(input.username, 'username', 200);
    const password = this.req(input.password, 'password', 500);
    const domain = this.opt(input.domain, 200);
    const encrypted = sealSecret(password);
    const id = randomUUID();
    try {
      this.db.connection
        .prepare('INSERT INTO access_credentials(id,name,username,password_ciphertext,password_iv,password_tag,domain) VALUES(?,?,?,?,?,?,?)')
        .run(id, name, username, encrypted.ciphertext, encrypted.iv, encrypted.tag, domain);
    } catch (error) {
      if (String(error).includes('UNIQUE')) throw new ConflictException('Credential name already exists.');
      throw error;
    }
    this.audit(actor, 'credential.created', id, { name, hasDomain: Boolean(domain) });
    return this.credentials().find((row: any) => row.id === id);
  }

  updateCredential(id: string, input: Input, actor: string) {
    const old = this.db.connection.prepare('SELECT * FROM access_credentials WHERE id=?').get(id) as any;
    if (!old) throw new NotFoundException('Credential not found.');
    const name = input.name === undefined ? old.name : this.req(input.name, 'name', 100);
    const username = input.username === undefined ? old.username : this.req(input.username, 'username', 200);
    const domain = input.domain === undefined ? old.domain : this.opt(input.domain, 200);
    const password = input.password ? this.req(input.password, 'password', 500) : null;
    const encrypted = password ? sealSecret(password) : null;
    this.db.connection
      .prepare("UPDATE access_credentials SET name=?,username=?,domain=?,password_ciphertext=COALESCE(?,password_ciphertext),password_iv=COALESCE(?,password_iv),password_tag=COALESCE(?,password_tag),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?")
      .run(name, username, domain, encrypted?.ciphertext ?? null, encrypted?.iv ?? null, encrypted?.tag ?? null, id);
    this.audit(actor, 'credential.updated', id, { name, hasDomain: Boolean(domain), passwordChanged: Boolean(password) });
    return this.credentials().find((row: any) => row.id === id);
  }

  deleteCredential(id: string, actor: string) {
    const count = (this.db.connection.prepare('SELECT COUNT(*) count FROM device_access WHERE credential_id=?').get(id) as { count: number }).count;
    if (count) throw new ConflictException('Unassign this credential from its devices before deleting.');
    this.db.connection.prepare('DELETE FROM access_credentials WHERE id=?').run(id);
    this.audit(actor, 'credential.deleted', id);
    return { success: true };
  }

  launch(id: string) {
    const device = this.db.connection
      .prepare('SELECT d.name,d.device_type,d.management_ip,COALESCE(a.port,2121) port FROM devices d LEFT JOIN device_access a ON a.device_id=d.id WHERE d.id=?')
      .get(id) as any;
    if (!device) throw new NotFoundException('Device not found.');
    if (!['router', 'access_point'].includes(device.device_type)) throw new BadRequestException('Winbox is only available for routers and access points.');
    if (!device.management_ip) throw new BadRequestException('Device has no management IP.');
    const executable = this.settings().winboxPath;
    if (!executable) throw new BadRequestException('Select the Winbox executable in Settings > Device Access.');
    if (!existsSync(executable)) {
      throw new BadRequestException('The configured Winbox executable is missing from the HyperFamily computer. Select it again in Settings > Device Access.');
    }
    return {
      uri: 'hyperfamily-winbox://launch?' + new URLSearchParams({
        exe: executable,
        ip: device.management_ip,
        port: String(device.port),
      }).toString(),
      deviceName: device.name,
      ip: device.management_ip,
      port: device.port,
    };
  }
}

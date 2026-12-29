import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createCipheriv, createHash, createHmac, createSign, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseService } from '../database/database.service';
import { openSecret, sealSecret } from '../cameras/camera-crypto';

type Input = Record<string, unknown>;

export function encryptGuacamoleJsonPayload(payload: Record<string, unknown>, secretHex: string) {
  if (!/^[0-9a-f]{32}$/i.test(secretHex)) throw new BadRequestException('Guacamole JSON secret must be exactly 32 hexadecimal characters.');
  const key = Buffer.from(secretHex, 'hex');
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  const signature = createHmac('sha256', key).update(json).digest();
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0));
  return Buffer.concat([cipher.update(Buffer.concat([signature, json])), cipher.final()]).toString('base64');
}

export function remoteDeviceOrigin(secure: boolean, ip: string, port: number) {
  const scheme = secure ? 'https' : 'http';
  const defaultPort = secure ? 443 : 80;
  return `${scheme}://${ip}${port === defaultPort ? '' : ':' + port}`;
}

@Injectable()
export class DeviceAccessService {
  constructor(private readonly db: DatabaseService) {}

  private audit(actor: string, action: string, id: string, details: Record<string, unknown> = {}) {
    this.db.connection
      .prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(), actor, action, 'device_access', id, JSON.stringify(details));
  }

  private launcherRoot() {
    return resolve(dirname(this.db.filePath), 'launcher');
  }

  private launcherConfigPath() {
    return join(this.launcherRoot(), 'config', 'settings.json');
  }

  private launcherPrivateKeyPath() {
    return join(this.launcherRoot(), 'private', 'launcher-private-key.pem');
  }

  private launcherPublicKeyPath() {
    return join(this.launcherRoot(), 'launcher-public-key.pem');
  }

  private launcherMarkerPath() {
    return join(this.launcherRoot(), 'launcher-installed.json');
  }

  private isNativeLauncherInstalled() {
    try {
      const marker = JSON.parse(readFileSync(this.launcherMarkerPath(), 'utf8')) as {
        version?: number; protocol?: string; executable?: string;
      };
      return marker.version === 1 &&
        marker.protocol === 'hyperfamily-launcher' &&
        typeof marker.executable === 'string' &&
        marker.executable.length > 0 &&
        existsSync(marker.executable);
    } catch {
      return false;
    }
  }

  private ensureSigningKeys() {
    const privatePath = this.launcherPrivateKeyPath();
    const publicPath = this.launcherPublicKeyPath();
    if (existsSync(privatePath) && existsSync(publicPath)) return;
    if (existsSync(privatePath) || existsSync(publicPath)) {
      throw new BadRequestException('The Native Launcher signing key pair is incomplete. Repair the HyperFamily installation; keys are not replaced automatically.');
    }

    mkdirSync(dirname(privatePath), { recursive: true });
    mkdirSync(this.launcherRoot(), { recursive: true });
    const pair = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    // The private key is stored only in the SYSTEM/Administrators-only folder.
    // The public key is deliberately readable by the interactive Launcher.
    writeFileSync(privatePath, pair.privateKey, { encoding: 'utf8', flag: 'wx' });
    writeFileSync(publicPath, pair.publicKey, { encoding: 'utf8', flag: 'wx' });
  }

  private readLauncherSettings() {
    const path = this.launcherConfigPath();
    let settings: { version?: number; applications?: Record<string, { path?: string }> } = { version: 1, applications: {} };
    if (existsSync(path)) {
      try {
        settings = JSON.parse(readFileSync(path, 'utf8'));
      } catch {
        throw new BadRequestException('The local Native Launcher settings file is invalid. Reconfigure the applications from Settings > Device Access.');
      }
    }

    if (!settings.applications) settings.applications = {};
    // One-time migration from the previous app-wide Winbox setting. Its managed
    // executable already resides on this PC under ProgramData.
    if (!settings.applications.winbox?.path) {
      const legacy = this.db.connection
        .prepare("SELECT preference_value FROM app_preferences WHERE preference_key='winbox_path'")
        .get() as { preference_value: string } | undefined;
      if (legacy?.preference_value && existsSync(legacy.preference_value)) {
        settings.applications.winbox = { path: legacy.preference_value };
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, JSON.stringify(settings, null, 2), 'utf8');
      }
    }
    return settings;
  }

  settings() {
    this.ensureSigningKeys();
    const applications = this.readLauncherSettings().applications ?? {};
    const winboxPath = String(applications.winbox?.path ?? '');
    const teamviewerPath = String(applications.teamviewer?.path ?? '');
    const winboxConfigured = Boolean(winboxPath && existsSync(winboxPath));
    const teamviewerConfigured = Boolean(teamviewerPath && existsSync(teamviewerPath));
    return {
      launcherReady: this.isNativeLauncherInstalled(),
      configured: winboxConfigured,
      winboxPath: winboxConfigured ? basename(winboxPath) : '',
      teamviewerConfigured,
      teamviewerPath: teamviewerConfigured ? basename(teamviewerPath) : '',
    };
  }

  configureApplication(app: string) {
    if (!['winbox', 'teamviewer', 'teamviewer-password'].includes(app)) {
      throw new BadRequestException('Only Winbox, TeamViewer and its LAN password can be configured.');
    }
    if (!this.isNativeLauncherInstalled()) {
      throw new BadRequestException('The HyperFamily Native Launcher is not installed or registered on this workstation. Repair or reinstall the current Windows setup.');
    }
    return { uri: 'hyperfamily-launcher://configure?app=' + app };
  }

  private createLaunchUri(payload: Record<string, unknown>) {
    if (!this.isNativeLauncherInstalled()) {
      throw new BadRequestException('The HyperFamily Native Launcher is not installed or registered on this workstation. Repair or reinstall the current Windows setup.');
    }
    this.ensureSigningKeys();
    const privateKey = readFileSync(this.launcherPrivateKeyPath(), 'utf8');
    const ticket = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signer = createSign('RSA-SHA256');
    signer.update(ticket);
    signer.end();
    const signature = signer.sign(privateKey, 'base64url');
    return 'hyperfamily-launcher://launch?' + new URLSearchParams({ ticket, signature }).toString();
  }

  devices() {
    return this.db.connection.prepare(`
      SELECT d.id,d.id AS target_id,'device' AS assignment_type,d.branch_id,b.name AS branch_name,
             d.name,d.device_type,d.management_ip,
             COALESCE(a.port,CASE WHEN d.device_type IN ('checkout','client','server') THEN 3389
                                  WHEN d.device_type IN ('router','access_point') THEN 2121 ELSE 80 END) AS port,
             COALESCE(a.secure,0) AS secure,a.credential_id AS override_credential_id,
             COALESCE(a.credential_id,td.credential_id) AS credential_id,
             default_credential.id AS default_credential_id,
             default_credential.name AS credential_name
        FROM devices d
        JOIN branches b ON b.id=d.branch_id
        LEFT JOIN device_access a ON a.device_id=d.id
        LEFT JOIN credential_type_assignments td ON td.device_type=d.device_type
        LEFT JOIN access_credentials default_credential ON default_credential.id=COALESCE(a.credential_id,td.credential_id)
      UNION ALL
      SELECT 'ilo:'||b.id AS id,b.id AS target_id,'ilo' AS assignment_type,b.id AS branch_id,b.name AS branch_name,
             COALESCE(i.name,'iLO') AS name,'ilo' AS device_type,COALESCE(i.management_ip,'') AS management_ip,
             COALESCE(i.port,443) AS port,COALESCE(i.secure,1) AS secure,
             i.credential_id AS override_credential_id,
             COALESCE(i.credential_id,td.credential_id) AS credential_id,
             default_credential.id AS default_credential_id,
             default_credential.name AS credential_name
        FROM branches b
        LEFT JOIN branch_ilos i ON i.branch_id=b.id
        LEFT JOIN credential_type_assignments td ON td.device_type='ilo'
        LEFT JOIN access_credentials default_credential ON default_credential.id=COALESCE(i.credential_id,td.credential_id)
      ORDER BY device_type,name
    `).all();
  }

  saveDevice(id: string, port: number, credentialId: string | null, secureOrActor: boolean | string, actorValue?: string) {
    const secure = typeof secureOrActor === 'boolean' ? secureOrActor : false;
    const actor = typeof secureOrActor === 'string' ? secureOrActor : (actorValue ?? '');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BadRequestException('Port must be from 1 to 65535.');
    if (typeof secure !== 'boolean') throw new BadRequestException('secure must be a boolean.');
    if (id.startsWith('ilo:')) return this.saveIloAccess(id.slice(4), port, credentialId, secure, actor);
    const device = this.db.connection.prepare('SELECT device_type FROM devices WHERE id=?').get(id) as { device_type: string } | undefined;
    if (!device) throw new NotFoundException('Device not found.');
    if (credentialId && !this.db.connection.prepare('SELECT 1 FROM access_credentials WHERE id=?').get(credentialId)) {
      throw new NotFoundException('Credential not found.');
    }
    this.db.connection
      .prepare("INSERT INTO device_access(device_id,port,credential_id,secure) VALUES(?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET port=excluded.port,credential_id=excluded.credential_id,secure=excluded.secure,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')")
      .run(id, port, credentialId, secure ? 1 : 0);
    this.audit(actor, 'device_access.updated', id, { port, secure, credentialAssigned: Boolean(credentialId) });
    return this.devices().find((row: any) => row.id === id);
  }

  saveIloAccess(branchId: string, port: number, credentialId: string | null, secure: boolean, actor: string) {
    if (!/^[0-9a-f-]{36}$/i.test(branchId)) throw new BadRequestException('Invalid branch id.');
    if (!this.db.connection.prepare('SELECT 1 FROM branches WHERE id=?').get(branchId)) throw new NotFoundException('Branch not found.');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BadRequestException('Port must be from 1 to 65535.');
    if (typeof secure !== 'boolean') throw new BadRequestException('secure must be a boolean.');
    if (credentialId && !this.db.connection.prepare('SELECT 1 FROM access_credentials WHERE id=?').get(credentialId)) throw new NotFoundException('Credential not found.');
    this.db.connection.prepare(`
      INSERT INTO branch_ilos(branch_id,port,secure,credential_id) VALUES(?,?,?,?)
      ON CONFLICT(branch_id) DO UPDATE SET port=excluded.port,secure=excluded.secure,credential_id=excluded.credential_id,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    `).run(branchId,port,secure?1:0,credentialId);
    this.audit(actor,'ilo.access_updated',branchId,{port,secure,credentialAssigned:Boolean(credentialId)});
    return this.ilos().find((row:any)=>row.branch_id===branchId);
  }

  credentialTypes() {
    return this.db.connection.prepare(`
      SELECT t.device_type,t.credential_id,c.name AS credential_name
      FROM credential_type_assignments t
      LEFT JOIN access_credentials c ON c.id=t.credential_id
      ORDER BY t.device_type
    `).all();
  }

  saveCredentialType(deviceType: string, credentialId: string | null, actor: string) {
    const allowed = ['ilo','router','switch','access_point','nvr','camera','checkout','client','pos','server','printer','scale','pda','other'];
    if (!allowed.includes(deviceType)) throw new BadRequestException('Unsupported equipment type.');
    if (credentialId && !this.db.connection.prepare('SELECT 1 FROM access_credentials WHERE id=?').get(credentialId)) throw new NotFoundException('Credential not found.');
    if (!credentialId) {
      this.db.connection.prepare('DELETE FROM credential_type_assignments WHERE device_type=?').run(deviceType);
    } else {
      this.db.connection.prepare(`
        INSERT INTO credential_type_assignments(device_type,credential_id) VALUES(?,?)
        ON CONFLICT(device_type) DO UPDATE SET credential_id=excluded.credential_id,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      `).run(deviceType,credentialId);
    }
    this.audit(actor,'credential_type.assignment_updated',deviceType,{credentialAssigned:Boolean(credentialId)});
    return this.credentialTypes();
  }

  credentials() {
    return this.db.connection
      .prepare(`SELECT c.id,c.name,c.username,c.domain,c.created_at,c.updated_at,
        ((SELECT COUNT(*) FROM device_access a WHERE a.credential_id=c.id)
        +(SELECT COUNT(*) FROM branch_ilos i WHERE i.credential_id=c.id)
        +(SELECT COUNT(*) FROM credential_type_assignments t WHERE t.credential_id=c.id)) assigned_count
        FROM access_credentials c ORDER BY c.name COLLATE NOCASE`)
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
    const count = (this.db.connection.prepare('SELECT (SELECT COUNT(*) FROM device_access WHERE credential_id=?)+(SELECT COUNT(*) FROM branch_ilos WHERE credential_id=?)+(SELECT COUNT(*) FROM credential_type_assignments WHERE credential_id=?) count').get(id,id,id) as { count: number }).count;
    if (count) throw new ConflictException('Unassign this credential from its devices before deleting.');
    this.db.connection.prepare('DELETE FROM access_credentials WHERE id=?').run(id);
    this.audit(actor, 'credential.deleted', id);
    return { success: true };
  }

  launch(id: string, actor: string) {
    const device = this.db.connection
      .prepare('SELECT d.name,d.device_type,d.management_ip,COALESCE(a.port,2121) port,COALESCE(a.credential_id,t.credential_id) credential_id FROM devices d LEFT JOIN device_access a ON a.device_id=d.id LEFT JOIN credential_type_assignments t ON t.device_type=d.device_type WHERE d.id=?')
      .get(id) as any;
    if (!device) throw new NotFoundException('Device not found.');
    if (!['router', 'access_point'].includes(device.device_type)) throw new BadRequestException('Winbox is only available for routers and access points.');
    if (!device.management_ip) throw new BadRequestException('Device has no management IP.');
    const executable = this.readLauncherSettings().applications?.winbox?.path ?? '';
    if (!executable || !existsSync(executable)) {
      throw new BadRequestException('Winbox is not configured on this workstation. Open Settings > Device Access > Browse for Winbox.');
    }
    const nonce = randomBytes(16).toString('hex');
    this.db.connection.prepare(
      'INSERT INTO device_access_launch_tickets(nonce,device_id,credential_id,expires_at) VALUES(?,?,?,?)'
    ).run(nonce, id, device.credential_id ?? null, Math.floor(Date.now() / 1000) + 90);
    const uri = this.createLaunchUri({
      version: 1,
      app: 'winbox',
      deviceId: id,
      ip: device.management_ip,
      port: device.port,
      issuedAtUnix: Math.floor(Date.now() / 1000),
      nonce,
    });
    this.audit(actor, 'winbox.launch_requested', id, { ip: device.management_ip, port: device.port, credentialAssigned: Boolean(device.credential_id) });
    return { uri, deviceName: device.name, ip: device.management_ip, port: device.port };
  }

  redeemLaunchCredentials(nonce: string) {
    if (!/^[a-f0-9]{32}$/.test(nonce)) throw new BadRequestException('Invalid or expired launch request.');
    const redeem = this.db.connection.transaction((token: string) => {
      const row = this.db.connection.prepare(
        'SELECT device_id,credential_id,expires_at FROM device_access_launch_tickets WHERE nonce=?'
      ).get(token) as { device_id: string; credential_id: string | null; expires_at: number } | undefined;
      if (!row || row.expires_at < Math.floor(Date.now() / 1000)) {
        this.db.connection.prepare('DELETE FROM device_access_launch_tickets WHERE nonce=?').run(token);
        throw new NotFoundException('Launch request is invalid, expired, or already used.');
      }
      this.db.connection.prepare('DELETE FROM device_access_launch_tickets WHERE nonce=?').run(token);
      if (!row.credential_id) return { username: '', password: '' };
      const credential = this.db.connection.prepare(
        'SELECT username,domain,password_ciphertext,password_iv,password_tag FROM access_credentials WHERE id=?'
      ).get(row.credential_id) as { username: string; domain: string; password_ciphertext: string; password_iv: string; password_tag: string } | undefined;
      if (!credential) return { username: '', domain: '', password: '' };
      return {
        username: credential.username,
        domain: credential.domain,
        password: openSecret({
          ciphertext: credential.password_ciphertext,
          iv: credential.password_iv,
          tag: credential.password_tag,
        }),
      };
    });
    return redeem(nonce);
  }


  /** Exactly one iLO record is maintained for each branch. */
  ilos() {
    return this.db.connection.prepare(`
      SELECT b.id AS branch_id,b.name AS branch_name,
             COALESCE(i.name,'iLO') AS name,COALESCE(i.management_ip,'') AS management_ip,
             COALESCE(i.port,443) AS port,COALESCE(i.secure,1) AS secure,
             COALESCE(i.esxi_version,'') AS esxi_version,COALESCE(i.server_model,'') AS server_model,
             i.credential_id AS override_credential_id,COALESCE(i.credential_id,t.credential_id) AS credential_id,
             c.name AS credential_name
      FROM branches b
      LEFT JOIN branch_ilos i ON i.branch_id=b.id
      LEFT JOIN credential_type_assignments t ON t.device_type='ilo'
      LEFT JOIN access_credentials c ON c.id=COALESCE(i.credential_id,t.credential_id)
      ORDER BY b.name COLLATE NOCASE
    `).all();
  }

  saveIlo(branchId: string, input: Input, actor: string) {
    if (!/^[0-9a-f-]{36}$/i.test(branchId)) throw new BadRequestException('Invalid branch id.');
    if (!this.db.connection.prepare('SELECT 1 FROM branches WHERE id=?').get(branchId)) throw new NotFoundException('Branch not found.');
    const name = this.req(input.name, 'name', 160);
    const managementIp = typeof input.managementIp === 'string' ? input.managementIp.trim() : '';
    if (managementIp) {
      const parts = managementIp.split('.');
      if (parts.length !== 4 || !parts.every(part => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)) {
        throw new BadRequestException('The iLO management address must be a valid IPv4 address.');
      }
    }
    const esxiVersion = this.opt(input.esxiVersion, 80);
    const serverModel = this.opt(input.serverModel, 160);
    const credentialId = input.credentialId === undefined || input.credentialId === null || input.credentialId === ''
      ? null : this.req(input.credentialId, 'credentialId', 36);
    if (credentialId && !this.db.connection.prepare('SELECT 1 FROM access_credentials WHERE id=?').get(credentialId)) throw new NotFoundException('Credential not found.');
    this.db.connection.prepare(`
      INSERT INTO branch_ilos(branch_id,name,management_ip,esxi_version,server_model,credential_id)
      VALUES(?,?,?,?,?,?)
      ON CONFLICT(branch_id) DO UPDATE SET name=excluded.name,management_ip=excluded.management_ip,
        esxi_version=excluded.esxi_version,server_model=excluded.server_model,credential_id=excluded.credential_id,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    `).run(branchId,name,managementIp,esxiVersion,serverModel,credentialId);
    this.audit(actor,'ilo.updated',branchId,{hasIp:Boolean(managementIp),credentialAssigned:Boolean(credentialId)});
    return this.ilos().find((row:any)=>row.branch_id===branchId);
  }

  iloCredentials(branchId: string, actor: string) {
    if (!/^[0-9a-f-]{36}$/i.test(branchId)) throw new BadRequestException('Invalid branch id.');
    const row = this.db.connection.prepare(`
      SELECT i.name,i.management_ip,i.credential_id,c.username,c.domain,
             c.password_ciphertext,c.password_iv,c.password_tag
      FROM branch_ilos i LEFT JOIN access_credentials c ON c.id=i.credential_id
      WHERE i.branch_id=?
    `).get(branchId) as any;
    if (!row) throw new NotFoundException('iLO record not found for this branch.');
    if (!row.credential_id || !row.password_ciphertext) throw new BadRequestException('Assign a saved credential to this branch iLO before requesting its login.');
    this.audit(actor,'ilo.credentials_requested',branchId,{name:row.name,ip:row.management_ip});
    return {
      username: row.username,
      domain: row.domain,
      password: openSecret({ciphertext:row.password_ciphertext,iv:row.password_iv,tag:row.password_tag}),
    };
  }


  startRemoteSession(targetType: 'ilo' | 'device', targetId: string, allowInvalidTls: boolean, actor: string) {
    if (typeof allowInvalidTls !== 'boolean') throw new BadRequestException('allowInvalidTls must be a boolean.');
    let target: { name:string; management_ip:string; port:number; secure:number; credential_id:string|null };
    if (targetType === 'ilo') {
      if (!/^[0-9a-f-]{36}$/i.test(targetId)) throw new BadRequestException('Invalid iLO branch id.');
      const row = this.db.connection.prepare(`
        SELECT i.name,i.management_ip,COALESCE(i.port,443) AS port,COALESCE(i.secure,1) AS secure,
               COALESCE(i.credential_id,t.credential_id) AS credential_id
        FROM branch_ilos i
        LEFT JOIN credential_type_assignments t ON t.device_type='ilo'
        WHERE i.branch_id=?
      `).get(targetId) as any;
      if (!row) throw new NotFoundException('iLO is not registered for this branch.');
      target = row;
    } else if (targetType === 'device') {
      const row = this.db.connection.prepare(`
        SELECT d.name,d.device_type,d.management_ip,COALESCE(a.port,80) AS port,COALESCE(a.secure,0) AS secure,
               COALESCE(a.credential_id,t.credential_id) AS credential_id
        FROM devices d
        LEFT JOIN device_access a ON a.device_id=d.id
        LEFT JOIN credential_type_assignments t ON t.device_type=d.device_type
        WHERE d.id=? AND d.device_type='nvr'
      `).get(targetId) as any;
      if (!row) throw new NotFoundException('Only registered NVR devices can be opened in the browser remote workspace.');
      target = row;
    } else {
      throw new BadRequestException('Unsupported remote target type.');
    }
    const ip = String(target.management_ip ?? '').trim();
    const parts = ip.split('.');
    if (parts.length !== 4 || !parts.every(part => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)) {
      throw new BadRequestException('The remote device must have a valid IPv4 management address.');
    }
    if (!target.credential_id) throw new BadRequestException('Assign a credential in Credential Manager before opening this device.');
    const credentialExists = this.db.connection.prepare('SELECT 1 FROM access_credentials WHERE id=?').get(target.credential_id);
    if (!credentialExists) throw new BadRequestException('The assigned credential no longer exists.');
    if (allowInvalidTls && !target.secure) {
      throw new BadRequestException('Allowing an untrusted TLS certificate is available only for HTTPS targets.');
    }
    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const sessionId = randomUUID();
    const expiresAt = Math.floor(Date.now()/1000) + 20*60;
    this.db.connection.prepare(`
      INSERT INTO device_remote_sessions(id,token_hash,actor_user_id,target_type,target_id,upstream_ip,upstream_port,upstream_secure,
        allow_invalid_tls,credential_id,cookies_json,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?, '{}',?)
    `).run(sessionId,tokenHash,actor,targetType,targetId,ip,target.port,target.secure?1:0,allowInvalidTls?1:0,target.credential_id,expiresAt);
    this.audit(actor,'remote.session_started',targetId,{targetType,ip,port:target.port,secure:Boolean(target.secure),allowInvalidTls});
    return {
      token,
      url:'/api/v1/device-access/remote/content?session='+encodeURIComponent(token)+'&path=%2F',
      deviceName:target.name,
      expiresAt:new Date(expiresAt*1000).toISOString(),
    };
  }

  private digestAuthorization(challenge: string, username: string, password: string, method: string, uri: string) {
    const values: Record<string,string> = {};
    for (const match of challenge.matchAll(/([a-zA-Z0-9_-]+)=(?:"([^"]*)"|([^, ]+))/g)) values[match[1].toLowerCase()] = match[2] ?? match[3] ?? '';
    const realm=values.realm, nonce=values.nonce;
    if (!realm || !nonce || (values.algorithm && !['MD5','MD5-SESS'].includes(values.algorithm.toUpperCase()))) return '';
    const md5=(value:string)=>createHash('md5').update(value).digest('hex');
    const qopList=(values.qop??'').split(',').map(value=>value.trim());
    const qop=qopList.includes('auth')?'auth':'';
    if (values.qop && !qop) return '';
    const cnonce=randomBytes(12).toString('hex');
    const nc='00000001';
    let ha1=md5(username+':'+realm+':'+password);
    if ((values.algorithm??'MD5').toUpperCase()==='MD5-SESS') ha1=md5(ha1+':'+nonce+':'+cnonce);
    const ha2=md5(method+':'+uri);
    const response=qop?md5(ha1+':'+nonce+':'+nc+':'+cnonce+':'+qop+':'+ha2):md5(ha1+':'+nonce+':'+ha2);
    const quote=(value:string)=>'"'+value.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';
    return 'Digest username='+quote(username)+', realm='+quote(realm)+', nonce='+quote(nonce)+', uri='+quote(uri)+', response='+quote(response)+
      (values.opaque?', opaque='+quote(values.opaque):'')+(values.algorithm?', algorithm='+values.algorithm:'')+
      (qop?', qop='+qop+', nc='+nc+', cnonce='+quote(cnonce):'');
  }

  private remoteProxyUrl(path: string, token: string) {
    return '/api/v1/device-access/remote/content?session='+encodeURIComponent(token)+'&path='+encodeURIComponent(path);
  }

  async proxyRemoteRequest(token: string, requestedPath: string, method: string, incomingHeaders: Record<string,string|undefined>, body?: Buffer) {
    if (!token || token.length < 32) throw new NotFoundException('Remote session is missing or expired.');
    if (typeof requestedPath !== 'string' || requestedPath.length > 4096 || requestedPath.includes('\0') || requestedPath.startsWith('//')) {
      throw new BadRequestException('Invalid remote resource path.');
    }
    if (!['GET','HEAD','POST','PUT','PATCH','DELETE'].includes(method.toUpperCase())) throw new BadRequestException('Unsupported remote request method.');
    const tokenHash=createHash('sha256').update(token).digest('hex');
    const session=this.db.connection.prepare(`
      SELECT s.*,c.username,c.domain,c.password_ciphertext,c.password_iv,c.password_tag
      FROM device_remote_sessions s JOIN access_credentials c ON c.id=s.credential_id
      WHERE s.token_hash=? AND s.expires_at>?
    `).get(tokenHash,Math.floor(Date.now()/1000)) as any;
    if (!session) throw new NotFoundException('Remote session is missing or expired. Reopen the device from the inventory.');
    const secure=Boolean(session.upstream_secure);
    const base=remoteDeviceOrigin(secure,session.upstream_ip,Number(session.upstream_port));
    const upstreamUrl=new URL(requestedPath,base+'/');
    if (upstreamUrl.origin!==base || upstreamUrl.username || upstreamUrl.password) throw new BadRequestException('Remote links may only address the selected management device.');
    const resourcePath=upstreamUrl.pathname+upstreamUrl.search;
    const password=openSecret({ciphertext:session.password_ciphertext,iv:session.password_iv,tag:session.password_tag});
    const cookies=JSON.parse(String(session.cookies_json||'{}')) as Record<string,string>;
    const cookieHeader=Object.entries(cookies).map(([key,value])=>key+'='+value).join('; ');
    const allowedHeaders=['accept','accept-language','content-type','user-agent','range','if-none-match','if-modified-since'];
    const headers:Record<string,string>={host:upstreamUrl.host,origin:base,referer:base+resourcePath,'accept-encoding':'identity'};
    for(const key of allowedHeaders){const value=incomingHeaders[key];if(value)headers[key]=value;}
    if(cookieHeader)headers.cookie=cookieHeader;
    const makeRequest=(authorization?:string)=>new Promise<{status:number;headers:Record<string,string|string[]|undefined>;body:Buffer}>((resolve,reject)=>{
      const transport=secure?https:http;
      const requestHeaders={...headers,...(authorization?{authorization}:{})};
      const requestOptions: http.RequestOptions = {
        hostname:session.upstream_ip,port:session.upstream_port,path:resourcePath,method:method.toUpperCase(),
        headers:requestHeaders,timeout:25_000,
        ...(secure?{agent:new https.Agent({rejectUnauthorized:!Boolean(session.allow_invalid_tls)})}:{}),
      };
      const request=transport.request(requestOptions,(response)=>{
        const chunks:Buffer[]=[];
        response.on('data',(chunk:Buffer|string)=>chunks.push(Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk)));
        response.on('end',()=>resolve({status:response.statusCode??502,headers:response.headers as Record<string,string|string[]|undefined>,body:Buffer.concat(chunks)}));
      });
      request.on('timeout',()=>request.destroy(new Error('The management device did not respond within 25 seconds.')));
      request.on('error',reject);
      if(body&&body.length)request.write(body);
      request.end();
    });
    let upstream=await makeRequest();
    if(upstream.status===401){
      const challengeHeader=upstream.headers['www-authenticate'];
      const challenges=Array.isArray(challengeHeader)?challengeHeader:[String(challengeHeader??'')];
      const digest=challenges.find(value=>/^Digest\s/i.test(value));
      const basic=challenges.find(value=>/^Basic\s/i.test(value));
      let authorization='';
      if(digest)authorization=this.digestAuthorization(digest.replace(/^Digest\s+/i,''),session.username,password,method.toUpperCase(),resourcePath);
      else if(basic)authorization='Basic '+Buffer.from(session.username+':'+password,'utf8').toString('base64');
      if(authorization)upstream=await makeRequest(authorization);
    }
    const setCookies=upstream.headers['set-cookie'];
    if(setCookies){
      const cookieRows=Array.isArray(setCookies)?setCookies:[setCookies];
      for(const row of cookieRows){const pair=String(row).split(';',1)[0];const separator=pair.indexOf('=');if(separator>0)cookies[pair.slice(0,separator)]=pair.slice(separator+1);}
      this.db.connection.prepare('UPDATE device_remote_sessions SET cookies_json=? WHERE id=?').run(JSON.stringify(cookies),session.id);
    }
    const resultHeaders:Record<string,string|string[]>={};
    const contentType=String(upstream.headers['content-type']??'application/octet-stream');
    for(const key of ['content-type','cache-control','last-modified','etag','accept-ranges','content-range']){
      const value=upstream.headers[key];if(value)resultHeaders[key]=value;
    }
    resultHeaders['cache-control']='no-store';
    resultHeaders['x-content-type-options']='nosniff';
    resultHeaders['referrer-policy']='no-referrer';
    resultHeaders['cross-origin-resource-policy']='same-site';
    resultHeaders['x-frame-options']='SAMEORIGIN';
    resultHeaders['content-security-policy']="default-src 'self' data: blob:; base-uri 'self'; object-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'self' 'unsafe-inline' data:; img-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self' data: blob:; frame-src 'self' data: blob:; form-action 'self'; frame-ancestors 'self'";
    const location=upstream.headers.location;
    if(location){
      const next=new URL(String(location),upstreamUrl);
      if(next.origin===base) resultHeaders.location=this.remoteProxyUrl(next.pathname+next.search+next.hash,token);
      else {
        return {status:502,headers:resultHeaders,body:Buffer.from('External management host navigation was blocked. Open that host as a separately registered device.','utf8')};
      }
    }
    let responseBody=upstream.body;
    if(contentType.toLowerCase().includes('text/html')){
      let html=responseBody.toString('utf8');
      html=html.replace(/<base\b[^>]*>/gi,'');
      const proxyAttribute=(value:string)=>{
        const raw=value.trim();
        if(!raw||raw.startsWith('#')||/^(data:|blob:|javascript:|mailto:|tel:)/i.test(raw))return value;
        try{
          const resolved=new URL(raw,upstreamUrl);
          if(resolved.origin!==base)return value;
          return this.remoteProxyUrl(resolved.pathname+resolved.search+resolved.hash,token);
        }catch{return value;}
      };
      html=html.replace(/(\b(?:href|src|action|poster|data-src|data-href)\s*=\s*)(["'])(.*?)\2/gi,(_all,prefix,quote,value)=>prefix+quote+proxyAttribute(value)+quote);
      const loginConfig=JSON.stringify({
        base,origin:base,path:upstreamUrl.pathname,username:session.username,password,domain:session.domain??'',token
      }).replace(/</g,'\\u003c');
      const injected=`<script>(function(){const c=${loginConfig};const proxy='/api/v1/device-access/remote/content?session='+encodeURIComponent(c.token)+'&path=';const route=(v)=>{try{if(typeof v!=='string'||!v||/^(data:|blob:|javascript:|mailto:|tel:)/i.test(v))return v;const u=new URL(v,c.base+c.path);if(u.origin!==c.origin)return v;return proxy+encodeURIComponent(u.pathname+u.search+u.hash)}catch(e){return v}};try{const f=window.fetch.bind(window);window.fetch=(input,init)=>{if(typeof input==='string'||input instanceof URL)return f(route(String(input)),{...(init||{}),credentials:'include'});return f(input,{...(init||{}),credentials:'include'})};const xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u,...rest){return xo.call(this,m,route(String(u)),...rest)};window.open=(u)=>{window.location.href=route(String(u));return null}}catch(e){};let attempts=0;function setValue(el,value){const proto=el instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype;const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;if(setter)setter.call(el,value);else el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))}function login(){if(window.__HF_LOGIN_SUBMITTED)return;const fields=[...document.querySelectorAll('input[type="password"]')].filter(el=>el.offsetParent!==null&&!el.disabled);if(!fields.length)return;const pass=fields[0];const form=pass.closest('form');if(!form)return;const inputs=[...form.querySelectorAll('input:not([type]),input[type="text"],input[type="email"],input[autocomplete="username"]')].filter(el=>el.offsetParent!==null&&!el.disabled);const user=inputs.find(el=>/user|login|account|name/i.test((el.name||'')+' '+(el.id||'')+' '+(el.autocomplete||'')))||inputs[0];if(!user)return;setValue(user,c.domain?c.domain+'\\\\'+c.username:c.username);setValue(pass,c.password);window.__HF_LOGIN_SUBMITTED=true;const submit=form.querySelector('button[type="submit"],input[type="submit"],button:not([type])');try{if(form.requestSubmit)form.requestSubmit(submit||undefined);else if(submit)submit.click();else form.submit()}catch(e){window.__HF_LOGIN_SUBMITTED=false}}const observer=new MutationObserver(login);observer.observe(document.documentElement,{childList:true,subtree:true});let ticks=0;const timer=setInterval(()=>{login();ticks++;if(window.__HF_LOGIN_SUBMITTED||ticks>20){clearInterval(timer);observer.disconnect()}},500);document.addEventListener('DOMContentLoaded',login);})();</script>`;
      if(/<head[^>]*>/i.test(html))html=html.replace(/<head[^>]*>/i,match=>match+injected);else html=injected+html;
      responseBody=Buffer.from(html,'utf8');
    } else if(contentType.toLowerCase().includes('text/css')){
      const css=responseBody.toString('utf8').replace(/url\((['"]?)(.*?)\1\)/gi,(_all,quote,value)=>{const u=new URL(String(value),upstreamUrl);return 'url('+quote+(String(value).startsWith('data:')?value:this.remoteProxyUrl(u.pathname+u.search,token))+quote+')'});
      responseBody=Buffer.from(css,'utf8');
    }
    resultHeaders['content-length']=String(responseBody.length);
    return {status:upstream.status,headers:resultHeaders,body:responseBody};
  }

  private guacamoleSettingsRow() {
    return this.db.connection.prepare(
      'SELECT base_url,secret_ciphertext,secret_iv,secret_tag FROM guacamole_settings WHERE id=1'
    ).get() as { base_url:string; secret_ciphertext:string; secret_iv:string; secret_tag:string } | undefined;
  }

  private normalizeGuacamoleBaseUrl(value: unknown) {
    const raw = this.req(value, 'baseUrl', 2048);
    let parsed: URL;
    try { parsed = new URL(raw); }
    catch { throw new BadRequestException('Guacamole URL must be a valid absolute URL.'); }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new BadRequestException('Guacamole URL must use HTTP or HTTPS and must not contain credentials, query parameters or a fragment.');
    }
    const localHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !localHttp) {
      throw new BadRequestException('Use HTTPS for the Guacamole server. Plain HTTP is permitted only for a local loopback test instance.');
    }
    return (parsed.origin + parsed.pathname).replace(/\/+$/, '');
  }

  guacamoleSettings() {
    const row = this.guacamoleSettingsRow();
    const secretConfigured = Boolean(row?.secret_ciphertext);
    return { configured: Boolean(row?.base_url && secretConfigured), baseUrl: row?.base_url ?? '', secretConfigured };
  }

  saveGuacamoleSettings(input: Input, actor: string) {
    const baseUrl = this.normalizeGuacamoleBaseUrl(input.baseUrl);
    const current = this.guacamoleSettingsRow();
    const suppliedSecret = typeof input.sharedSecret === 'string' ? input.sharedSecret.trim() : '';
    let sealed = current
      ? { ciphertext:current.secret_ciphertext, iv:current.secret_iv, tag:current.secret_tag }
      : { ciphertext:'', iv:'', tag:'' };
    if (suppliedSecret) {
      if (!/^[0-9a-f]{32}$/i.test(suppliedSecret)) {
        throw new BadRequestException('Guacamole shared secret must be exactly 32 hexadecimal characters (128-bit key).');
      }
      sealed = sealSecret(suppliedSecret.toLowerCase());
    } else if (!sealed.ciphertext) {
      throw new BadRequestException('Enter the 32-character JSON authentication secret from Guacamole.');
    }
    this.db.connection.prepare(`
      INSERT INTO guacamole_settings(id,base_url,secret_ciphertext,secret_iv,secret_tag)
      VALUES(1,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET base_url=excluded.base_url,
        secret_ciphertext=excluded.secret_ciphertext,secret_iv=excluded.secret_iv,secret_tag=excluded.secret_tag,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    `).run(baseUrl,sealed.ciphertext,sealed.iv,sealed.tag);
    this.audit(actor,'guacamole.settings_updated','1',{baseUrl,secretChanged:Boolean(suppliedSecret)});
    return this.guacamoleSettings();
  }

  async guacamoleClientScript() {
    const row = this.guacamoleSettingsRow();
    if (!row?.base_url || !row.secret_ciphertext) {
      throw new BadRequestException('Configure the Guacamole server before loading its browser client.');
    }
    const assetUrl = new URL('guacamole-common-js/all.min.js', row.base_url.replace(/\/+$/, '') + '/');
    let response: Response;
    try {
      response = await fetch(assetUrl, { method:'GET', redirect:'error', signal:AbortSignal.timeout(15000) });
    } catch {
      throw new BadRequestException('The Guacamole JavaScript client could not be reached. Check the Guacamole URL and reverse-proxy path.');
    }
    if (!response.ok) throw new BadRequestException('Guacamole did not provide its JavaScript client (HTTP ' + response.status + ').');
    const script = await response.text();
    if (script.length < 1000 || script.length > 8 * 1024 * 1024) {
      throw new BadRequestException('The Guacamole JavaScript client response is empty or exceeds the supported size.');
    }
    return script;
  }

  async startGuacamoleRdpSession(deviceId: string, actor: string) {
    const config = this.guacamoleSettingsRow();
    if (!config?.base_url || !config.secret_ciphertext) {
      throw new BadRequestException('Guacamole is not configured. Open Configure Guacamole in Remote Desktop first.');
    }
    if (typeof deviceId !== 'string' || !deviceId.trim() || deviceId.length > 128) {
      throw new BadRequestException('A valid device ID is required.');
    }
    const device = this.db.connection.prepare(`
      SELECT d.id,d.name,d.device_type,d.management_ip,
             COALESCE(a.port,3389) AS port,COALESCE(a.credential_id,t.credential_id) AS credential_id,
             c.username,c.domain,c.password_ciphertext,c.password_iv,c.password_tag
      FROM devices d
      LEFT JOIN device_access a ON a.device_id=d.id
      LEFT JOIN credential_type_assignments t ON t.device_type=d.device_type
      LEFT JOIN access_credentials c ON c.id=COALESCE(a.credential_id,t.credential_id)
      WHERE d.id=?
    `).get(deviceId) as any;
    if (!device) throw new NotFoundException('Device not found.');
    if (!['checkout','client','server'].includes(device.device_type)) {
      throw new BadRequestException('Guacamole RDP is available only for Checkout, Client and Server devices.');
    }
    const ip = String(device.management_ip ?? '').trim();
    const parts = ip.split('.');
    if (parts.length !== 4 || !parts.every(part => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)) {
      throw new BadRequestException('The device must have a valid IPv4 management address for RDP.');
    }
    const port = Number(device.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BadRequestException('The RDP port is invalid.');
    if (!device.credential_id || !device.password_ciphertext) {
      throw new BadRequestException('Assign a Windows credential to this device in Credential Manager before connecting.');
    }
    const password = openSecret({ciphertext:device.password_ciphertext,iv:device.password_iv,tag:device.password_tag});
    if (!password) throw new BadRequestException('The assigned Windows credential has no password stored.');
    const sharedSecret = openSecret({ciphertext:config.secret_ciphertext,iv:config.secret_iv,tag:config.secret_tag});
    const connectionId = 'HF-RDP-' + randomBytes(10).toString('hex');
    const expires = Date.now() + 2 * 60 * 1000;
    const connection: Record<string,string> = {
      hostname: ip, port: String(port), username: String(device.username ?? ''), password,
      'ignore-cert': 'true', security: 'any', 'color-depth': '24', 'resize-method': 'display-update',
    };
    if (device.domain) connection.domain = String(device.domain);
    const json = { username: actor || 'hyperfamily-operator', expires, connections: { [connectionId]: { protocol:'rdp', parameters:connection } } };
    const data = encryptGuacamoleJsonPayload(json,sharedSecret);
    const tokenUrl = new URL('api/tokens', config.base_url.replace(/\/+$/, '') + '/');
    let tokenResponse: Response;
    try {
      tokenResponse = await fetch(tokenUrl, {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
        headers:{'content-type':'application/x-www-form-urlencoded','accept':'application/json'},
        body:new URLSearchParams({data}),
      });
    } catch {
      throw new BadRequestException('The Guacamole authentication endpoint could not be reached. Check the server URL, TLS certificate and JSON authentication extension.');
    }
    if (!tokenResponse.ok) {
      throw new BadRequestException('Guacamole rejected the temporary RDP connection (HTTP ' + tokenResponse.status + '). Check JSON authentication configuration and the shared key.');
    }
    let token: {authToken?:unknown;dataSource?:unknown};
    try { token = await tokenResponse.json() as {authToken?:unknown;dataSource?:unknown}; }
    catch { throw new BadRequestException('Guacamole returned an invalid authentication response.'); }
    if (typeof token.authToken !== 'string' || !token.authToken) {
      throw new BadRequestException('Guacamole authentication response did not contain an access token.');
    }
    const tunnelUrl = new URL('websocket-tunnel', config.base_url.replace(/\/+$/, '') + '/');
    tunnelUrl.protocol = tunnelUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    this.audit(actor,'guacamole.rdp_session_started',deviceId,{ip,port,connectionId});
    return {
      deviceName:String(device.name), authToken:token.authToken,
      dataSource:typeof token.dataSource === 'string' && token.dataSource ? token.dataSource : 'json',
      connectionId, tunnelUrl:tunnelUrl.toString(), expiresAt:new Date(expires).toISOString(),
    };
  }

  launchRemoteDesktop(id: string, actor: string) {
    const device = this.db.connection.prepare(`
      SELECT d.id,d.name,d.device_type,d.management_ip,COALESCE(a.port,3389) AS port,COALESCE(a.credential_id,t.credential_id) AS credential_id
      FROM devices d LEFT JOIN device_access a ON a.device_id=d.id LEFT JOIN credential_type_assignments t ON t.device_type=d.device_type WHERE d.id=?
    `).get(id) as any;
    if (!device) throw new NotFoundException('Device not found.');
    if (!['checkout','client','server'].includes(device.device_type)) {
      throw new BadRequestException('Remote Desktop is available only for Checkout, Client and Server devices.');
    }
    const ip = String(device.management_ip ?? '').trim();
    const parts = ip.split('.');
    if (parts.length !== 4 || !parts.every(part => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)) {
      throw new BadRequestException('The device must have a valid IPv4 management address for Remote Desktop.');
    }
    if (!device.credential_id) throw new BadRequestException('Assign a Windows credential to this device in Remote access before connecting.');
    const nonce = randomBytes(16).toString('hex');
    this.db.connection.prepare('INSERT INTO device_access_launch_tickets(nonce,device_id,credential_id,expires_at) VALUES(?,?,?,?)')
      .run(nonce,id,device.credential_id,Math.floor(Date.now()/1000)+90);
    const uri = this.createLaunchUri({version:1,app:'rdp',deviceId:id,ip,port:device.port,issuedAtUnix:Math.floor(Date.now()/1000),nonce});
    this.audit(actor,'rdp.launch_requested',id,{ip,port:device.port});
    return {uri,deviceName:device.name,ip,port:device.port};
  }

  launchTeamViewer(id: string, actor: string) {
    const device = this.db.connection
      .prepare('SELECT d.name,d.device_type,d.management_ip FROM devices d WHERE d.id=?')
      .get(id) as { name: string; device_type: string; management_ip: string } | undefined;
    if (!device) throw new NotFoundException('Device not found.');
    if (device.device_type !== 'client') {
      throw new BadRequestException('TeamViewer LAN connections are available only for Client devices.');
    }
    const ip = String(device.management_ip ?? '').trim();
    const parts = ip.split('.');
    if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)) {
      throw new BadRequestException('The Client must have a valid IPv4 management address for TeamViewer LAN.');
    }
    const executable = this.readLauncherSettings().applications?.teamviewer?.path ?? '';
    if (!executable || !existsSync(executable)) {
      throw new BadRequestException('TeamViewer is not configured on this workstation. Open Settings > Device Access > Browse for TeamViewer.');
    }
    const uri = this.createLaunchUri({
      version: 1,
      app: 'teamviewer',
      deviceId: id,
      teamViewerIp: ip,
      issuedAtUnix: Math.floor(Date.now() / 1000),
      nonce: randomBytes(16).toString('hex'),
    });
    this.audit(actor, 'teamviewer.lan_launch_requested', id, { ip });
    return { uri, deviceName: device.name, teamviewerIp: ip };
  }
}

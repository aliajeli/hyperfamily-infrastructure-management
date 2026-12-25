import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createSign, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseService } from '../database/database.service';
import { openSecret, sealSecret } from '../cameras/camera-crypto';

type Input = Record<string, unknown>;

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
    return this.db.connection
      .prepare("SELECT d.id,d.name,d.device_type,d.management_ip,CASE WHEN d.device_type IN ('checkout','client','server') THEN COALESCE(a.port,3389) ELSE COALESCE(a.port,2121) END port,a.credential_id,c.name credential_name FROM devices d LEFT JOIN device_access a ON a.device_id=d.id LEFT JOIN access_credentials c ON c.id=a.credential_id ORDER BY d.device_type,d.name")
      .all();
  }

  saveDevice(id: string, port: number, credentialId: string | null, actor: string) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BadRequestException('Port must be from 1 to 65535.');
    const device = this.db.connection.prepare('SELECT device_type FROM devices WHERE id=?').get(id) as { device_type: string } | undefined;
    if (!device) throw new NotFoundException('Device not found.');
    if (!['router', 'access_point', 'checkout', 'client', 'server'].includes(device.device_type)) {
      throw new BadRequestException('Access settings are available for routers, access points, Checkout, Client and Server devices.');
    }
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
      .prepare('SELECT c.id,c.name,c.username,c.domain,c.created_at,c.updated_at,((SELECT COUNT(*) FROM device_access a WHERE a.credential_id=c.id)+(SELECT COUNT(*) FROM branch_ilos i WHERE i.credential_id=c.id)) assigned_count FROM access_credentials c ORDER BY c.name COLLATE NOCASE')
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
    const count = (this.db.connection.prepare('SELECT (SELECT COUNT(*) FROM device_access WHERE credential_id=?)+(SELECT COUNT(*) FROM branch_ilos WHERE credential_id=?) count').get(id,id) as { count: number }).count;
    if (count) throw new ConflictException('Unassign this credential from its devices before deleting.');
    this.db.connection.prepare('DELETE FROM access_credentials WHERE id=?').run(id);
    this.audit(actor, 'credential.deleted', id);
    return { success: true };
  }

  launch(id: string, actor: string) {
    const device = this.db.connection
      .prepare('SELECT d.name,d.device_type,d.management_ip,COALESCE(a.port,2121) port,a.credential_id FROM devices d LEFT JOIN device_access a ON a.device_id=d.id WHERE d.id=?')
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
             COALESCE(i.esxi_version,'') AS esxi_version,COALESCE(i.server_model,'') AS server_model,
             i.credential_id,c.name AS credential_name
      FROM branches b
      LEFT JOIN branch_ilos i ON i.branch_id=b.id
      LEFT JOIN access_credentials c ON c.id=i.credential_id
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
      if (parts.length !== 4 || !parts.every(part => /^\\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)) {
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

  launchRemoteDesktop(id: string, actor: string) {
    const device = this.db.connection.prepare(`
      SELECT d.id,d.name,d.device_type,d.management_ip,COALESCE(a.port,3389) AS port,a.credential_id
      FROM devices d LEFT JOIN device_access a ON a.device_id=d.id WHERE d.id=?
    `).get(id) as any;
    if (!device) throw new NotFoundException('Device not found.');
    if (!['checkout','client','server'].includes(device.device_type)) {
      throw new BadRequestException('Remote Desktop is available only for Checkout, Client and Server devices.');
    }
    const ip = String(device.management_ip ?? '').trim();
    const parts = ip.split('.');
    if (parts.length !== 4 || !parts.every(part => /^\\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)) {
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

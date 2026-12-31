import { BadGatewayException, BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, createSign, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIPv4 } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseService } from '../database/database.service';
import { openSecret, sealSecret } from '../cameras/camera-crypto';
import { RdpGatewayService } from './rdp-gateway.service';
import { writeRemoteDiagnostic, type RemoteDiagnosticInput } from './remote-diagnostics';

type Input = Record<string, unknown>;

export function remoteDeviceAllowedPorts(targetType: 'ilo' | 'device', configuredPort: number): number[] {
  const ports = new Set([configuredPort, 80, 443]);
  // HPE iLO serves the HTML5 Integrated Remote Console on 17990 and
  // uses 17988 for Virtual Media. These ports are only enabled for iLO sessions.
  if (targetType === 'ilo') {
    ports.add(17990);
    ports.add(17988);
  } else {
    // Hikvision plug-in-free live view uses device-side WebSocket ports.
    ports.add(7681);
    ports.add(7682);
  }
  return [...ports].filter(port => Number.isInteger(port) && port >= 1 && port <= 65535);
}

export function isAllowedRemoteDeviceUrl(
  url: URL,
  ip: string,
  configuredPort: number,
  additionalPorts: readonly number[] = [],
) {
  const protocolOk = ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol);
  const port = Number(url.port || (url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80));
  const allowedPorts = new Set([configuredPort, 80, 443, ...additionalPorts]);
  return protocolOk && url.hostname === ip && !url.username && !url.password &&
    Number.isInteger(port) && port >= 1 && port <= 65535 && allowedPorts.has(port);
}

function remoteErrorCode(error: unknown): string {
  return String((error as NodeJS.ErrnoException | undefined)?.code ?? '');
}

export function isRemoteCertificateError(error: unknown): boolean {
  const code = remoteErrorCode(error);
  const message = error instanceof Error ? error.message : String(error ?? '');
  return [
    'DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY','ERR_TLS_CERT_ALTNAME_INVALID','CERT_HAS_EXPIRED',
    'ERR_CERT_AUTHORITY_INVALID','ERR_TLS_CERT_ALTNAME_CHECK_FAILED'
  ].includes(code) || /self.signed certificate|unable to verify|certificate has expired|certificate is not trusted|altname/i.test(message);
}

export function isRemoteProtocolError(error: unknown): boolean {
  const code = remoteErrorCode(error);
  const message = error instanceof Error ? error.message : String(error ?? '');
  return [
    'ECONNRESET','ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','ETIMEDOUT','EPROTO',
    'ERR_SSL_WRONG_VERSION_NUMBER','ERR_SSL_PACKET_LENGTH_TOO_LONG','ERR_SSL_UNSUPPORTED_PROTOCOL'
  ].includes(code) || /socket hang up|wrong version number|unexpected eof|ssl routines/i.test(message);
}

export function remoteDeviceOrigin(secure: boolean, ip: string, port: number) {
  const scheme = secure ? 'https' : 'http';
  const defaultPort = secure ? 443 : 80;
  return `${scheme}://${ip}${port === defaultPort ? '' : ':' + port}`;
}

function isRemoteLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true;
  const octets = host.split('.');
  return octets.length === 4 && octets[0] === '127' &&
    octets.every(octet => /^\d{1,3}$/.test(octet) && Number(octet) <= 255);
}

/**
 * Management firmware sometimes emits loopback URLs because it assumes the
 * browser is running on the device itself. In a proxied session, those URLs
 * must point back to the registered device, never the operator workstation.
 */
export function normalizeRemoteDeviceUrl(url: URL, deviceIp: string, rewriteLoopback = true): URL {
  if (!rewriteLoopback || !isIPv4(deviceIp) || !isRemoteLoopbackHost(url.hostname)) return url;
  const normalized = new URL(url.href);
  normalized.hostname = deviceIp;
  return normalized;
}

/** Rewrites literal loopback origins in textual firmware assets (JS/JSON/XML/CSS/HTML). */
export function rewriteRemoteLoopbackReferences(content: string, deviceIp: string, rewriteLoopback = true): string {
  if (!rewriteLoopback || !isIPv4(deviceIp)) return content;
  return content.replace(
    /((?:https?|wss?):\\?\/\\?\/|\\?\/\\?\/)(localhost\.?|127(?:\.\d{1,3}){3}|\[?::1\]?)(?=[:/\\?#"'<>\\s]|$)/gi,
    (match, prefix: string, hostname: string) => isRemoteLoopbackHost(hostname) ? prefix + deviceIp : match,
  );
}

@Injectable()
export class DeviceAccessService {
  constructor(private readonly db: DatabaseService, private readonly rdpGateway: RdpGatewayService) {}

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


  startRemoteSession(targetType: 'ilo' | 'device', targetId: string, actor: string) {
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
    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const sessionId = randomUUID();
    const expiresAt = Math.floor(Date.now()/1000) + 20*60;
    this.db.connection.prepare(`
      INSERT INTO device_remote_sessions(id,token_hash,actor_user_id,target_type,target_id,upstream_ip,upstream_port,upstream_secure,
        allow_invalid_tls,credential_id,cookies_json,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?, '{}',?)
    `).run(sessionId,tokenHash,actor,targetType,targetId,ip,target.port,target.secure?1:0,0,target.credential_id,expiresAt);
    this.audit(actor,'remote.session_started',targetId,{targetType,ip,port:target.port,preferredProtocol:target.secure?'https':'http',protocolDetection:'automatic'});
    writeRemoteDiagnostic(this.db.connection,sessionId,{
      source:'system',event:'session.started',severity:'info',method:'GET',
      targetUrl:remoteDeviceOrigin(Boolean(target.secure),ip,Number(target.port)),
      details:{configuredPort:Number(target.port),protocol:target.secure?'https':'http'}
    });
    return {
      token,
      diagnosticId:sessionId,
      url:'/api/v1/device-access/remote/content?session='+encodeURIComponent(token)+'&path=%2F',
      deviceName:target.name,
      expiresAt:new Date(expiresAt*1000).toISOString(),
    };
  }


  recordRemoteDiagnostic(diagnosticId: string, actor: string, input: RemoteDiagnosticInput) {
    if (!/^[0-9a-f-]{36}$/i.test(diagnosticId)) throw new NotFoundException('Remote diagnostic session not found.');
    const session=this.db.connection.prepare('SELECT id,actor_user_id,expires_at FROM device_remote_sessions WHERE id=?').get(diagnosticId) as any;
    if (!session || session.actor_user_id!==actor || Number(session.expires_at)<Math.floor(Date.now()/1000)-3600) {
      throw new NotFoundException('Remote diagnostic session not found or expired.');
    }
    const recent=this.db.connection.prepare('SELECT COUNT(*) AS total FROM device_remote_diagnostics WHERE session_id=? AND created_at>=?').get(diagnosticId,Date.now()-60_000) as {total:number};
    if(Number(recent.total)>=180)return {recorded:false,rateLimited:true};
    writeRemoteDiagnostic(this.db.connection,diagnosticId,{...input,source:input.source==='ui'?'ui':'browser'});
    return {recorded:true};
  }

  remoteDiagnosticReport(diagnosticId: string, actor: string) {
    if (!/^[0-9a-f-]{36}$/i.test(diagnosticId)) throw new NotFoundException('Remote diagnostic session not found.');
    const session=this.db.connection.prepare('SELECT id,target_type,target_id,upstream_ip,upstream_port,upstream_secure,created_at,actor_user_id FROM device_remote_sessions WHERE id=?').get(diagnosticId) as any;
    if (!session || session.actor_user_id!==actor) throw new NotFoundException('Remote diagnostic session not found.');
    const rows=this.db.connection.prepare('SELECT created_at,source,event_type,severity,method,requested_url,target_url,protocol,hostname,port,status_code,error_code,error_message,details_json FROM device_remote_diagnostics WHERE session_id=? ORDER BY created_at ASC LIMIT 500').all(diagnosticId) as any[];
    return {
      reportVersion:1,
      generatedAt:new Date().toISOString(),
      diagnosticId,
      target:{
        type:session.target_type,
        id:session.target_id,
        ip:session.upstream_ip,
        configuredPort:Number(session.upstream_port),
        preferredProtocol:Number(session.upstream_secure)?'https':'http',
      },
      sessionCreatedAt:session.created_at,
      events:rows.map(row=>({
        timestamp:new Date(Number(row.created_at)).toISOString(),
        source:row.source,event:row.event_type,severity:row.severity,
        method:row.method,requestedUrl:row.requested_url,targetUrl:row.target_url,
        protocol:row.protocol,hostname:row.hostname,port:row.port,
        statusCode:row.status_code,errorCode:row.error_code,errorMessage:row.error_message,
        details:JSON.parse(String(row.details_json||'{}')),
      })),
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
    if (typeof requestedPath !== 'string' || requestedPath.length > 8192 || requestedPath.includes('\0') || requestedPath.startsWith('//')) {
      throw new BadRequestException('Invalid remote resource path.');
    }
    const normalizedMethod = method.toUpperCase();
    if (!['GET','HEAD','POST','PUT','PATCH','DELETE'].includes(normalizedMethod)) throw new BadRequestException('Unsupported remote request method.');

    const tokenHash=createHash('sha256').update(token).digest('hex');
    const session=this.db.connection.prepare(`
      SELECT s.*,c.username,c.domain,c.password_ciphertext,c.password_iv,c.password_tag
      FROM device_remote_sessions s JOIN access_credentials c ON c.id=s.credential_id
      WHERE s.token_hash=? AND s.expires_at>?
    `).get(tokenHash,Math.floor(Date.now()/1000)) as any;
    if (!session) throw new NotFoundException('Remote session is missing or expired. Reopen the device from the inventory.');

    const diagnose=(event:string,severity:'info'|'warning'|'error',data:RemoteDiagnosticInput={})=>{
      try{writeRemoteDiagnostic(this.db.connection,session.id,{source:'proxy',event,severity,...data})}catch{/* diagnostics must never break device access */}
    };
    const secure=Boolean(session.upstream_secure);
    const additionalPorts=remoteDeviceAllowedPorts(session.target_type,Number(session.upstream_port)).filter(port=>![80,443,Number(session.upstream_port)].includes(port));
    const base=remoteDeviceOrigin(secure,session.upstream_ip,Number(session.upstream_port));
    let upstreamUrl: URL;
    try {
      upstreamUrl = normalizeRemoteDeviceUrl(new URL(requestedPath,base+'/'),String(session.upstream_ip),session.target_type==='ilo');
    } catch {
      throw new BadRequestException('The remote resource URL is invalid.');
    }
    if (!isAllowedRemoteDeviceUrl(upstreamUrl,String(session.upstream_ip),Number(session.upstream_port),additionalPorts) || !['http:','https:'].includes(upstreamUrl.protocol)) {
      diagnose('destination.blocked','error',{method:normalizedMethod,url:requestedPath,targetUrl:upstreamUrl.href,message:'Destination rejected by the remote proxy allowlist.'});
      throw new BadRequestException('Remote links may only address the selected management device on its HTTP/HTTPS ports.');
    }
    diagnose('request.started','info',{method:normalizedMethod,url:requestedPath,targetUrl:upstreamUrl.href,details:{configuredPort:Number(session.upstream_port),protocol:upstreamUrl.protocol}});
    let upstreamPort = Number(upstreamUrl.port || (upstreamUrl.protocol === 'https:' ? 443 : 80));
    const resourcePath=upstreamUrl.pathname+upstreamUrl.search;
    let upstreamOrigin=upstreamUrl.origin;
    const password=openSecret({ciphertext:session.password_ciphertext,iv:session.password_iv,tag:session.password_tag});
    const cookies=JSON.parse(String(session.cookies_json||'{}')) as Record<string,string>;
    const cookieHeader=Object.entries(cookies).map(([key,value])=>key+'='+value).join('; ');

    // Keep browser-origin and device-origin security separate. The browser only
    // sees HyperFamily URLs; the upstream device receives its own Origin/Referer.
    const allowedHeaders=[
      'accept','accept-language','content-type','user-agent','range','if-none-match','if-modified-since',
      'if-match','if-unmodified-since','x-requested-with','x-csrftoken','x-csrf-token','x-xsrf-token',
      'x-request-verification-token','x-request-id','x-auth-token'
    ];
    const headers:Record<string,string>={'accept-encoding':'identity'};
    for(const key of allowedHeaders){const value=incomingHeaders[key];if(value)headers[key]=value;}
    if(cookieHeader)headers.cookie=cookieHeader;

    const persistDetectedTransport=(url:URL,allowInvalidTls:boolean)=>{
      upstreamUrl=url;
      upstreamPort=Number(url.port||(url.protocol==='https:'?443:80));
      upstreamOrigin=url.origin;
      session.upstream_secure=url.protocol==='https:'?1:0;
      session.upstream_port=upstreamPort;
      session.allow_invalid_tls=allowInvalidTls?1:0;
      this.db.connection.prepare('UPDATE device_remote_sessions SET upstream_port=?,upstream_secure=?,allow_invalid_tls=? WHERE id=?')
        .run(upstreamPort,session.upstream_secure,session.allow_invalid_tls,session.id);
    };

    const makeRequest=(authorization?:string,requestUrl:URL=upstreamUrl,allowUntrustedCertificate=false)=>new Promise<{status:number;headers:Record<string,string|string[]|undefined>;body:Buffer}>((resolve,reject)=>{
      const isHttps=requestUrl.protocol==='https:';
      const transport=isHttps?https:http;
      const requestHeaders={
        ...headers,
        host:requestUrl.host,
        origin:requestUrl.origin,
        referer:requestUrl.origin+resourcePath,
        ...(authorization?{authorization}:{}),
      };
      const requestOptions: http.RequestOptions = {
        hostname:requestUrl.hostname,
        port:Number(requestUrl.port||(isHttps?443:80)),
        path:resourcePath,
        method:normalizedMethod,
        headers:requestHeaders,
        timeout:8_000,
        ...(isHttps?{agent:new https.Agent({rejectUnauthorized:!(Boolean(session.allow_invalid_tls)||allowUntrustedCertificate)})}:{}),
      };
      const startedAt=Date.now();
      const request=transport.request(requestOptions,(response)=>{
        const chunks:Buffer[]=[];
        response.on('data',(chunk:Buffer|string)=>chunks.push(Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk)));
        response.on('end',()=>{
          const status=response.statusCode??502;
          const contentType=String(response.headers['content-type']??'');
          const location=String(response.headers.location??'');
          if(status>=300||contentType.toLowerCase().includes('text/html')){
            const responseBody=Buffer.concat(chunks);
            diagnose(status>=400?'upstream.http_error':status>=300?'upstream.redirect':'upstream.html_response',status>=400?'error':status>=300?'warning':'info',{
              method:normalizedMethod,url:requestUrl.href,targetUrl:location?new URL(location,requestUrl).href:requestUrl.href,
              statusCode:status,details:{contentType,contentLength:responseBody.length,elapsedMs:Date.now()-startedAt}
            });
          }
          resolve({status,headers:response.headers as Record<string,string|string[]|undefined>,body:Buffer.concat(chunks)});
        });
      });
      request.on('timeout',()=>{
        const timeoutError=new Error('The management device did not respond within 8 seconds.') as NodeJS.ErrnoException;
        timeoutError.code='ETIMEDOUT';
        request.destroy(timeoutError);
      });
      request.on('error',error=>{
        const err=error as NodeJS.ErrnoException;
        diagnose('upstream.connection_error','error',{
          method:normalizedMethod,url:requestUrl.href,targetUrl:requestUrl.href,
          code:String(err.code??''),message:err.message,
          details:{elapsedMs:Date.now()-startedAt,protocol:requestUrl.protocol}
        });
        reject(error);
      });
      if(body&&body.length)request.write(body);
      request.end();
    });

    const requestCandidate=async(authorization?:string,url:URL=upstreamUrl)=>{
      try {
        return await makeRequest(authorization,url);
      } catch(error) {
        if(url.protocol==='https:'&&!Boolean(session.allow_invalid_tls)&&isRemoteCertificateError(error)){
          // Automatically retry only a certificate-validation failure. The
          // exception is session-scoped, recorded in SQLite, and never enables
          // arbitrary destinations because the target IP remains fixed.
          diagnose('upstream.tls_fallback.started','warning',{method:normalizedMethod,url:url.href,targetUrl:url.href,code:remoteErrorCode(error),message:'TLS certificate verification failed; retrying this registered device session with certificate verification disabled.',details:{protocol:url.protocol}});
          try{
            const response=await makeRequest(authorization,url,true);
            persistDetectedTransport(url,true);
            diagnose('upstream.tls_fallback.succeeded','warning',{method:normalizedMethod,url:url.href,targetUrl:url.href,code:remoteErrorCode(error),message:'The device responded after the session-scoped TLS certificate verification fallback.',details:{protocol:url.protocol,allowInvalidTls:true}});
            return response;
          }catch(fallbackError){
            const fallback=fallbackError as NodeJS.ErrnoException;
            diagnose('upstream.tls_fallback.failed','error',{method:normalizedMethod,url:url.href,targetUrl:url.href,code:String(fallback.code??''),message:fallback.message,details:{protocol:url.protocol}});
            throw fallbackError;
          }
        }
        throw error;
      }
    };

    const makeAutomaticRequest=async(authorization?:string)=>{
      try {
        return await requestCandidate(authorization,upstreamUrl);
      } catch(firstError) {
        if(!['GET','HEAD'].includes(normalizedMethod)||!isRemoteProtocolError(firstError))throw firstError;
        const candidates:URL[]=[];
        const addCandidate=(protocol:'http:'|'https:',port:number)=>{
          const candidate=new URL(upstreamUrl.href);
          candidate.protocol=protocol;
          candidate.port=String(port);
          if(candidate.href!==upstreamUrl.href&&!candidates.some(item=>item.href===candidate.href))candidates.push(candidate);
        };
        addCandidate(upstreamUrl.protocol==='https:'?'http:':'https:',upstreamPort);
        if(upstreamPort!==443)addCandidate('https:',443);
        if(upstreamPort!==80)addCandidate('http:',80);
        let lastError:unknown=firstError;
        for(const candidate of candidates){
          try {
            const response=await requestCandidate(authorization,candidate);
            persistDetectedTransport(candidate,Boolean(session.allow_invalid_tls));
            return response;
          } catch(error) {
            lastError=error;
          }
        }
        const detail=lastError instanceof Error?lastError.message:'No HTTP/HTTPS endpoint responded.';
        diagnose('protocol_detection.failed','error',{method:normalizedMethod,url:upstreamUrl.href,targetUrl:upstreamUrl.href,message:detail,details:{configuredPort:Number(session.upstream_port)}});
        throw new BadGatewayException('Automatic HTTP/HTTPS detection failed for '+session.upstream_ip+'. '+detail);
      }
    };

    let upstream=await makeAutomaticRequest();
    if(upstream.status===401){
      const challengeHeader=upstream.headers['www-authenticate'];
      const challenges=Array.isArray(challengeHeader)?challengeHeader:[String(challengeHeader??'')];
      const digest=challenges.find(value=>/^Digest\s/i.test(value));
      const basic=challenges.find(value=>/^Basic\s/i.test(value));
      let authorization='';
      if(digest)authorization=this.digestAuthorization(digest.replace(/^Digest\s+/i,''),session.username,password,normalizedMethod,resourcePath);
      else if(basic)authorization='Basic '+Buffer.from(session.username+':'+password,'utf8').toString('base64');
      if(authorization)upstream=await makeAutomaticRequest(authorization);
    }

    const setCookies=upstream.headers['set-cookie'];
    if(setCookies){
      const cookieRows=Array.isArray(setCookies)?setCookies:[setCookies];
      for(const row of cookieRows){
        const pair=String(row).split(';',1)[0];
        const separator=pair.indexOf('=');
        if(separator>0)cookies[pair.slice(0,separator)]=pair.slice(separator+1);
      }
      this.db.connection.prepare('UPDATE device_remote_sessions SET cookies_json=? WHERE id=?').run(JSON.stringify(cookies),session.id);
    }

    const resultHeaders:Record<string,string|string[]>={};
    const contentType=String(upstream.headers['content-type']??'application/octet-stream');
    for(const key of ['content-type','cache-control','last-modified','etag','accept-ranges','content-range','content-disposition','expires','allow']){
      const value=upstream.headers[key];if(value)resultHeaders[key]=value;
    }
    resultHeaders['cache-control']='no-store';
    resultHeaders['x-content-type-options']='nosniff';
    resultHeaders['referrer-policy']='no-referrer';
    // The iframe is sandboxed and therefore has an opaque origin. Its resources
    // are intentionally fetched cross-origin with Origin:null and explicit CORS;
    // CORP:same-site would reject them in Chromium before CORS is considered.
    resultHeaders['cross-origin-resource-policy']='cross-origin';
    resultHeaders['x-frame-options']='SAMEORIGIN';

    const location=upstream.headers.location;
    if(location){
      const next=normalizeRemoteDeviceUrl(new URL(String(location),upstreamUrl),String(session.upstream_ip),session.target_type==='ilo');
      if(isAllowedRemoteDeviceUrl(next,String(session.upstream_ip),Number(session.upstream_port),additionalPorts)){
        diagnose('redirect.followed','info',{method:normalizedMethod,url:upstreamUrl.href,targetUrl:next.href,statusCode:upstream.status});
        resultHeaders.location=this.remoteProxyUrl(next.href,token);
      } else {
        diagnose('redirect.blocked','error',{method:normalizedMethod,url:upstreamUrl.href,targetUrl:next.href,statusCode:upstream.status,message:'Redirect target is outside the registered device allowlist.'});
        return {status:502,headers:resultHeaders,body:Buffer.from('The management device redirected to another host or a non-approved protocol. Only links on the registered device IP can be opened in this session.','utf8')};
      }
    }

    let responseBody=upstream.body;
    const textualResponse=/^text\//i.test(contentType)||/(?:javascript|ecmascript|json|xml|svg\+xml|manifest)/i.test(contentType);
    if(textualResponse){
      responseBody=Buffer.from(rewriteRemoteLoopbackReferences(responseBody.toString('utf8'),String(session.upstream_ip),session.target_type==='ilo'),'utf8');
    }
    if(contentType.toLowerCase().includes('text/html')){
      let html=responseBody.toString('utf8');
      html=html.replace(/<base\b[^>]*>/gi,'');
      const proxyAttribute=(value:string)=>{
        const raw=value.trim();
        if(!raw||raw.startsWith('#')||/^(data:|blob:|javascript:|mailto:|tel:)/i.test(raw))return value;
        try{
          const resolved=normalizeRemoteDeviceUrl(new URL(raw,upstreamUrl),String(session.upstream_ip),session.target_type==='ilo');
          if(!isAllowedRemoteDeviceUrl(resolved,String(session.upstream_ip),Number(session.upstream_port),additionalPorts))return value;
          return this.remoteProxyUrl(resolved.href,token);
        }catch{return value;}
      };
      html=html.replace(/(\b(?:href|src|action|poster|data-src|data-href)\s*=\s*)(["'])(.*?)\2/gi,(_all,prefix,quote,value)=>prefix+quote+proxyAttribute(value)+quote);
      // Sandboxed frames cannot open popups. Keep device navigation inside this proxy iframe.
      html=html.replace(/(\btarget\s*=\s*)(["'])_blank\2/gi,(_all,prefix)=>prefix+'"_self"');
      const loginConfig=JSON.stringify({
        base:upstreamOrigin,
        path:upstreamUrl.pathname,
        ip:String(session.upstream_ip),
        ports:remoteDeviceAllowedPorts(session.target_type,Number(session.upstream_port)),
        username:session.username,
        password,
        domain:session.domain??'',
        token,
        diagnosticId:session.id,
        rewriteLoopback:session.target_type==='ilo',
      }).replace(/</g,'\\u003c');
      const injected=`<script>(function(){
        const c=${loginConfig};
        const report=(event,severity,fields={})=>{try{window.parent.postMessage({type:'HF_REMOTE_DIAGNOSTIC',diagnosticId:c.diagnosticId,event:{source:'browser',event,severity,...fields}},'*')}catch(e){}};
        const describeUrl=value=>{try{const u=new URL(String(value),c.base+c.path);const nested=u.searchParams.get('path');return nested&&/^https?:\\/\\//i.test(nested)?nested:u.href}catch(e){return String(value).slice(0,800)}};
        const reportDocumentState=phase=>{try{const root=document.documentElement;const body=document.body;const metas=[...document.querySelectorAll('meta[http-equiv]')].filter(node=>String(node.httpEquiv).toLowerCase()==='refresh').length;report('document.lifecycle','info',{url:location.href,targetUrl:describeUrl(c.base+c.path),details:{phase,documentTitle:String(document.title||'').slice(0,160),readyState:document.readyState,domElementCount:root?root.getElementsByTagName('*').length:0,bodyTextLength:body?String(body.textContent||'').length:0,bodyHtmlLength:body?String(body.innerHTML||'').length:0,scriptCount:document.scripts.length,linkCount:document.querySelectorAll('link').length,formCount:document.forms.length,imageCount:document.images.length,frameCount:document.querySelectorAll('iframe,frame').length,metaRefreshCount:metas}})}catch(e){report('document.lifecycle.error','warning',{message:String(e&&e.message||e)})}};
        window.addEventListener('error',event=>report('javascript.error','error',{url:event.filename||'',targetUrl:event.filename||'',message:event.message||'Script error',details:{line:event.lineno||0,column:event.colno||0,sourceFile:event.filename||'',errorName:String(event.error&&event.error.name||'')}}));
        const resourceElementUrl=element=>element&&(element.currentSrc||element.src||element.href||element.data||element.action||'');
        document.addEventListener('error',event=>{
          const element=event.target;
          if(!element||element===window)return;
          const raw=resourceElementUrl(element);
          if(raw)report('resource.load_error','error',{url:raw,targetUrl:describeUrl(raw),code:'RESOURCE_LOAD_ERROR',message:'Failed to load '+String(element.tagName||'resource'),details:{tagName:String(element.tagName||'').toLowerCase(),resourceType:String(element.as||element.type||element.tagName||'').toLowerCase(),result:'error'}});
        },true);
        document.addEventListener('load',event=>{
          const element=event.target;
          if(!element||element===window||element===document)return;
          const raw=resourceElementUrl(element);
          if(raw)report('resource.load_success','info',{url:raw,targetUrl:describeUrl(raw),details:{tagName:String(element.tagName||'').toLowerCase(),resourceType:String(element.as||element.type||element.tagName||'').toLowerCase(),result:'load_event'}});
        },true);
        window.addEventListener('securitypolicyviolation',event=>{
          const blocked=String(event.blockedURI||'');
          report('csp.violation','error',{
            url:blocked,targetUrl:describeUrl(blocked),code:'CSP_VIOLATION',
            message:String(event.violatedDirective||'Content Security Policy blocked a resource'),
            details:{line:event.lineNumber||0,column:event.columnNumber||0,sourceFile:event.sourceFile||''}
          });
        });
        window.addEventListener('unhandledrejection',event=>report('javascript.unhandled_rejection','error',{message:String(event.reason&&event.reason.message||event.reason||'Unhandled promise rejection')}));
        report('browser.document_script_started','info',{targetUrl:c.base,details:{readyState:document.readyState}});
        reportDocumentState('instrumentation-start');
        document.addEventListener('readystatechange',()=>reportDocumentState('readystatechange'));
        document.addEventListener('DOMContentLoaded',()=>reportDocumentState('DOMContentLoaded'),{once:true});
        window.addEventListener('load',()=>reportDocumentState('window.load'),{once:true});
        window.addEventListener('pageshow',event=>reportDocumentState(event.persisted?'pageshow.persisted':'pageshow'));
        window.addEventListener('pagehide',event=>report('document.pagehide','info',{url:location.href,targetUrl:describeUrl(c.base+c.path),details:{persisted:Boolean(event.persisted),readyState:document.readyState}}));
        window.addEventListener('beforeunload',()=>report('document.beforeunload','warning',{url:location.href,targetUrl:describeUrl(c.base+c.path),details:{readyState:document.readyState}}));
        window.addEventListener('hashchange',event=>report('navigation.hashchange','info',{url:event.newURL||location.href,targetUrl:describeUrl(event.newURL||location.href),details:{navigationType:'hashchange'}}));
        window.addEventListener('popstate',()=>report('navigation.popstate','info',{url:location.href,targetUrl:describeUrl(location.href),details:{navigationType:'popstate'}}));
        setTimeout(()=>reportDocumentState('after-2s'),2000);
        setTimeout(()=>reportDocumentState('after-8s'),8000);
        let resourceTraceCount=0;
        let resourceTraceLimitReported=false;
        const resourceTraceKeys=new Set();
        const traceResource=entry=>{
          try{
            const key=String(entry.name)+'|'+String(entry.initiatorType)+'|'+Math.round(entry.startTime);
            if(resourceTraceKeys.has(key))return;
            resourceTraceKeys.add(key);
            if(resourceTraceCount>=80){
              if(!resourceTraceLimitReported){resourceTraceLimitReported=true;report('resource.trace_limit','warning',{message:'Resource timing capture reached its 80-entry limit.'})}
              return;
            }
            resourceTraceCount++;
            report('resource.timing','info',{url:String(entry.name),targetUrl:describeUrl(entry.name),details:{
              resourceType:String(entry.initiatorType||'other'),initiatorType:String(entry.initiatorType||'other'),
              startTimeMs:Math.round(entry.startTime||0),durationMs:Math.round(entry.duration||0),
              responseEndMs:Math.round(entry.responseEnd||0),transferSize:Number(entry.transferSize||0),
              encodedBodySize:Number(entry.encodedBodySize||0),decodedBodySize:Number(entry.decodedBodySize||0),
              result:'timing_available'
            }});
          }catch(e){}
        };
        try{
          const resourceObserver=new PerformanceObserver(list=>list.getEntries().forEach(traceResource));
          resourceObserver.observe({type:'resource',buffered:true});
        }catch(e){try{performance.getEntriesByType('resource').forEach(traceResource)}catch(ignored){}}
        const diagnosticValue=value=>{
          try{
            if(value instanceof Error)return String(value.name||'Error')+': '+String(value.message||'');
            if(typeof value==='string'||typeof value==='number'||typeof value==='boolean')return String(value);
            return Object.prototype.toString.call(value);
          }catch(e){return '[unavailable]'}
        };
        for(const method of ['error','warn']){
          try{
            const native=console[method];
            if(typeof native!=='function')continue;
            console[method]=function(...args){
              try{report(method==='error'?'console.error':'console.warning',method==='error'?'error':'warning',{
                message:args.slice(0,4).map(diagnosticValue).join(' ').slice(0,500),
                details:{consoleMethod:method,argumentCount:args.length}
              })}catch(e){}
              return native.apply(console,args);
            };
          }catch(e){}
        }
        const proxy='/api/v1/device-access/remote/content?session='+encodeURIComponent(c.token)+'&path=';
        const wsProxy='/api/v1/device-access/remote/socket?session='+encodeURIComponent(c.token)+'&path=';
        const isLoopbackHost=hostname=>{const h=String(hostname).toLowerCase().replace(/^\[/,'').replace(/\]$/,'').replace(/\.$/,'');return h==='localhost'||h.endsWith('.localhost')||h==='::1'||/^127(?:\.\d{1,3}){3}$/.test(h)};
        const isAllowed=u=>{if(c.rewriteLoopback&&isLoopbackHost(u.hostname))u.hostname=c.ip;return u.hostname===c.ip&&!u.username&&!u.password&&['http:','https:','ws:','wss:'].includes(u.protocol)&&c.ports.includes(Number(u.port||(u.protocol==='https:'||u.protocol==='wss:'?443:80)))};
        const route=v=>{try{if(typeof v!=='string'||!v||/^(data:|blob:|javascript:|mailto:|tel:)/i.test(v))return v;const u=new URL(v,c.base+c.path);if(!isAllowed(u)||!['http:','https:'].includes(u.protocol))return v;return proxy+encodeURIComponent(u.href)}catch(e){return v}};
        const routeSocket=v=>{try{const u=new URL(String(v),c.base+c.path);if(!isAllowed(u))return v;u.protocol=u.protocol==='https:'||u.protocol==='wss:'?'wss:':'ws:';const p=new URL(wsProxy,location.href);p.protocol=location.protocol==='https:'?'wss:':'ws:';p.searchParams.set('path',u.href);return p.href}catch(e){return v}};
        const reportNavigation=(type,value)=>{
          try{
            const raw=String(value||location.href);
            const routed=route(raw);
            report('navigation.attempt','info',{url:raw,targetUrl:describeUrl(raw),details:{navigationType:type,routed:routed!==raw}});
          }catch(e){}
        };
        const inspectMetaRefresh=meta=>{
          try{
            if(!meta||String(meta.httpEquiv||'').toLowerCase()!=='refresh'||meta.dataset.hfDiagnosticSeen==='1')return;
            meta.dataset.hfDiagnosticSeen='1';
            const content=String(meta.content||'');
            const match=content.match(/^\\s*(\\d+(?:\\.\\d+)?)\\s*;\\s*url\\s*=\\s*(.*?)\\s*$/i);
            if(!match)return;
            const delay=Number(match[1]);
            const raw=match[2].replace(/^['"]|['"]$/g,'').trim();
            const routed=route(raw);
            report('navigation.meta_refresh','warning',{url:raw,targetUrl:describeUrl(raw),details:{navigationType:'meta-refresh',delaySeconds:delay,routed:routed!==raw}});
            if(routed!==raw)meta.setAttribute('content',match[1]+'; url='+routed);
          }catch(e){}
        };
        const scanMetaRefresh=()=>document.querySelectorAll('meta[http-equiv]').forEach(inspectMetaRefresh);
        try{
          const originalPushState=history.pushState.bind(history);
          const originalReplaceState=history.replaceState.bind(history);
          history.pushState=function(state,title,url){if(url!=null)reportNavigation('history.pushState',url);return originalPushState(state,title,url)};
          history.replaceState=function(state,title,url){if(url!=null)reportNavigation('history.replaceState',url);return originalReplaceState(state,title,url)};
        }catch(e){}
        try{
          scanMetaRefresh();
          const metaObserver=new MutationObserver(records=>records.forEach(record=>{
            if(record.type==='attributes'&&record.target instanceof HTMLMetaElement)inspectMetaRefresh(record.target);
            for(const node of record.addedNodes||[]){
              if(node instanceof HTMLMetaElement)inspectMetaRefresh(node);
              if(node instanceof Element)node.querySelectorAll('meta[http-equiv]').forEach(inspectMetaRefresh);
            }
          }));
          if(document.documentElement)metaObserver.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['content','http-equiv']});
        }catch(e){}
        try{
          const f=window.fetch.bind(window);
          window.fetch=(input,init)=>{
            const raw=input instanceof Request?input.url:String(input);
            const routed=route(raw);
            const actual=input instanceof Request?(routed===raw?input:new Request(routed,input)):routed;
            const started=Date.now();
            return f(actual,{...(init||{}),credentials:'include'}).then(response=>{
              if(!response.ok)report('fetch.http_error','error',{method:(init&&init.method)||'GET',url:raw,targetUrl:describeUrl(raw),statusCode:response.status,details:{elapsedMs:Date.now()-started,result:'http_error'}});
              else report('fetch.response','info',{method:(init&&init.method)||'GET',url:raw,targetUrl:describeUrl(raw),statusCode:response.status,details:{elapsedMs:Date.now()-started,result:'response_received'}});
              return response;
            },error=>{
              report('fetch.network_error','error',{method:(init&&init.method)||'GET',url:raw,targetUrl:routed,code:String(error&&error.name||'FETCH_ERROR'),message:String(error&&error.message||error)});
              throw error;
            });
          };
          const xo=XMLHttpRequest.prototype.open;
          XMLHttpRequest.prototype.open=function(m,u,...rest){
            const raw=String(u),routed=route(raw),xhr=this,started=Date.now();
            this.addEventListener('loadend',()=>{
              if(xhr.status===0||xhr.status>=400)report('xhr.http_or_network_error','error',{method:String(m),url:raw,targetUrl:describeUrl(raw),statusCode:xhr.status,details:{elapsedMs:Date.now()-started,readyState:xhr.readyState,result:'error'}});
              else report('xhr.response','info',{method:String(m),url:raw,targetUrl:describeUrl(raw),statusCode:xhr.status,details:{elapsedMs:Date.now()-started,readyState:xhr.readyState,result:'response_received'}});
            },{once:true});
            return xo.call(this,m,routed,...rest);
          };
          const NativeWebSocket=window.WebSocket;
          const RoutedWebSocket=function(url,protocols){
            const raw=String(url),routed=routeSocket(raw);
            const fields={method:'WEBSOCKET',url:raw,targetUrl:routed};
            report('websocket.connecting','info',fields);
            const socket=protocols===undefined?new NativeWebSocket(routed):new NativeWebSocket(routed,protocols);
            socket.addEventListener('open',()=>report('websocket.open','info',fields),{once:true});
            socket.addEventListener('error',()=>report('websocket.error','error',fields));
            socket.addEventListener('close',event=>{
              if(event.code!==1000)report('websocket.closed_abnormally','warning',{...fields,details:{closeCode:event.code,closeReason:String(event.reason||'').slice(0,150)}});
            },{once:true});
            return socket;
          };
          RoutedWebSocket.prototype=NativeWebSocket.prototype;
          Object.setPrototypeOf(RoutedWebSocket,NativeWebSocket);
          window.WebSocket=RoutedWebSocket;
          const nativeOpen=window.open.bind(window);
          window.open=(u,target,features)=>{reportNavigation('window.open',u);const routed=route(String(u));if(routed!==String(u)){window.location.href=routed;return null}return nativeOpen(u,target,features)};
          document.addEventListener('click',event=>{const target=event.target;const anchor=target instanceof Element?target.closest('a[href]'):null;if(!anchor)return;const current=anchor.href;const routed=route(current);reportNavigation('anchor.click',current);if(routed!==current){event.preventDefault();event.stopImmediatePropagation();window.location.href=routed}},true);
          document.addEventListener('submit',event=>{const form=event.target;if(form instanceof HTMLFormElement){const current=form.action;const routed=route(current);reportNavigation('form.submit',current);if(routed!==current)form.action=routed}},true);
          const nativeSetAttribute=Element.prototype.setAttribute;
          Element.prototype.setAttribute=function(name,value){const key=String(name).toLowerCase();if(['href','src','action','poster','data-src','data-href'].includes(key))return nativeSetAttribute.call(this,name,route(String(value)));return nativeSetAttribute.call(this,name,value)};
          const memoryStorage=()=>{const values=new Map();return {get length(){return values.size},key:i=>Array.from(values.keys())[i]??null,getItem:k=>values.has(String(k))?values.get(String(k)):null,setItem:(k,v)=>values.set(String(k),String(v)),removeItem:k=>values.delete(String(k)),clear:()=>values.clear()}};
          try{Object.defineProperty(window,'localStorage',{configurable:true,value:memoryStorage()})}catch(e){}
          try{Object.defineProperty(window,'sessionStorage',{configurable:true,value:memoryStorage()})}catch(e){}
        }catch(e){}
        let attempts=0;
        function setValue(el,value){const proto=el instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype;const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;if(setter)setter.call(el,value);else el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))}
        function login(){if(window.__HF_LOGIN_SUBMITTED)return;const fields=[...document.querySelectorAll('input[type="password"]')].filter(el=>el.offsetParent!==null&&!el.disabled);if(!fields.length)return;const pass=fields[0];const form=pass.closest('form');if(!form)return;const inputs=[...form.querySelectorAll('input:not([type]),input[type="text"],input[type="email"],input[autocomplete="username"]')].filter(el=>el.offsetParent!==null&&!el.disabled);const user=inputs.find(el=>/user|login|account|name/i.test((el.name||'')+' '+(el.id||'')+' '+(el.autocomplete||'')))||inputs[0];if(!user)return;setValue(user,c.domain?c.domain+'\\\\'+c.username:c.username);setValue(pass,c.password);window.__HF_LOGIN_SUBMITTED=true;const submit=form.querySelector('button[type="submit"],input[type="submit"],button:not([type])');try{if(form.requestSubmit)form.requestSubmit(submit||undefined);else if(submit)submit.click();else form.submit()}catch(e){window.__HF_LOGIN_SUBMITTED=false}}
        const observer=new MutationObserver(login);observer.observe(document.documentElement,{childList:true,subtree:true});let ticks=0;const timer=setInterval(()=>{login();ticks++;if(window.__HF_LOGIN_SUBMITTED||ticks>20){clearInterval(timer);observer.disconnect()}},500);document.addEventListener('DOMContentLoaded',login);
      })();</script>`;
      if(/<head[^>]*>/i.test(html))html=html.replace(/<head[^>]*>/i,match=>match+injected);else html=injected+html;
      responseBody=Buffer.from(html,'utf8');
    } else if(contentType.toLowerCase().includes('text/css')){
      const css=responseBody.toString('utf8').replace(/url\((['"]?)(.*?)\1\)/gi,(_all,quote,value)=>{
        try{
          if(String(value).trim().startsWith('data:'))return 'url('+quote+value+quote+')';
          const u=new URL(String(value),upstreamUrl);
          const normalized=normalizeRemoteDeviceUrl(u,String(session.upstream_ip),session.target_type==='ilo');
          return isAllowedRemoteDeviceUrl(normalized,String(session.upstream_ip),Number(session.upstream_port),additionalPorts)
            ? 'url('+quote+this.remoteProxyUrl(normalized.href,token)+quote+')'
            : 'url('+quote+value+quote+')';
        }catch{return 'url('+quote+value+quote+')'}
      });
      responseBody=Buffer.from(css,'utf8');
    }
    resultHeaders['content-length']=String(responseBody.length);
    return {status:upstream.status,headers:resultHeaders,body:responseBody};
  }

  startRdpSession(deviceId: string, actor: string) {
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
      throw new BadRequestException('Browser RDP is available only for Checkout, Client and Server devices.');
    }
    const ip = String(device.management_ip ?? '').trim();
    if (!isIPv4(ip)) throw new BadRequestException('The device must have a valid IPv4 management address for RDP.');
    const port = Number(device.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BadRequestException('The RDP port is invalid.');
    if (!device.credential_id || !device.password_ciphertext) {
      throw new BadRequestException('Assign a Windows credential to this device in Credential Manager before connecting.');
    }
    const username = String(device.username ?? '').trim();
    if (!username) throw new BadRequestException('The assigned Windows credential must contain a username.');
    const password = openSecret({ciphertext:device.password_ciphertext,iv:device.password_iv,tag:device.password_tag});
    if (!password) throw new BadRequestException('The assigned Windows credential has no password stored.');

    let ticket: {authToken:string;expiresAt:string};
    try {
      ticket = this.rdpGateway.createTicket({userId:actor,deviceId,host:ip,port});
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'An RDP session ticket could not be created.');
    }
    this.audit(actor,'rdp.session_ticket_issued',deviceId,{ip,port,expiresAt:ticket.expiresAt});
    // Browser WASM performs CredSSP/NLA, so it needs the account material in memory.
    // It is returned only in this no-store response and never enters a URL, audit record or local storage.
    return {
      deviceName:String(device.name),
      host:ip,
      port,
      username,
      domain:String(device.domain ?? ''),
      password,
      authToken:ticket.authToken,
      proxyPath:'/api/v1/device-access/rdp/socket',
      expiresAt:ticket.expiresAt,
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

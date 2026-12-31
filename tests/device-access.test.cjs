'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const http = require('node:http');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-device-access-'));
process.env.HYPERFAMILY_DATABASE_PATH = path.join(directory, 'device-access.sqlite');
process.env.HYPERFAMILY_MIGRATIONS_DIR = path.join(__dirname, '..', 'backend', 'db', 'migrations');

const { DatabaseService } = require('../backend-dist/database/database.service.js');
const { DeviceAccessService, remoteDeviceOrigin, remoteDeviceAllowedPorts, normalizeRemoteDeviceUrl, rewriteRemoteLoopbackReferences, isAllowedRemoteDeviceUrl, isRemoteCertificateError, isRemoteProtocolError } = require('../backend-dist/device-access/device-access.service.js');
const { RdpGatewayService, parseRdcRequest, buildRdcResponse, buildRdcError, authorizeRdpUpgrade } = require('../backend-dist/device-access/rdp-gateway.service.js');

let db;
let service;
let rdpGateway;
const actor = '00000000-0000-4000-8000-000000000101';
const branchId = '33333333-3333-4333-8333-333333333333';
const launcherRoot = path.join(directory, 'launcher');
const privateDirectory = path.join(launcherRoot, 'private');
const configDirectory = path.join(launcherRoot, 'config');
const privateKeyPath = path.join(privateDirectory, 'launcher-private-key.pem');
const publicKeyPath = path.join(launcherRoot, 'launcher-public-key.pem');
const installedMarkerPath = path.join(launcherRoot, 'launcher-installed.json');
const launcherExecutablePath = path.join(directory, 'HyperFamily.Launcher.exe');
const winboxPath = path.join(directory, 'winbox64.exe');
const teamviewerPath = path.join(directory, 'TeamViewer.exe');
let publicKeyPem;

function validPe() {
  const bytes = Buffer.alloc(512);
  bytes.write('MZ', 0, 'ascii');
  bytes.writeUInt32LE(0x80, 0x3c);
  bytes.write('PE\u0000\u0000', 0x80, 'binary');
  return bytes;
}

function verifyLaunchUri(uri) {
  const target = new URL(uri);
  assert.equal(target.protocol, 'hyperfamily-launcher:');
  assert.equal(target.hostname, 'launch');
  const ticket = target.searchParams.get('ticket');
  const signature = target.searchParams.get('signature');
  assert.ok(ticket);
  assert.ok(signature);
  const valid = crypto.verify(
    'RSA-SHA256',
    Buffer.from(ticket, 'utf8'),
    publicKeyPem,
    Buffer.from(signature, 'base64url')
  );
  assert.equal(valid, true);
  return JSON.parse(Buffer.from(ticket, 'base64url').toString('utf8'));
}

test.before(() => {
  db = new DatabaseService();
  db.onModuleInit();
  rdpGateway = new RdpGatewayService({});
  service = new DeviceAccessService(db, rdpGateway);
  db.connection.prepare('INSERT INTO app_users(id,username,password_hash) VALUES(?,?,?)')
    .run(actor, 'device-access-test', 'unused');
  db.connection.prepare('INSERT INTO branches(id,name) VALUES(?,?)')
    .run(branchId, 'Device Access Test');
  db.connection.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)')
    .run('router-device-access', branchId, 'router', 'Test Router', '172.18.168.1');
  db.connection.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)')
    .run('client-device-access', branchId, 'client', 'Test Client', '172.18.168.20');

  fs.mkdirSync(privateDirectory, { recursive: true });
  fs.mkdirSync(configDirectory, { recursive: true });
  const pair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  fs.writeFileSync(privateKeyPath, pair.privateKey);
  fs.writeFileSync(publicKeyPath, pair.publicKey);
  publicKeyPem = pair.publicKey;

  fs.writeFileSync(launcherExecutablePath, validPe());
  fs.writeFileSync(installedMarkerPath, JSON.stringify({
    version: 1,
    protocol: 'hyperfamily-launcher',
    executable: launcherExecutablePath
  }));
  fs.writeFileSync(winboxPath, validPe());
  fs.writeFileSync(teamviewerPath, validPe());
  fs.writeFileSync(path.join(configDirectory, 'settings.json'), JSON.stringify({
    version: 1,
    applications: {
      winbox: { path: winboxPath },
      teamviewer: { path: teamviewerPath }
    }
  }));
});

test.after(() => {
  if (db) db.onModuleDestroy();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('launcher status stays unavailable until the installer marker points to an installed launcher', () => {
  const marker = fs.readFileSync(installedMarkerPath);
  fs.unlinkSync(installedMarkerPath);
  try {
    assert.equal(service.settings().launcherReady, false);
    assert.throws(
      () => service.configureApplication('winbox'),
      /Native Launcher is not installed or registered/i
    );
    assert.throws(
      () => service.launch('router-device-access', actor),
      /Native Launcher is not installed or registered/i
    );
  } finally {
    fs.writeFileSync(installedMarkerPath, marker);
  }
});

test('native launcher settings expose configured basenames only, never local executable paths', () => {
  const settings = service.settings();
  assert.equal(settings.launcherReady, true);
  assert.equal(settings.configured, true);
  assert.equal(settings.winboxPath, 'winbox64.exe');
  assert.equal(settings.teamviewerConfigured, true);
  assert.equal(settings.teamviewerPath, 'TeamViewer.exe');
  assert.equal(JSON.stringify(settings).includes(directory), false);
});

test('Winbox launch returns a short-lived RSA-signed ticket without an executable path or password', () => {
  const result = service.launch('router-device-access', actor);
  assert.equal(result.ip, '172.18.168.1');
  assert.equal(result.port, 2121);
  const ticket = verifyLaunchUri(result.uri);
  assert.equal(ticket.version, 1);
  assert.equal(ticket.app, 'winbox');
  assert.equal(ticket.deviceId, 'router-device-access');
  assert.equal(ticket.ip, '172.18.168.1');
  assert.equal(ticket.port, 2121);
  assert.ok(Math.abs(Math.floor(Date.now() / 1000) - ticket.issuedAtUnix) <= 2);
  assert.match(ticket.nonce, /^[a-f0-9]{32}$/);
  assert.equal(result.uri.includes(winboxPath), false);
  assert.equal(result.uri.toLowerCase().includes('password'), false);
});

test('TeamViewer LAN launch uses the Client management IP and keeps the password out of the ticket', () => {
  const result = service.launchTeamViewer('client-device-access', actor);
  assert.equal(result.teamviewerIp, '172.18.168.20');
  const ticket = verifyLaunchUri(result.uri);
  assert.equal(ticket.app, 'teamviewer');
  assert.equal(ticket.deviceId, 'client-device-access');
  assert.equal(ticket.teamViewerIp, '172.18.168.20');
  assert.equal(ticket.teamViewerId, undefined);
  assert.equal(ticket.ip, undefined);
  assert.equal(ticket.port, undefined);
  assert.equal(result.uri.toLowerCase().includes('password'), false);
});

test('TeamViewer launch is restricted to Client devices', () => {
  assert.throws(
    () => service.launchTeamViewer('router-device-access', actor),
    /only for Client devices/i
  );
});

test('TeamViewer LAN launch rejects clients without a valid IPv4 management address', () => {
  db.connection.prepare('UPDATE devices SET management_ip=? WHERE id=?').run('client.example.local', 'client-device-access');
  try {
    assert.throws(
      () => service.launchTeamViewer('client-device-access', actor),
      /valid IPv4 management address/i
    );
  } finally {
    db.connection.prepare('UPDATE devices SET management_ip=? WHERE id=?').run('172.18.168.20', 'client-device-access');
  }
});

test('Winbox launch redeems assigned credentials once without placing them in the launch ticket', () => {
  const credential = service.createCredential({
    name: 'Winbox launch test',
    username: 'router-admin',
    password: 'S3cret! pass',
    domain: ''
  }, actor);
  service.saveDevice('router-device-access', 2121, credential.id, actor);
  const result = service.launch('router-device-access', actor);
  const ticket = verifyLaunchUri(result.uri);
  assert.equal(ticket.ip, '172.18.168.1');
  assert.equal(ticket.port, 2121);
  assert.match(ticket.nonce, /^[a-f0-9]{32}$/);
  assert.equal(JSON.stringify(ticket).includes('S3cret'), false);
  assert.deepEqual(service.redeemLaunchCredentials(ticket.nonce), {
    username: 'router-admin',
    domain: '',
    password: 'S3cret! pass'
  });
  assert.throws(() => service.redeemLaunchCredentials(ticket.nonce), /invalid, expired, or already used/i);
});


test('RDP launch is available for Checkout, Client and Server using one-time Windows credentials', () => {
  const credential = service.createCredential({
    name: 'RDP launch test',
    username: 'desktop-admin',
    password: 'Rdp!Secret 123',
    domain: 'GIG'
  }, actor);
  service.saveDevice('client-device-access', 3390, credential.id, actor);
  const result = service.launchRemoteDesktop('client-device-access', actor);
  assert.equal(result.ip, '172.18.168.20');
  assert.equal(result.port, 3390);
  const ticket = verifyLaunchUri(result.uri);
  assert.equal(ticket.app, 'rdp');
  assert.equal(ticket.deviceId, 'client-device-access');
  assert.equal(ticket.ip, '172.18.168.20');
  assert.equal(ticket.port, 3390);
  assert.equal(result.uri.includes('Rdp!Secret'), false);
  assert.deepEqual(service.redeemLaunchCredentials(ticket.nonce), {
    username: 'desktop-admin',
    domain: 'GIG',
    password: 'Rdp!Secret 123'
  });
  assert.throws(() => service.redeemLaunchCredentials(ticket.nonce), /invalid, expired, or already used/i);
  assert.throws(() => service.launchRemoteDesktop('router-device-access', actor), /only for Checkout, Client and Server/i);
});

test('each branch has one iLO record and credentials are returned only on explicit request', () => {
  // Reuse the branch created in test.before; inserting its fixed ID again
  // violates the primary key and makes the full test suite order-dependent.
  const credential = service.createCredential({
    name: 'iLO login test',
    username: 'ilo-admin',
    password: 'iLO!Secret 456',
    domain: ''
  }, actor);
  service.saveIlo(branchId, {
    name: 'Branch iLO',
    managementIp: '172.18.168.30',
    esxiVersion: 'VMware ESXi 8.0 U3',
    serverModel: 'HPE ProLiant DL380 Gen10',
    credentialId: credential.id
  }, actor);
  const listed = service.ilos().filter(row => row.branch_id === branchId);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, 'Branch iLO');
  assert.equal(listed[0].management_ip, '172.18.168.30');
  assert.equal(listed[0].esxi_version, 'VMware ESXi 8.0 U3');
  assert.equal(listed[0].server_model, 'HPE ProLiant DL380 Gen10');
  assert.equal(JSON.stringify(listed).includes('iLO!Secret'), false);
  assert.deepEqual(service.iloCredentials(branchId, actor), {
    username: 'ilo-admin',
    domain: '',
    password: 'iLO!Secret 456'
  });
  service.saveIlo(branchId, {
    name: 'Branch iLO Updated',
    managementIp: '172.18.168.31',
    esxiVersion: 'VMware ESXi 8.0 U3',
    serverModel: 'HPE ProLiant DL380 Gen10',
    credentialId: credential.id
  }, actor);
  assert.equal(service.ilos().filter(row => row.branch_id === branchId).length, 1);
  const updated = service.ilos().filter(row => row.branch_id === branchId);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].name, 'Branch iLO Updated');
  assert.equal(updated[0].management_ip, '172.18.168.31');
});


test('remote connection auto-detection distinguishes certificate trust errors from protocol mismatches', () => {
  assert.equal(isRemoteCertificateError(Object.assign(new Error('self signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })), true);
  assert.equal(isRemoteCertificateError(Object.assign(new Error('wrong version number'), { code: 'ERR_SSL_WRONG_VERSION_NUMBER' })), false);
  assert.equal(isRemoteProtocolError(Object.assign(new Error('wrong version number'), { code: 'ERR_SSL_WRONG_VERSION_NUMBER' })), true);
  assert.equal(isRemoteProtocolError(Object.assign(new Error('self signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })), false);
});

test('remote origin normalization omits standard HTTP and HTTPS ports', () => {
  assert.equal(remoteDeviceOrigin(false, '172.18.168.50', 80), 'http://172.18.168.50');
  assert.equal(remoteDeviceOrigin(true, '172.18.168.30', 443), 'https://172.18.168.30');
  assert.equal(remoteDeviceOrigin(true, '172.18.168.30', 8443), 'https://172.18.168.30:8443');
});

test('browser remote proxy normalizes device loopback URLs without allowing arbitrary hosts', () => {
  const deviceIp = '172.18.168.50';
  for (const source of [
    'http://127.0.0.1/login',
    'https://127.12.34.56:443/ui',
    'https://localhost:8443/redfish',
    'wss://[::1]:443/socket',
  ]) {
    const normalized = normalizeRemoteDeviceUrl(new URL(source), deviceIp);
    assert.equal(normalized.hostname, deviceIp, source);
    assert.equal(isAllowedRemoteDeviceUrl(normalized, deviceIp, 8443), true, source);
  }
  const external = normalizeRemoteDeviceUrl(new URL('https://example.com/private'), deviceIp);
  assert.equal(external.hostname, 'example.com');

  const source = 'const api = "https://127.0.0.1/api"; const socket = "wss://[::1]:443/socket"; const external = "https://example.com";';
  const rewritten = rewriteRemoteLoopbackReferences(source, deviceIp);
  assert.ok(rewritten.includes('https://172.18.168.50/api'));
  assert.ok(rewritten.includes('wss://172.18.168.50:443/socket'));
  assert.ok(rewritten.includes('https://example.com'));
  assert.ok(!rewritten.includes('127.0.0.1'));
  assert.ok(!rewritten.includes('[::1]'));
});

test('iLO HTML console URLs stay inside the authenticated proxy on ports 17990 and 17988', async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html><head><title>iLO</title></head><body><script>window.consoleSocket = "wss://127.0.0.2:17990/console";</script></body></html>');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const port = server.address().port;
    const credential = service.createCredential({
      name: 'iLO browser proxy test', username: 'ilo-admin', password: 'iLO!BrowserProxy', domain: ''
    }, actor);
    service.saveIlo(branchId, {
      name: 'iLO browser proxy test',
      managementIp: '127.0.0.1',
      esxiVersion: 'VMware ESXi 8.0 U3',
      serverModel: 'HPE ProLiant DL380 Gen10',
      credentialId: credential.id
    }, actor);
    service.saveDevice('ilo:' + branchId, port, credential.id, false, actor);

    const session = service.startRemoteSession('ilo', branchId, actor);
    const response = await service.proxyRemoteRequest(session.token, '/', 'GET', {});
    const html = response.body.toString('utf8');
    assert.equal(response.status, 200);
    assert.ok(html.includes('wss://127.0.0.1:17990/console'));
    assert.ok(html.includes('"ports":[' + port + ',80,443,17990,17988]'));
    assert.ok(html.includes('"rewriteLoopback":true'));
    assert.ok(html.includes('/api/v1/device-access/remote/socket?session='));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('iLO browser sessions allow only the management and documented console ports', () => {
  const ip = '172.18.168.50';
  const iloPorts = remoteDeviceAllowedPorts('ilo', 9443);
  const nvrPorts = remoteDeviceAllowedPorts('device', 8443);
  assert.deepEqual(iloPorts, [9443, 80, 443, 17990, 17988]);
  assert.deepEqual(nvrPorts, [8443, 80, 443, 7681, 7682]);

  assert.equal(isAllowedRemoteDeviceUrl(new URL('wss://172.18.168.50:17990/console'), ip, 9443, [17990, 17988]), true);
  assert.equal(isAllowedRemoteDeviceUrl(new URL('https://172.18.168.50:17990/console'), ip, 9443, [17990, 17988]), true);
  assert.equal(isAllowedRemoteDeviceUrl(new URL('wss://172.18.168.50:17988/media'), ip, 9443, [17990, 17988]), true);

  // NVR and ordinary device sessions must not inherit iLO-only service ports.
  assert.equal(isAllowedRemoteDeviceUrl(new URL('wss://172.18.168.50:17990/console'), ip, 8443), false);
  assert.equal(isAllowedRemoteDeviceUrl(new URL('https://172.18.168.50:17988/media'), ip, 8443), false);
  assert.equal(isAllowedRemoteDeviceUrl(new URL('https://172.18.168.51:17990/console'), ip, 9443, [17990, 17988]), false);

  // Hikvision plug-in-free preview uses device-side 7681/7682 WebSocket ports.
  assert.equal(isAllowedRemoteDeviceUrl(new URL('ws://172.18.168.50:7681/Streaming/channels/101'), ip, 8443, [7681, 7682]), true);
  assert.equal(isAllowedRemoteDeviceUrl(new URL('wss://172.18.168.50:7682/Streaming/channels/101'), ip, 8443, [7681, 7682]), true);
  assert.equal(isAllowedRemoteDeviceUrl(new URL('wss://172.18.168.51:7682/Streaming/channels/101'), ip, 8443, [7681, 7682]), false);

  // Hikvision LocalServiceComponents runs on the workstation and must retain
  // its own loopback endpoint rather than being redirected to the NVR.
  const localService = 'ws://127.0.0.1:33686/system.webconnect; http://localhost:33687/detectport';
  assert.equal(rewriteRemoteLoopbackReferences(localService, ip, false), localService);
  assert.equal(normalizeRemoteDeviceUrl(new URL('ws://127.0.0.1:33686/system.webconnect'), ip, false).hostname, '127.0.0.1');
});

test('in-app remote session proxies NVR requests through the configured device address', async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end(request.url === '/remote-check' ? 'remote-ok' : 'wrong-path');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const port = server.address().port;
    db.connection.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)')
      .run('nvr-device-access', branchId, 'nvr', 'Test NVR', '127.0.0.1');
    const credential = service.createCredential({
      name: 'NVR remote proxy test', username: 'admin', password: 'Nvr!Secret', domain: ''
    }, actor);
    service.saveDevice('nvr-device-access', port, credential.id, true, actor);
    const session = service.startRemoteSession('device', 'nvr-device-access', actor);
    const result = await service.proxyRemoteRequest(session.token, '/remote-check', 'GET', {});
    assert.equal(result.status, 200);
    assert.equal(result.body.toString('utf8'), 'remote-ok');
    assert.match(session.url, /remote\/content\?session=/);
    const tokenHash = crypto.createHash('sha256').update(session.token).digest('hex');
    const detected = db.connection.prepare('SELECT upstream_secure,upstream_port,allow_invalid_tls FROM device_remote_sessions WHERE token_hash=?').get(tokenHash);
    assert.equal(detected.upstream_secure, 0, 'HTTP endpoint is detected even when HTTPS is configured as the preference');
    assert.equal(detected.upstream_port, port);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('internal RDP sessions use Credential Manager and issue a one-time device-bound websocket ticket', () => {
  const password = 'Internal!Windows Secret 789';
  const credential = service.createCredential({
    name: 'Internal RDP test', username: 'desktop-admin', password, domain: 'GIG'
  }, actor);
  service.saveDevice('client-device-access', 3390, credential.id, false, actor);

  const session = service.startRdpSession('client-device-access', actor);
  assert.equal(session.deviceName, 'Test Client');
  assert.equal(session.host, '172.18.168.20');
  assert.equal(session.port, 3390);
  assert.equal(session.username, 'desktop-admin');
  assert.equal(session.domain, 'GIG');
  assert.equal(session.password, password);
  assert.equal(session.proxyPath, '/api/v1/device-access/rdp/socket');
  assert.ok(session.authToken);
  assert.ok(Date.parse(session.expiresAt) > Date.now());

  const ticket = rdpGateway.consumeTicket(session.authToken, actor, session.host, session.port);
  assert.equal(ticket.deviceId, 'client-device-access');
  assert.throws(() => rdpGateway.consumeTicket(session.authToken, actor, session.host, session.port), /invalid or expired/i);
  assert.equal(db.connection.prepare("SELECT action FROM audit_events WHERE action='rdp.session_ticket_issued' ORDER BY rowid DESC LIMIT 1").get().action, 'rdp.session_ticket_issued');
  assert.equal(db.connection.prepare('SELECT password_ciphertext FROM access_credentials WHERE id=?').get(credential.id).password_ciphertext.includes(password), false);
});

test('RDCleanPath request decoding validates version and parses the one-time proxy ticket', () => {
  const wrap = (tag, value) => {
    const length = value.length < 128 ? Buffer.from([value.length]) : Buffer.from([0x81, value.length]);
    return Buffer.concat([Buffer.from([tag]), length, value]);
  };
  const ctx = (index, value) => wrap(0xa0 + index, value);
  const seq = value => wrap(0x30, value);
  const integer = value => wrap(0x02, Buffer.from([value >> 8, value & 0xff]));
  const utf8 = value => wrap(0x0c, Buffer.from(value, 'utf8'));
  const octets = value => wrap(0x04, value);
  const x224 = Buffer.from([0x03,0x00,0x00,0x13,0x0e,0xe0,0x00,0x00,0x00,0x00,0x00,0x01,0x00,0x08,0x00,0x03,0x00,0x00,0x00]);
  const request = seq(Buffer.concat([
    ctx(0, integer(3390)),
    ctx(2, utf8('172.18.168.20:3389')),
    ctx(3, utf8('opaque-one-time-ticket')),
    ctx(6, octets(x224)),
  ]));
  const parsed = parseRdcRequest(request);
  assert.equal(parsed.host, '172.18.168.20');
  assert.equal(parsed.port, 3389);
  assert.equal(parsed.proxyAuth, 'opaque-one-time-ticket');
  assert.deepEqual(parsed.x224ConnectionRequest, x224);
  assert.equal(buildRdcResponse(parsed.host, parsed.port, x224, [Buffer.from('certificate')])[0], 0x30);
  assert.equal(buildRdcError(1, 502)[0], 0x30);

  const invalidVersion = seq(Buffer.concat([
    ctx(0, integer(1)),
    ctx(2, utf8('127.0.0.1:3389')),
    ctx(3, utf8('ticket')),
    ctx(6, octets(x224)),
  ]));
  assert.throws(() => parseRdcRequest(invalidVersion), /Unsupported RDCleanPath protocol version/i);
});

test('RDP websocket upgrade requires a same-origin signed-in session cookie', () => {
  const request = {
    headers: {
      origin: 'http://127.0.0.1:4317',
      host: '127.0.0.1:4317',
      cookie: 'other=value; hf_session=session-token'
    }
  };
  const accepted = authorizeRdpUpgrade(request, token => {
    assert.equal(token, 'session-token');
    return { id: actor, username: 'operator' };
  });
  assert.deepEqual(accepted, { ok: true, userId: actor });

  const crossOrigin = authorizeRdpUpgrade({
    headers: { ...request.headers, origin: 'http://attacker.example' }
  }, () => ({ id: actor, username: 'operator' }));
  assert.equal(crossOrigin.ok, false);
  assert.equal(crossOrigin.status, 403);

  const noCookie = authorizeRdpUpgrade({
    headers: { origin: 'http://127.0.0.1:4317', host: '127.0.0.1:4317' }
  }, () => ({ id: actor, username: 'operator' }));
  assert.equal(noCookie.ok, false);
  assert.equal(noCookie.status, 401);
});

test('RDP tickets are single-use and bound to the signed-in user and fixed target', () => {
  const ticket = rdpGateway.createTicket({
    userId: actor, deviceId: 'client-device-access', host: '172.18.168.20', port: 3389
  });
  assert.throws(
    () => rdpGateway.consumeTicket(ticket.authToken, actor, '172.18.168.21', 3389),
    /does not match the registered device/i
  );
  assert.throws(
    () => rdpGateway.consumeTicket(ticket.authToken, actor, '172.18.168.20', 3389),
    /invalid or expired/i
  );
  const another = rdpGateway.createTicket({
    userId: actor, deviceId: 'client-device-access', host: '172.18.168.20', port: 3389
  });
  assert.throws(
    () => rdpGateway.consumeTicket(another.authToken, 'another-user', '172.18.168.20', 3389),
    /another signed-in user/i
  );
});

test('remote web proxy keeps same-device IP links inside HyperFamily and injects browser compatibility bridges', async () => {
  const page = `<!doctype html><html><head><title>Mock NVR</title></head><body>
    <a id="login" target="_blank" href="http://127.0.0.1/login">Sign in</a>
    <img src="/assets/logo.png">
    <script>window.remoteAsset = "http://127.0.0.1:33686/assets/app.js";</script>
  </body></html>`;
  const server = http.createServer((request, response) => {
    if (request.url === '/assets/app.js') {
      response.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      response.end('window.remoteAsset = "http://127.0.0.1:33686/api"; window.remoteSocket = "ws://127.0.0.1:33687/socket";');
      return;
    }
    if (request.url === '/redirect') {
      response.writeHead(302, { location: 'https://127.0.0.1/login' });
      response.end();
      return;
    }
    if (request.url === '/external-redirect') {
      response.writeHead(302, { location: 'http://192.0.2.10/private' });
      response.end();
      return;
    }
    if (request.url === '/ui') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page);
      return;
    }
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('ok');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const port = server.address().port;
    db.connection.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)')
      .run('nvr-proxy-ui-test', branchId, 'nvr', 'NVR proxy UI test', '127.0.0.1');
    const credential = service.createCredential({
      name: 'NVR proxy UI test', username: 'admin', password: 'Nvr!Secret', domain: ''
    }, actor);
    service.saveDevice('nvr-proxy-ui-test', port, credential.id, false, actor);
    const session = service.startRemoteSession('device', 'nvr-proxy-ui-test', actor);
    assert.ok(session.diagnosticId);
    service.recordRemoteDiagnostic(session.diagnosticId,actor,{
      source:'browser',event:'websocket.error',severity:'error',method:'WEBSOCKET',
      url:'ws://127.0.0.1:33686/system.webconnect?session=SensitiveSessionValue',
      targetUrl:'wss://172.18.168.80:17990/console?ticket=SensitiveConsoleTicket',
      code:'ECONNREFUSED',message:'connect ECONNREFUSED 172.18.168.80:17990 token=SensitiveValue https://172.18.168.80:17990/console?ticket=SensitiveConsoleTicket Bearer SensitiveBearerToken Authorization: Bearer SensitiveAuthorizationToken Cookie: session=SensitiveCookieSession; other=SensitiveCookieValue',
      details:{readyState:3,closeCode:1006,secret:'must-not-be-stored',path:'https://172.18.168.80/admin?session=SensitivePathSession'}
    });
    const html = await service.proxyRemoteRequest(session.token, '/ui', 'GET', {});
    const diagnosticReport=service.remoteDiagnosticReport(session.diagnosticId,actor);
    const diagnosticText=JSON.stringify(diagnosticReport);
    assert.ok(diagnosticReport.events.some(event=>event.event==='session.started'));
    assert.ok(diagnosticReport.events.some(event=>event.event==='upstream.html_response'));
    assert.ok(diagnosticReport.events.some(event=>event.event==='websocket.error'&&event.port===17990&&event.errorCode==='ECONNREFUSED'));
    assert.ok(!diagnosticText.includes('SensitiveSessionValue'));
    assert.ok(!diagnosticText.includes('SensitiveConsoleTicket'));
    assert.ok(!diagnosticText.includes('SensitiveValue'));
    assert.ok(!diagnosticText.includes('SensitiveBearerToken'));
    assert.ok(!diagnosticText.includes('SensitiveAuthorizationToken'));
    assert.ok(!diagnosticText.includes('SensitiveCookieSession'));
    assert.ok(!diagnosticText.includes('SensitiveCookieValue'));
    assert.ok(!diagnosticText.includes('SensitivePathSession'));
    assert.throws(()=>service.remoteDiagnosticReport(session.diagnosticId,'another-user'),/not found/i);
    assert.equal(html.status, 200);
    const htmlBody = html.body.toString('utf8');
    const injectedScript = htmlBody.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(injectedScript, 'the remote page should contain the diagnostics script');
    assert.doesNotThrow(() => new vm.Script(injectedScript[1]), 'the injected diagnostics script must be valid JavaScript');
    assert.match(htmlBody, /remote\/content\?session=/);
    assert.match(htmlBody, /remote\/socket\?session=/);
    assert.match(htmlBody, /RoutedWebSocket/);
    assert.match(htmlBody, /HF_REMOTE_DIAGNOSTIC/);
    assert.match(htmlBody, /diagnosticId/);
    assert.match(htmlBody, /websocket.connecting/);
    assert.match(htmlBody, /resource.load_error/);
    assert.match(htmlBody, /csp.violation/);
    assert.ok(htmlBody.includes('document.lifecycle'));
    assert.ok(htmlBody.includes('DOMContentLoaded'));
    assert.ok(htmlBody.includes('window.load'));
    assert.ok(htmlBody.includes('navigation.attempt'));
    assert.ok(htmlBody.includes('navigation.meta_refresh'));
    assert.ok(htmlBody.includes('resource.timing'));
    assert.ok(htmlBody.includes('resource.load_success'));
    assert.ok(htmlBody.includes('console.error'));
    assert.ok(htmlBody.includes('history.pushState'));
    assert.match(htmlBody, /localStorage/);
    assert.ok(htmlBody.includes('"ports":[' + port + ',80,443,7681,7682]'));
    assert.ok(htmlBody.includes('"rewriteLoopback":false'));
    assert.doesNotMatch(htmlBody, /href="http:\/\/127\.0\.0\.1\/login"/);
    assert.ok(htmlBody.includes('http://127.0.0.1:33686/assets/app.js'));

    const script = await service.proxyRemoteRequest(session.token, '/assets/app.js', 'GET', {});
    const scriptBody = script.body.toString('utf8');
    assert.equal(script.status, 200);
    assert.ok(scriptBody.includes('http://127.0.0.1:33686/api'));
    assert.ok(scriptBody.includes('ws://127.0.0.1:33687/socket'));

    const redirect = await service.proxyRemoteRequest(session.token, '/redirect', 'GET', {});
    assert.equal(redirect.status, 302);
    const afterRedirectReport=service.remoteDiagnosticReport(session.diagnosticId,actor);
    assert.ok(afterRedirectReport.events.some(event=>event.event==='redirect.followed'));
    const redirectedLocation = String(redirect.headers.location);
    assert.match(redirectedLocation, /remote\/content\?session=/);
    assert.match(decodeURIComponent(redirectedLocation), /https:\/\/127\.0\.0\.1\/login/);

    const blocked = await service.proxyRemoteRequest(session.token, '/external-redirect', 'GET', {});
    assert.equal(blocked.status, 502);
    assert.match(blocked.body.toString('utf8'), /another host/i);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('remote proxy URL policy permits HTTP-to-HTTPS and WebSocket upgrades only on the registered device IP', () => {
  const ip = '172.18.168.50';
  assert.equal(isAllowedRemoteDeviceUrl(new URL('http://172.18.168.50:8080/ui'), ip, 8080), true);
  assert.equal(isAllowedRemoteDeviceUrl(new URL('https://172.18.168.50/login'), ip, 8080), true);
  assert.equal(isAllowedRemoteDeviceUrl(new URL('wss://172.18.168.50/socket'), ip, 8080), true);
  assert.equal(isAllowedRemoteDeviceUrl(new URL('http://172.18.168.51/ui'), ip, 8080), false);
  assert.equal(isAllowedRemoteDeviceUrl(new URL('https://172.18.168.50:8443/ui'), ip, 8080), false);
  assert.equal(isAllowedRemoteDeviceUrl(new URL('javascript:alert(1)'), ip, 8080), false);
});

test('browser management endpoints persist custom HTTP or HTTPS ports and credentials for NVR and iLO', () => {
  const credential = service.createCredential({
    name: 'Browser management endpoint test', username: 'admin', password: 'Endpoint!Secret', domain: ''
  }, actor);
  db.connection.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)')
    .run('nvr-port-config-test', branchId, 'nvr', 'NVR port configuration test', '172.18.168.80');

  service.saveDevice('nvr-port-config-test', 8443, credential.id, true, actor);
  const nvr = service.devices().find(row => row.id === 'nvr-port-config-test');
  assert.equal(nvr.port, 8443);
  assert.equal(Boolean(nvr.secure), true);
  assert.equal(nvr.credential_id, credential.id);

  service.saveDevice('ilo:' + branchId, 9443, credential.id, true, actor);
  const ilo = service.devices().find(row => row.assignment_type === 'ilo' && row.target_id === branchId);
  assert.equal(ilo.port, 9443);
  assert.equal(Boolean(ilo.secure), true);
  assert.equal(ilo.credential_id, credential.id);
});

test('Winbox is restricted to routers and access points', () => {
  assert.throws(
    () => service.launch('client-device-access', actor),
    /Winbox is only available for routers and access points/i
  );
});

test('native configuration endpoint accepts only supported application identifiers', () => {
  assert.equal(
    service.configureApplication('winbox').uri,
    'hyperfamily-launcher://configure?app=winbox'
  );
  assert.equal(
    service.configureApplication('teamviewer').uri,
    'hyperfamily-launcher://configure?app=teamviewer'
  );
  assert.equal(
    service.configureApplication('teamviewer-password').uri,
    'hyperfamily-launcher://configure?app=teamviewer-password'
  );
  assert.throws(() => service.configureApplication('cmd'), /Winbox, TeamViewer/i);
});

test('native launch fails closed when only half of its signing key pair remains', () => {
  const privateKey = fs.readFileSync(privateKeyPath);
  fs.unlinkSync(privateKeyPath);
  try {
    assert.throws(
      () => service.launch('router-device-access', actor),
      /signing key pair is incomplete/i
    );
  } finally {
    fs.writeFileSync(privateKeyPath, privateKey);
  }
});

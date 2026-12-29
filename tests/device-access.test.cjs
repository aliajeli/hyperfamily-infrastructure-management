'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-device-access-'));
process.env.HYPERFAMILY_DATABASE_PATH = path.join(directory, 'device-access.sqlite');
process.env.HYPERFAMILY_MIGRATIONS_DIR = path.join(__dirname, '..', 'backend', 'db', 'migrations');

const { DatabaseService } = require('../backend-dist/database/database.service.js');
const { DeviceAccessService, remoteDeviceOrigin } = require('../backend-dist/device-access/device-access.service.js');

let db;
let service;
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
  service = new DeviceAccessService(db);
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


test('remote origin normalization omits standard HTTP and HTTPS ports', () => {
  assert.equal(remoteDeviceOrigin(false, '172.18.168.50', 80), 'http://172.18.168.50');
  assert.equal(remoteDeviceOrigin(true, '172.18.168.30', 443), 'https://172.18.168.30');
  assert.equal(remoteDeviceOrigin(true, '172.18.168.30', 8443), 'https://172.18.168.30:8443');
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
    service.saveDevice('nvr-device-access', port, credential.id, false, actor);
    const session = service.startRemoteSession('device', 'nvr-device-access', false, actor);
    const result = await service.proxyRemoteRequest(session.token, '/remote-check', 'GET', {});
    assert.equal(result.status, 200);
    assert.equal(result.body.toString('utf8'), 'remote-ok');
    assert.match(session.url, /remote\/content\?session=/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Guacamole JSON auth creates a one-connection RDP token without returning the Windows password', async () => {
  const secret = '0123456789abcdef0123456789abcdef';
  const password = 'Guac!Windows Secret 789';
  const credential = service.createCredential({
    name: 'Guacamole RDP test', username: 'desktop-admin', password, domain: 'GIG'
  }, actor);
  service.saveDevice('client-device-access', 3390, credential.id, false, actor);

  let issuedJson;
  let requestError;
  const scriptBody = 'window.Guacamole = window.Guacamole || {};\n' + ' '.repeat(1200);
  const server = http.createServer(async (request, response) => {
    try {
      if (request.method === 'POST' && request.url === '/guacamole/api/tokens') {
        let body = '';
        for await (const chunk of request) body += chunk.toString('utf8');
        const encrypted = new URLSearchParams(body).get('data');
        assert.ok(encrypted);
        const decipher = crypto.createDecipheriv('aes-128-cbc', Buffer.from(secret, 'hex'), Buffer.alloc(16, 0));
        const signedJson = Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64')), decipher.final()]);
        const signature = signedJson.subarray(0, 32);
        const jsonBytes = signedJson.subarray(32);
        const expected = crypto.createHmac('sha256', Buffer.from(secret, 'hex')).update(jsonBytes).digest();
        assert.deepEqual(signature, expected);
        issuedJson = JSON.parse(jsonBytes.toString('utf8'));
        response.writeHead(200, {'content-type':'application/json'});
        response.end(JSON.stringify({authToken:'guac-test-auth-token',dataSource:'json'}));
        return;
      }
      if (request.method === 'GET' && request.url === '/guacamole/guacamole-common-js/all.min.js') {
        response.writeHead(200, {'content-type':'application/javascript'});
        response.end(scriptBody);
        return;
      }
      response.writeHead(404);
      response.end();
    } catch (error) {
      requestError = error;
      response.writeHead(500);
      response.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const port = server.address().port;
    const baseUrl = 'http://127.0.0.1:' + port + '/guacamole';
    assert.deepEqual(service.saveGuacamoleSettings({baseUrl,sharedSecret:secret},actor), {
      configured:true,baseUrl,secretConfigured:true
    });
    const session = await service.startGuacamoleRdpSession('client-device-access',actor);
    if (requestError) throw requestError;
    assert.equal(session.deviceName, 'Test Client');
    assert.equal(session.authToken, 'guac-test-auth-token');
    assert.equal(session.dataSource, 'json');
    assert.equal(session.connectionId.startsWith('HF-RDP-'), true);
    assert.equal(session.tunnelUrl, 'ws://127.0.0.1:' + port + '/guacamole/websocket-tunnel');
    assert.equal(JSON.stringify(session).includes(password), false);
    assert.equal(issuedJson.username, actor);
    assert.ok(issuedJson.expires > Date.now());
    const connection = issuedJson.connections[session.connectionId];
    assert.equal(connection.protocol, 'rdp');
    assert.equal(connection.parameters.hostname, '172.18.168.20');
    assert.equal(connection.parameters.port, '3390');
    assert.equal(connection.parameters.username, 'desktop-admin');
    assert.equal(connection.parameters.domain, 'GIG');
    assert.equal(connection.parameters.password, password);

    const script = await service.guacamoleClientScript();
    assert.equal(script, scriptBody);
    assert.equal(service.guacamoleSettings().secretConfigured, true);
    assert.throws(() => service.saveGuacamoleSettings({baseUrl:'http://192.168.1.10/guacamole'},actor), /Use HTTPS/i);
    assert.throws(() => service.saveGuacamoleSettings({baseUrl,sharedSecret:'not-a-128-bit-hex-key'},actor), /32 hexadecimal characters/i);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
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

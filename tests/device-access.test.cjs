'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-device-access-'));
process.env.HYPERFAMILY_DATABASE_PATH = path.join(directory, 'device-access.sqlite');
process.env.HYPERFAMILY_MIGRATIONS_DIR = path.join(__dirname, '..', 'backend', 'db', 'migrations');

const { DatabaseService } = require('../backend-dist/database/database.service.js');
const { DeviceAccessService } = require('../backend-dist/device-access/device-access.service.js');

let db;
let service;
const actor = '00000000-0000-4000-8000-000000000101';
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
    .run('branch-device-access', 'Device Access Test');
  db.connection.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)')
    .run('router-device-access', 'branch-device-access', 'router', 'Test Router', '172.18.168.1');
  db.connection.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)')
    .run('client-device-access', 'branch-device-access', 'client', 'Test Client', '172.18.168.20');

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
    password: 'S3cret! pass'
  });
  assert.throws(() => service.redeemLaunchCredentials(ticket.nonce), /invalid, expired, or already used/i);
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

'use strict';
// End-to-end coverage of the Hikvision ISAPI client against a local HTTP server
// that performs real digest authentication and serves ISAPI-shaped XML.
//
// No device is required and nothing leaves the loopback interface. This proves
// the three requests the console relies on: deviceInfo, the proxy channel list
// and the channel status collection.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createHash } = require('node:crypto');

const { fetchChannels, fetchDeviceInfo } = require('../backend-dist/cameras/hikvision.client.js');

const REALM = 'IP Camera';
const NONCE = 'dcd98b7102dd2f0e8b11d0f600bfb0c093';
const USER = 'admin';
const PASSWORD = 'Hik12345';

const md5 = (value) => createHash('md5').update(value).digest('hex');

/** Verifies a digest Authorization header exactly as an NVR would. */
function digestOk(header, method, uri) {
  if (!header || !header.toLowerCase().startsWith('digest ')) return false;
  const parts = {};
  for (const match of header.slice(7).matchAll(/(\w+)=(?:"([^"]*)"|([^,]*))/g)) {
    parts[match[1]] = match[2] ?? (match[3] ?? '').trim();
  }
  if (parts.username !== USER || parts.realm !== REALM || parts.nonce !== NONCE) return false;
  const ha1 = md5(`${USER}:${REALM}:${PASSWORD}`);
  const ha2 = md5(`${method}:${parts.uri ?? uri}`);
  const expected = parts.qop
    ? md5(`${ha1}:${NONCE}:${parts.nc}:${parts.cnonce}:${parts.qop}:${ha2}`)
    : md5(`${ha1}:${NONCE}:${ha2}`);
  return parts.response === expected && (parts.uri ?? uri) === uri;
}

const DEVICE_INFO = `<?xml version="1.0" encoding="UTF-8"?>
<DeviceInfo version="2.0"><deviceName>DS-7608NI-K2</deviceName><deviceID>hw-nvr-1</deviceID>
<model>DS-7608NI-K2</model><serialNumber>DS-7608NI0120210401AAWR</serialNumber>
<firmwareVersion>V4.30.085</firmwareVersion></DeviceInfo>`;

const CHANNELS = `<?xml version="1.0" encoding="UTF-8"?>
<InputProxyChannelList version="2.0">
  <InputProxyChannel><id>1</id><name>Front door</name><srcInputPort>1</srcInputPort></InputProxyChannel>
  <InputProxyChannel><id>2</id><name>Warehouse</name><srcInputPort>2</srcInputPort></InputProxyChannel>
  <InputProxyChannel><id>3</id><name>Checkout</name><srcInputPort>3</srcInputPort></InputProxyChannel>
</InputProxyChannelList>`;

const CHANNEL_STATUS = `<?xml version="1.0" encoding="UTF-8"?>
<InputProxyChannelStatusList version="2.0">
  <InputProxyChannelStatus><id>1</id><online>true</online><isStreaming>true</isStreaming></InputProxyChannelStatus>
  <InputProxyChannelStatus><id>2</id><online>true</online><isStreaming>false</isStreaming></InputProxyChannelStatus>
  <InputProxyChannelStatus><id>3</id><online>false</online><isStreaming>false</isStreaming></InputProxyChannelStatus>
</InputProxyChannelStatusList>`;

function startFakeNvr({ withStatus = true } = {}) {
  const seen = [];
  const server = http.createServer((request, response) => {
    const uri = request.url.split('?')[0];
    seen.push(uri);
    if (!digestOk(request.headers.authorization, request.method, uri)) {
      response.writeHead(401, {
        'WWW-Authenticate': `Digest qop="auth", realm="${REALM}", nonce="${NONCE}", stale="FALSE"`,
      });
      response.end();
      return;
    }
    const body =
      uri === '/ISAPI/System/deviceInfo'
        ? DEVICE_INFO
        : uri === '/ISAPI/ContentMgmt/InputProxy/channels'
          ? CHANNELS
          : uri === '/ISAPI/ContentMgmt/InputProxy/channels/status' && withStatus
            ? CHANNEL_STATUS
            : null;
    if (body === null) {
      response.writeHead(404, { 'content-type': 'application/xml' });
      response.end('<ResponseStatus><statusCode>4</statusCode></ResponseStatus>');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/xml' });
    response.end(body);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, seen }));
  });
}

test('ISAPI: digest authentication succeeds and deviceInfo is parsed', async () => {
  const { server, port } = await startFakeNvr();
  try {
    const info = await fetchDeviceInfo(`127.0.0.1:${port}`, false, USER, PASSWORD);
    assert.equal(info.model, 'DS-7608NI-K2');
    assert.equal(info.serial, 'DS-7608NI0120210401AAWR');
    assert.equal(info.firmware, 'V4.30.085');
    assert.equal(info.deviceName, 'DS-7608NI-K2');
  } finally {
    server.close();
  }
});

test('ISAPI: a wrong password is reported as an authentication failure', async () => {
  const { server, port } = await startFakeNvr();
  try {
    await assert.rejects(
      () => fetchDeviceInfo(`127.0.0.1:${port}`, false, USER, 'wrong-password'),
      (error) => error.kind === 'auth' && /rejected/i.test(error.message),
    );
  } finally {
    server.close();
  }
});

test('ISAPI: channels take their online state from the status collection', async () => {
  const { server, port, seen } = await startFakeNvr();
  try {
    const channels = await fetchChannels(`127.0.0.1:${port}`, false, USER, PASSWORD);
    assert.deepEqual(channels.map((channel) => channel.name), ['Front door', 'Warehouse', 'Checkout']);
    assert.deepEqual(channels.map((channel) => channel.online), [true, true, false]);
    assert.deepEqual(channels.map((channel) => channel.streaming), [true, false, false]);
    assert.ok(seen.includes('/ISAPI/ContentMgmt/InputProxy/channels/status'));
  } finally {
    server.close();
  }
});

test('ISAPI: firmware without a status collection reports an unknown state, not offline', async () => {
  const { server, port } = await startFakeNvr({ withStatus: false });
  try {
    const channels = await fetchChannels(`127.0.0.1:${port}`, false, USER, PASSWORD);
    assert.equal(channels.length, 3);
    assert.deepEqual(channels.map((channel) => channel.online), [null, null, null]);
  } finally {
    server.close();
  }
});

test('ISAPI: a closed port is reported as a network failure, not a credential error', async () => {
  const { server, port } = await startFakeNvr();
  await new Promise((resolve) => server.close(resolve));
  await assert.rejects(
    () => fetchDeviceInfo(`127.0.0.1:${port}`, false, USER, PASSWORD),
    (error) => error.kind === 'network',
  );
});

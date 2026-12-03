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

const DVR_CHANNELS = `<?xml version="1.0" encoding="UTF-8"?>
<StreamingProxyChannelList version="1.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
  <StreamingProxyChannel><id>1</id><channelName>Loading dock</channelName><enabled>true</enabled></StreamingProxyChannel>
  <StreamingProxyChannel><id>2</id><channelName>Gate</channelName><enabled>false</enabled></StreamingProxyChannel>
</StreamingProxyChannelList>`;

const CAMERA_CHANNELS = `<?xml version="1.0" encoding="UTF-8"?>
<StreamingChannelList version="1.0">
  <StreamingChannel><id>101</id><channelName>Entrance</channelName><enabled>true</enabled></StreamingChannel>
  <StreamingChannel><id>102</id><channelName>Entrance sub</channelName><enabled>true</enabled></StreamingChannel>
</StreamingChannelList>`;

/** family: 'nvr' answers InputProxy, 'dvr' answers StreamingProxy, 'camera' only Streaming. */
function startFakeNvr({ withStatus = true, family = 'nvr' } = {}) {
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
        : family === 'nvr' && uri === '/ISAPI/ContentMgmt/InputProxy/channels'
          ? CHANNELS
          : family === 'nvr' && uri === '/ISAPI/ContentMgmt/InputProxy/channels/status' && withStatus
            ? CHANNEL_STATUS
            : family === 'dvr' && uri === '/ISAPI/ContentMgmt/StreamingProxy/channels'
              ? DVR_CHANNELS
              : family === 'camera' && uri === '/ISAPI/Streaming/channels'
                ? CAMERA_CHANNELS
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
    const { channels, discovery } = await fetchChannels(`127.0.0.1:${port}`, false, USER, PASSWORD);
    assert.equal(discovery.source, 'InputProxy');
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
    const { channels } = await fetchChannels(`127.0.0.1:${port}`, false, USER, PASSWORD);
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

// The reported field symptom: the model is detected but no cameras appear.
// A DVR and a standalone camera answer different documents than an NVR.
test('ISAPI: a DVR that offers no proxy channel list is read from StreamingProxy', async () => {
  const { server, port } = await startFakeNvr({ family: 'dvr' });
  try {
    const { channels, discovery } = await fetchChannels(`127.0.0.1:${port}`, false, USER, PASSWORD);
    assert.equal(discovery.source, 'DVR');
    assert.deepEqual(channels.map((channel) => channel.name), ['Loading dock', 'Gate']);
    assert.deepEqual(channels.map((channel) => channel.online), [true, false]);
    assert.ok(discovery.attempted[0].path.includes('InputProxy'));
    assert.match(discovery.attempted[0].result, /HTTP 404|no channels/i);
  } finally {
    server.close();
  }
});

test('ISAPI: a standalone camera is read from the legacy Streaming document', async () => {
  const { server, port } = await startFakeNvr({ family: 'camera' });
  try {
    const { channels, discovery } = await fetchChannels(`127.0.0.1:${port}`, false, USER, PASSWORD);
    assert.equal(discovery.source, 'Camera');
    assert.deepEqual(channels.map((channel) => channel.id), ['101', '102']);
    assert.equal(channels[0].name, 'Entrance');
  } finally {
    server.close();
  }
});

test('ISAPI: a device with no channel documents at all reports why, not an empty card', async () => {
  const { server, port } = await startFakeNvr({ family: 'none' });
  try {
    const { channels, discovery } = await fetchChannels(`127.0.0.1:${port}`, false, USER, PASSWORD);
    assert.equal(channels.length, 0);
    assert.equal(discovery.source, '');
    assert.equal(discovery.attempted.length, 3);
    assert.ok(discovery.attempted.every((item) => item.result.length > 0));
  } finally {
    server.close();
  }
});

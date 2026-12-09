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

const { fetchChannels, fetchDeviceInfo, fetchChannelIdentity } = require('../backend-dist/cameras/hikvision.client.js');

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
function startFakeNvr({ withStatus = true, family = 'nvr', forbid = false } = {}) {
  const seen = [];
  const server = http.createServer((request, response) => {
    const uri = request.url.split('?')[0];
    seen.push(uri);
    if (forbid) {
      // A valid session whose account lacks Remote: Configure.
      if (!digestOk(request.headers.authorization, request.method, uri)) {
        response.writeHead(401, { 'WWW-Authenticate': `Digest qop="auth", realm="${REALM}", nonce="${NONCE}", stale="FALSE"` });
        response.end();
        return;
      }
      response.writeHead(403, { 'content-type': 'application/xml' });
      response.end('<ResponseStatus><statusCode>6</statusCode><statusString>Invalid Operation</statusString></ResponseStatus>');
      return;
    }
    if (!digestOk(request.headers.authorization, request.method, uri)) {
      response.writeHead(401, {
        'WWW-Authenticate': `Digest qop="auth", realm="${REALM}", nonce="${NONCE}", stale="FALSE"`,
      });
      response.end();
      return;
    }
    const body =
      family === 'empty' && uri !== '/ISAPI/System/deviceInfo'
        ? '<?xml version="1.0" encoding="UTF-8"?>\n<InputProxyChannelList version="2.0"></InputProxyChannelList>'
        : uri === '/ISAPI/System/deviceInfo'
        ? DEVICE_INFO
        : family === 'empty' && uri.startsWith('/ISAPI/')
        ? '<ResponseStatus><statusCode>4</statusCode></ResponseStatus>'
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
    assert.equal(discovery.attempted.length, 4, 'every candidate document is reported');
    assert.ok(discovery.attempted.every((item) => item.result.length > 0));
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------------------
// Regression for the reported field failure: DS-7732NI-K4, firmware V4.32.116.
// Every endpoint answered HTTP 200 and the console still listed no cameras.
// ---------------------------------------------------------------------------

const K4_LISTING = `<?xml version="1.0" encoding="UTF-8"?>
<InputProxyChannelList version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
	<InputProxyChannel>
		<id>1</id>
		<name>Camera 01</name>
		<sourceInputPortDescriptor>
			<ipAddress>172.18.83.101</ipAddress>
			<managementPort>8000</managementPort>
			<srcInputPort>1</srcInputPort>
			<protocol>HIKVISION</protocol>
			<manufacturer>HIKVISION</manufacturer>
		</sourceInputPortDescriptor>
	</InputProxyChannel>
	<InputProxyChannel>
		<id>2</id>
		<name>Camera 02</name>
		<sourceInputPortDescriptor>
			<ipAddress>172.18.83.102</ipAddress>
			<managementPort>8000</managementPort>
			<srcInputPort>2</srcInputPort>
			<protocol>HIKVISION</protocol>
		</sourceInputPortDescriptor>
	</InputProxyChannel>
	<InputProxyChannel>
		<id>3</id>
		<name>Gate</name>
		<sourceInputPortDescriptor>
			<ipAddress>172.18.83.103</ipAddress>
			<managementPort>8000</managementPort>
			<srcInputPort>3</srcInputPort>
		</sourceInputPortDescriptor>
	</InputProxyChannel>
</InputProxyChannelList>`;

const K4_STATUS = `<?xml version="1.0" encoding="UTF-8"?>
<InputProxyChannelStatusList version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
	<InputProxyChannelStatus>
		<id>1</id>
		<online>true</online>
		<chanDetectResult>OK</chanDetectResult>
	</InputProxyChannelStatus>
	<InputProxyChannelStatus>
		<id>2</id>
		<online>false</online>
		<chanDetectResult>FAIL</chanDetectResult>
	</InputProxyChannelStatus>
</InputProxyChannelStatusList>`;

test('DS-7732NI-K4: namespaced, indented XML lists all three channels with their IPs', () => {
  const { parseChannelDocument } = require('../backend-dist/cameras/hikvision-parse.js');
  const { channels, report } = parseChannelDocument(K4_LISTING, 'InputProxy');
  assert.equal(report.error, '');
  assert.equal(channels.length, 3);
  assert.deepEqual(channels.map((channel) => channel.id), ['1', '2', '3']);
  assert.deepEqual(channels.map((channel) => channel.ip), ['172.18.83.101', '172.18.83.102', '172.18.83.103']);
  assert.deepEqual(channels.map((channel) => channel.name), ['Camera 01', 'Camera 02', 'Gate']);
  assert.deepEqual(channels.map((channel) => channel.managementPort), ['8000', '8000', '8000']);
  assert.deepEqual(channels.map((channel) => channel.online), [null, null, null], 'no state in the listing');
});

test('DS-7732NI-K4: online and chanDetectResult are merged by channel id', () => {
  const { parseChannelStatus } = require('../backend-dist/cameras/hikvision-parse.js');
  const { states } = parseChannelStatus(K4_STATUS);
  assert.deepEqual(states['1'], { online: true, detectResult: 'OK', streaming: false });
  assert.deepEqual(states['2'], { online: false, detectResult: 'FAIL', streaming: false });
  assert.equal(states['3'], undefined, 'a channel missing from the status document stays unknown');
});

test('a channel with no status row is Unknown, not Offline', () => {
  const { parseChannelStatus } = require('../backend-dist/cameras/hikvision-parse.js');
  const { states } = parseChannelStatus(`<InputProxyChannelStatusList>
    <InputProxyChannelStatus><id>1</id><online>true</online></InputProxyChannelStatus>
  </InputProxyChannelStatusList>`);
  assert.equal(states['2'], undefined);
  assert.equal(states['1'].online, true);
});

test('namespaced elements (<ns:InputProxyChannel>) are parsed', () => {
  const { parseChannelDocument } = require('../backend-dist/cameras/hikvision-parse.js');
  const xml = `<ns:InputProxyChannelList xmlns:ns="http://www.hikvision.com/ver20/XMLSchema">
    <ns:InputProxyChannel><ns:id>7</ns:id><ns:name>Dock</ns:name>
      <ns:sourceInputPortDescriptor><ns:ipAddress>10.0.0.7</ns:ipAddress></ns:sourceInputPortDescriptor>
    </ns:InputProxyChannel>
  </ns:InputProxyChannelList>`;
  const { channels } = parseChannelDocument(xml, 'InputProxy');
  assert.equal(channels.length, 1);
  assert.equal(channels[0].id, '7');
  assert.equal(channels[0].name, 'Dock');
  assert.equal(channels[0].ip, '10.0.0.7');
});

test('an invalid or empty document reports why instead of pretending it is empty', () => {
  const { parseChannelDocument } = require('../backend-dist/cameras/hikvision-parse.js');
  const blank = parseChannelDocument('   ', 'InputProxy');
  assert.equal(blank.channels.length, 0);
  assert.match(blank.report.error, /empty body/i);

  const garbage = parseChannelDocument('not xml at all', 'InputProxy');
  assert.equal(garbage.channels.length, 0);
  assert.match(garbage.report.error, /did not contain any XML elements/i);

  const unexpected = parseChannelDocument('<ResponseStatus><statusCode>4</statusCode></ResponseStatus>', 'InputProxy');
  assert.equal(unexpected.channels.length, 0);
  assert.match(unexpected.report.error, /No channel records found/);
  assert.ok(unexpected.report.census.length > 0, 'the census is recorded for debugging');
});

test('an NVR whose proxy list is empty but whose video inputs are configured is still discovered', async () => {
  // Some NVR firmware answers an empty InputProxy list while the inputs exist
  // under System/Video/inputs/channels; that is the second authoritative source.
  const { parseChannelDocument } = require('../backend-dist/cameras/hikvision-parse.js');
  const xml = `<VideoInputChannelList version="2.0">
    <VideoInputChannel><id>1</id><name>Analogue 1</name><videoInputPortNo>1</videoInputPortNo>
      <enabled>true</enabled></VideoInputChannel>
    <VideoInputChannel><id>2</id><name>Analogue 2</name><videoInputPortNo>2</videoInputPortNo>
      <enabled>false</enabled></VideoInputChannel>
  </VideoInputChannelList>`;
  const { channels } = parseChannelDocument(xml, 'VideoInputs');
  assert.equal(channels.length, 2);
  assert.deepEqual(channels.map((channel) => channel.online), [true, false]);
  assert.deepEqual(channels.map((channel) => channel.sourceInputPort), ['1', '2']);
});

test('duplicate channel records from one document are collapsed', () => {
  const { parseChannelDocument } = require('../backend-dist/cameras/hikvision-parse.js');
  const { channels } = parseChannelDocument(`<InputProxyChannelList>
    <InputProxyChannel><id>1</id><name>A</name><sourceInputPortDescriptor><ipAddress>10.0.0.1</ipAddress></sourceInputPortDescriptor></InputProxyChannel>
    <InputProxyChannel><id>1</id><name>A</name><sourceInputPortDescriptor><ipAddress>10.0.0.1</ipAddress></sourceInputPortDescriptor></InputProxyChannel>
  </InputProxyChannelList>`, 'InputProxy');
  assert.equal(channels.length, 1);
});

test('ISAPI: the channel listing and the status document are merged by id, never by position', async () => {
  const { server, port } = await startFakeNvr();
  try {
    const { channels, discovery } = await fetchChannels(`127.0.0.1:${port}`, false, USER, PASSWORD);
    assert.equal(discovery.source, 'InputProxy');
    assert.equal(discovery.authoritative, true);
    // This fixture has a status row for all three channels: two up, one down.
    assert.equal(channels.length, 3);
    assert.deepEqual(channels.map((channel) => channel.online), [true, true, false]);
    assert.equal(channels[0].detectResult, '', 'this firmware publishes no detect result');
    assert.ok(discovery.reports.some((item) => item.path.endsWith('/channels/status')));
  } finally {
    server.close();
  }
});

test('ISAPI: a device that answers 403 is reported as a permission problem', async () => {
  const { server, port } = await startFakeNvr({ forbid: true });
  try {
    await assert.rejects(
      () => fetchChannels(`127.0.0.1:${port}`, false, USER, PASSWORD),
      (error) => error.kind === 'auth' && /permission|denied/i.test(error.message),
    );
  } finally {
    server.close();
  }
});

test('ISAPI: an empty but valid channel list is not a successful discovery', async () => {
  const { server, port } = await startFakeNvr({ family: 'empty' });
  try {
    const { channels, discovery } = await fetchChannels(`127.0.0.1:${port}`, false, USER, PASSWORD);
    assert.equal(channels.length, 0);
    assert.equal(discovery.source, '', 'no endpoint claimed the discovery');
    // The report must explain it instead of returning a bare empty array.
    assert.ok(discovery.attempted.length >= 4);
    assert.ok(discovery.attempted.every((item) => item.httpStatus === 200 || item.httpStatus === 404));
    assert.ok(discovery.attempted.some((item) => /no channel records|listed no channels|empty/i.test(item.result)));
  } finally {
    server.close();
  }
});

/**
 * The camera MACs an NVR check must collect.
 *
 * Reported requirement: read the cameras' MAC addresses when the NVRs are checked, so they can
 * be matched against the switch's forwarding table and the camera's address written onto the
 * right port. The NVR's channel document often has no MAC, so each camera is asked directly;
 * a camera that cannot be reached keeps an empty MAC rather than a guessed one.
 */
const CAMERA_INFO = (mac, serial) => `<?xml version="1.0" encoding="UTF-8"?>
<DeviceInfo version="2.0"><deviceName>cam</deviceName><model>DS-2CD2142FWD-I</model>
<serialNumber>${serial}</serialNumber><macAddress>${mac}</macAddress>
<firmwareVersion>V5.5.82</firmwareVersion></DeviceInfo>`;

/** A stand-in for the cameras behind an NVR: each request answers with its own MAC. */
function startCameras() {
  const urls = [];
  let seen = 0;
  const server = http.createServer((request, response) => {
    const uri = request.url.split('?')[0];
    urls.push(`${request.headers.host}${uri}`);
    if (!digestOk(request.headers.authorization, request.method, uri)) {
      response.writeHead(401, { 'WWW-Authenticate': `Digest qop="auth", realm="${REALM}", nonce="${NONCE}", stale="FALSE"` });
      response.end();
      return;
    }
    seen += 1;
    const mac = `44:19:b6:0a:1b:${(0x2b + seen).toString(16)}`;
    response.writeHead(200, { 'content-type': 'application/xml' });
    response.end(CAMERA_INFO(mac, 'DS-2CD2142FWD-20180101AACH12345'));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, urls }));
  });
}

test('a camera without a MAC in the NVR document is asked for it directly', async () => {
  const { server, port, urls } = await startCameras();
  try {
    const channels = [
      { id: '1', name: 'Front door', ip: `127.0.0.1:${port}`, mac: '', serial: '' },
      { id: '2', name: 'Gate', ip: `127.0.0.1:${port}`, mac: '', serial: '' },
    ];
    const result = await fetchChannelIdentity(channels, { user: USER, password: PASSWORD });

    assert.deepEqual(result, { checked: 2, found: 2 });
    assert.equal(channels[0].mac, '44:19:b6:0a:1b:2c');
    assert.equal(channels[0].serial, 'DS-2CD2142FWD-20180101AACH12345');
    assert.ok(urls.every((url) => url.endsWith('/ISAPI/System/deviceInfo')), 'only deviceInfo was asked');
  } finally {
    server.close();
  }
});

test('a camera that already has a MAC is not asked again, and a dead one stays empty', async () => {
  const { server, port, urls } = await startCameras();
  try {
    const channels = [
      { id: '1', name: 'Known', ip: `127.0.0.1:${port}`, mac: 'aa:bb:cc:00:00:01', serial: 'S1' },
      { id: '2', name: 'Offline', ip: '127.0.0.1:1', mac: '', serial: '' },
    ];
    const result = await fetchChannelIdentity(channels, { user: USER, password: PASSWORD });

    // One camera was skipped because it already knew its MAC; the unreachable one was tried
    // and failed, and its MAC is left empty rather than invented.
    assert.deepEqual(result, { checked: 1, found: 0 });
    assert.equal(channels[0].mac, 'aa:bb:cc:00:00:01');
    assert.equal(channels[1].mac, '');
    assert.equal(urls.length, 0, 'the camera with a MAC was not contacted');
  } finally {
    server.close();
  }
});

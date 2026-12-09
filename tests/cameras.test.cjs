'use strict';
// Unit coverage for the camera layer: ISAPI parsing, digest authentication and
// credential encryption. Real devices are never contacted from a test.
const test = require('node:test');
const assert = require('node:assert/strict');

// The source is TypeScript; the tests load the compiled backend output.
const { sealSecret, openSecret } = require('../backend-dist/cameras/camera-crypto.js');
const {
  parseChannelsXml,
  parseChannelDocument,
  parseDeviceInfoXml,
  parseDigestChallenge,
  parseChannelStatusXml,
  buildDigestHeader,
  normaliseMacAddress,
  firstMac,
} = require('../backend-dist/cameras/hikvision-parse.js');

test('camera secrets round-trip and never store plaintext', () => {
  const sealed = sealSecret('Hik12345');
  assert.notEqual(sealed.ciphertext, 'Hik12345');
  assert.equal(sealed.ciphertext.includes('Hik12345'), false);
  assert.ok(sealed.iv.length > 0);
  assert.ok(sealed.tag.length > 0);
  assert.equal(openSecret(sealed), 'Hik12345');
});

test('empty password stays empty and decrypts to an empty string', () => {
  const sealed = sealSecret('');
  assert.equal(sealed.ciphertext, '');
  assert.equal(openSecret(sealed), '');
});

test('a tampered ciphertext fails authentication instead of returning garbage', () => {
  // Tampering at the byte level, not the base64 level: changing the last base64
  // character can decode to the same bytes (padding bits are ignored), which made
  // an earlier version of this test fail intermittently.
  const sealed = sealSecret('Hik12345');
  const bytes = Buffer.from(sealed.ciphertext, 'base64');
  bytes[0] ^= 0xff;
  assert.throws(() => openSecret({ ...sealed, ciphertext: bytes.toString('base64') }));
});

test('two seals of the same password differ (random IV)', () => {
  const first = sealSecret('same-password');
  const second = sealSecret('same-password');
  assert.notEqual(first.ciphertext, second.ciphertext);
  assert.notEqual(first.iv, second.iv);
  assert.equal(openSecret(first), openSecret(second));
});

test('device info XML is parsed into model, serial and firmware', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <DeviceInfo version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
    <deviceName>NVR-01</deviceName>
    <deviceID>c0a80001</deviceID>
    <model>DS-7608NXI-K1</model>
    <serialNumber>DS-7608NXI0120240901AAWR123456</serialNumber>
    <firmwareVersion>V4.30.060</firmwareVersion>
  </DeviceInfo>`;
  const info = parseDeviceInfoXml(xml);
  assert.equal(info.model, 'DS-7608NXI-K1');
  assert.equal(info.serial, 'DS-7608NXI0120240901AAWR123456');
  assert.equal(info.firmware, 'V4.30.060');
  assert.equal(info.deviceName, 'NVR-01');
});

test('channels XML keeps ids, names and the online flag', () => {
  const xml = `<InputProxyChannelList version="2.0">
    <InputProxyChannel>
      <id>1</id>
      <name>Entrance</name>
      <srcInputPort>1</srcInputPort>
      <online>true</online>
    </InputProxyChannel>
    <InputProxyChannel>
      <id>2</id>
      <name>Checkout aisle</name>
      <srcInputPort>2</srcInputPort>
      <online>false</online>
    </InputProxyChannel>
  </InputProxyChannelList>`;
  const channels = parseChannelsXml(xml);
  assert.equal(channels.length, 2);
  // Parsed channel records now carry the fields the persistence layer needs.
  assert.deepEqual(channels[0], {
    id: '1', name: 'Entrance', sourceInputPort: '1', online: true,
    ip: '', managementPort: '', protocol: '', manufacturer: '', detectResult: '',
    // The hardware address and serial travel with the record: a camera with no MAC cannot be
    // placed on a switch port, so the field is part of the contract, not an extra.
    mac: '', serial: '',
  });
  assert.equal(channels[1].name, 'Checkout aisle');
  assert.equal(channels[1].online, false);
});

test('channels XML without names falls back to the channel id', () => {
  const channels = parseChannelsXml('<InputProxyChannelList><InputProxyChannel><id>7</id></InputProxyChannel></InputProxyChannelList>');
  assert.equal(channels.length, 1);
  assert.equal(channels[0].name, 'Channel 7');
});

test('an empty or unexpected payload yields no channels instead of throwing', () => {
  assert.deepEqual(parseChannelsXml(''), []);
  assert.deepEqual(parseChannelsXml('<ResponseStatus><statusCode>4</statusCode></ResponseStatus>'), []);
});

test('digest challenge is parsed and the response header is well formed', () => {
  const challenge = parseDigestChallenge(
    'Digest qop="auth", realm="IP Camera(C1234)", nonce="abc123", stale="FALSE"',
  );
  assert.equal(challenge.realm, 'IP Camera(C1234)');
  assert.equal(challenge.nonce, 'abc123');
  const header = buildDigestHeader(challenge, 'GET', '/ISAPI/System/deviceInfo', 'admin', 'Hik12345');
  assert.match(header, /^Digest /);
  assert.match(header, /username="admin"/);
  assert.match(header, /uri="\/ISAPI\/System\/deviceInfo"/);
  assert.match(header, /response="[0-9a-f]{32}"/);
  assert.match(header, /qop=auth/);
});

test('the channel status collection reports live online state per channel', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<InputProxyChannelStatusList>
  <InputProxyChannelStatus>
    <id>1</id>
    <online>true</online>
    <isStreaming>true</isStreaming>
  </InputProxyChannelStatus>
  <InputProxyChannelStatus>
    <id>2</id>
    <online>false</online>
    <isStreaming>false</isStreaming>
  </InputProxyChannelStatus>
</InputProxyChannelStatusList>`;
  const status = parseChannelStatusXml(xml);
  assert.deepEqual(status['1'], { online: true, streaming: true });
  assert.deepEqual(status['2'], { online: false, streaming: false });
});

test('the plain channel listing never invents an online state', () => {
  const xml = `<InputProxyChannelList>
  <InputProxyChannel><id>1</id><name>Front door</name><srcInputPort>1</srcInputPort></InputProxyChannel>
</InputProxyChannelList>`;
  const channels = parseChannelsXml(xml);
  assert.equal(channels.length, 1);
  assert.equal(channels[0].name, 'Front door');
  assert.equal(channels[0].online, null, 'absence of an online element is not an offline verdict');
});

test('a firmware without the status collection is parsed as an empty map', () => {
  assert.deepEqual(parseChannelStatusXml('<ResponseStatus><statusCode>4</statusCode></ResponseStatus>'), {});
});

/**
 * A camera's MAC address, read when the NVRs are checked.
 *
 * Reported requirement: collect the cameras' MAC addresses during an NVR check so the switch's
 * forwarding table can be matched and the camera's address written onto the right port. Two
 * sources, in order of authority: the NVR's own channel document, then the camera's
 * `/ISAPI/System/deviceInfo` for the channels the NVR listed without one.
 */

test('a MAC in the NVR channel document is read, in each spelling firmware uses', () => {
  const shapes = [
    '<InputProxyChannel><id>1</id><name>Front</name><macAddress>44:19:b6:0a:1b:2c</macAddress></InputProxyChannel>',
    '<InputProxyChannel><id>1</id><MACAddress>44-19-B6-0A-1B-2C</MACAddress></InputProxyChannel>',
    '<InputProxyChannel><id>1</id><mac>4419.b60a.1b2c</mac></InputProxyChannel>',
  ];
  for (const xml of shapes) {
    const parsed = parseChannelDocument(xml);
    assert.equal(parsed.channels.length, 1, xml);
    assert.equal(parsed.channels[0].mac, '44:19:b6:0a:1b:2c', xml);
  }
});

test('a camera deviceInfo document supplies its MAC and serial', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<DeviceInfo version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
  <deviceName>Front Door</deviceName>
  <deviceID>88</deviceID>
  <model>DS-2CD2142FWD-I</model>
  <serialNumber>DS-2CD2142FWD-20180101AACH12345</serialNumber>
  <macAddress>44:19:b6:0a:1b:2c</macAddress>
  <firmwareVersion>V5.5.82</firmwareVersion>
</DeviceInfo>`;
  const info = parseDeviceInfoXml(xml);
  assert.equal(info.mac, '44:19:b6:0a:1b:2c');
  assert.equal(info.serial, 'DS-2CD2142FWD-20180101AACH12345');
});

test('nothing that is not a hardware address is accepted as one', () => {
  // A serial number, a port number and the all-zero address must never become a MAC: a wrong
  // MAC would tie a camera to the wrong switch port, which is worse than no answer.
  assert.equal(firstMac('<serialNumber>DS-2CD2142FWD-20180101AACH12345</serialNumber>'), '');
  assert.equal(firstMac('<macAddress>00:00:00:00:00:00</macAddress>'), '');
  assert.equal(firstMac('<macAddress>01:00:5e:00:00:01</macAddress>'), '', 'multicast is not a device');
  assert.equal(normaliseMacAddress('not-a-mac'), '');
  assert.equal(normaliseMacAddress('4419.b60a.1b2c'), '44:19:b6:0a:1b:2c');
});

'use strict';
/**
 * SSH negotiation against old firmware.
 *
 * A reported failure: connecting to a switch with correct credentials answered
 * "SSH negotiation failed; the device does not accept this client configuration."
 * That sentence is emitted when the transport dies before authentication, and the
 * cause is an empty intersection of algorithm lists: ssh2 offers only modern
 * suites by default while older IOS/Comware/ProCurve firmware offers only the
 * legacy ones.
 *
 * These tests pin the fix from both directions:
 *  - the client must actually complete a handshake with a server that speaks
 *    nothing but the legacy suite, and
 *  - a modern-only server must still negotiate a modern suite, so the legacy
 *    fallback never becomes the default preference.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, createHash } = require('node:crypto');

const ssh2 = require('ssh2');
const { openSshSession, SshError } = require('../backend-dist/switch-manager/ssh.client.js');
const {
  buildAlgorithms,
  orderAlgorithms,
  supportedAlgorithms,
} = require('../backend-dist/switch-manager/ssh-algorithms.js');

const PASSWORD = 'switch-pass';

/** A server that offers exactly `algorithms` and nothing else. */
function startLegacyServer(algorithms) {
  const hostKey = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  }).privateKey;

  return new Promise((resolve) => {
    const server = new ssh2.Server({ hostKeys: [hostKey], algorithms }, (client) => {
      client.on('authentication', (context) => {
        if (context.method === 'password' && context.password === PASSWORD) return context.accept();
        if (context.method === 'password') return context.reject();
        return context.reject(['password']);
      });
      client.on('ready', () => {
        client.on('session', (accept) => {
          const session = accept();
          session.on('exec', (acceptExec, rejectExec, info) => {
            const stream = acceptExec();
            stream.write(`ran: ${info.command}\n`);
            stream.exit(0);
            stream.end();
          });
        });
      });
      client.on('error', () => {});
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

test.it('completes a handshake with firmware that offers only legacy algorithms', async () => {
  // This is the set an old IOS/Comware build offers: no curve25519, no SHA-256
  // KEX, an RSA host key, and CBC ciphers.
  const { server, port } = await startLegacyServer({
    kex: ['diffie-hellman-group14-sha1'],
    serverHostKey: ['ssh-rsa'],
    cipher: ['aes128-cbc'],
    hmac: ['hmac-sha1'],
  });
  try {
    const session = await openSshSession({
      host: '127.0.0.1',
      port,
      username: 'admin',
      password: PASSWORD,
      hostKey: null,
      allowFirstUse: true,
      readyTimeoutMs: 10_000,
    });
    const result = await session.exec('show version');
    assert.match(result.output, /ran: show version/);
    session.close();
  } finally {
    server.close();
  }
});

test.it('still prefers a modern suite when the device speaks both', async () => {
  const { server, port } = await startLegacyServer({
    kex: ['curve25519-sha256', 'diffie-hellman-group14-sha1'],
    serverHostKey: ['ssh-ed25519', 'ssh-rsa'],
    cipher: ['aes128-ctr', 'aes128-cbc'],
    hmac: ['hmac-sha2-256', 'hmac-sha1'],
  });
  try {
    const session = await openSshSession({
      host: '127.0.0.1',
      port,
      username: 'admin',
      password: PASSWORD,
      hostKey: null,
      allowFirstUse: true,
      readyTimeoutMs: 10_000,
    });
    // The negotiated algorithm is not exposed by the public API, so the proof is
    // that the modern suite was offered first and the handshake succeeded.
    const offered = buildAlgorithms(supportedAlgorithms());
    assert.equal(offered.kex[0], 'curve25519-sha256');
    assert.equal(offered.serverHostKey[0], 'ssh-ed25519');
    assert.equal(offered.cipher[0], 'aes128-gcm@openssh.com');
    const result = await session.exec('show version');
    assert.match(result.output, /ran: show version/);
    session.close();
  } finally {
    server.close();
  }
});

test.it('keeps a wrong password an authentication error, not a negotiation error', async () => {
  const { server, port } = await startLegacyServer({ kex: ['diffie-hellman-group14-sha1'] });
  try {
    await assert.rejects(
      openSshSession({
        host: '127.0.0.1',
        port,
        username: 'admin',
        password: 'wrong',
        hostKey: null,
        allowFirstUse: true,
        readyTimeoutMs: 10_000,
      }),
      (error) => {
        assert.ok(error instanceof SshError);
        assert.equal(error.kind, 'auth');
        return true;
      },
    );
  } finally {
    server.close();
  }
});

test.it('offers legacy suites last, and only ones this ssh2 can run', () => {
  const offered = buildAlgorithms(supportedAlgorithms());
  assert.ok(offered.kex.includes('diffie-hellman-group14-sha1'));
  assert.ok(offered.kex.includes('diffie-hellman-group1-sha1'));
  assert.ok(offered.cipher.includes('aes128-cbc'));
  assert.ok(offered.cipher.includes('3des-cbc'));
  assert.ok(offered.hmac.includes('hmac-sha1'));
  assert.ok(offered.serverHostKey.includes('ssh-rsa'));
  // Modern first: an old suite must never be preferred over a strong one.
  assert.ok(offered.kex.indexOf('curve25519-sha256') < offered.kex.indexOf('diffie-hellman-group14-sha1'));
  assert.ok(offered.cipher.indexOf('aes128-ctr') < offered.cipher.indexOf('aes128-cbc'));
  // Nothing offered that the installed ssh2 cannot execute.
  const supported = supportedAlgorithms();
  for (const name of offered.kex) assert.ok(supported.kex.includes(name), `${name} must be supported`);
  for (const name of offered.cipher) assert.ok(supported.cipher.includes(name), `${name} must be supported`);
  // No duplicates: ssh2 rejects a list that names an algorithm twice.
  assert.equal(new Set(offered.kex).size, offered.kex.length);
  assert.equal(new Set(offered.cipher).size, offered.cipher.length);
});

test.it('falls back to the supported list when nothing preferred survives', () => {
  // A future ssh2 that drops every legacy algorithm must not produce an empty
  // list; the supported list is used instead.
  assert.deepEqual(orderAlgorithms(['made-up-alg'], ['aes128-ctr']), ['aes128-ctr']);
  assert.deepEqual(orderAlgorithms(['made-up-alg'], []), []);
  assert.deepEqual(orderAlgorithms(['b', 'a'], ['a', 'b']), ['b', 'a']);
});

'use strict';
/**
 * Where the backend may listen.
 *
 * The default must stay loopback, a LAN bind must be an explicit operator
 * decision, and a wildcard must never be accepted even with that decision. These
 * are the rules the release checklist and the installer depend on, so they are
 * tested as pure functions rather than by starting a server.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { resolveListenHost, HostPolicyError } = require('../backend-dist/common/host-policy.js');

test.it('defaults to loopback when nothing is configured', () => {
  assert.deepEqual(resolveListenHost({}), { host: '127.0.0.1', lan: false });
});

test.it('accepts any loopback spelling without a flag', () => {
  for (const host of ['127.0.0.1', '::1', 'localhost']) {
    assert.deepEqual(resolveListenHost({ HYPERFAMILY_HOST: host }), { host, lan: false });
  }
});

test.it('refuses a LAN address without the explicit flag', () => {
  assert.throws(
    () => resolveListenHost({ HYPERFAMILY_HOST: '192.168.1.10' }),
    (error) => error instanceof HostPolicyError && /HYPERFAMILY_ALLOW_LAN=1/.test(error.message),
  );
});

test.it('accepts a named LAN address when the operator enabled it', () => {
  assert.deepEqual(resolveListenHost({ HYPERFAMILY_HOST: '192.168.1.10', HYPERFAMILY_ALLOW_LAN: '1' }), {
    host: '192.168.1.10',
    lan: true,
  });
});

test.it('never accepts a wildcard, even when enabled', () => {
  for (const host of ['0.0.0.0', '::', '']) {
    assert.throws(
      () => resolveListenHost({ HYPERFAMILY_HOST: host, HYPERFAMILY_ALLOW_LAN: '1' }),
      /wildcard|requires HYPERFAMILY_ALLOW_LAN/,
      `${host} must not be accepted`,
    );
  }
});

test.it('treats the flag value strictly', () => {
  assert.throws(
    () => resolveListenHost({ HYPERFAMILY_HOST: '192.168.1.10', HYPERFAMILY_ALLOW_LAN: 'true' }),
    /HYPERFAMILY_ALLOW_LAN=1/,
  );
});

/**
 * SSH algorithm ordering for network equipment.
 *
 * ssh2 only *offers* the modern algorithms by default (curve25519, ecdh,
 * group14-sha256, AES-GCM/CTR). Older infrastructure — Cisco IOS 12.x/15.0,
 * Comware 5, ProCurve, ArubaOS-Switch, RouterOS 6 — offers only the legacy set
 * (group14-sha1 / group1-sha1, ssh-rsa, aes128-cbc, 3des-cbc). With no overlap in
 * either direction the transport dies during negotiation, which is reported as
 * "no matching key exchange algorithm" and surfaces to the operator as
 * "SSH negotiation failed" even though the password was never tried.
 *
 * ssh2 still *implements* those legacy algorithms; they are merely not offered.
 * Offering them after every modern one keeps strong suites preferred and gives
 * old firmware something to agree on. Only algorithms the running ssh2 build
 * actually supports are listed, so nothing is offered that cannot be executed.
 */

import type { Algorithms } from 'ssh2';

export type SshAlgorithmLists = {
  kex: string[];
  cipher: string[];
  hmac: string[];
  serverHostKey: string[];
};

/**
 * Modern first, legacy last. The order is the preference order the client sends,
 * so a device that speaks both negotiates the strong suite.
 */
const PREFERRED_KEX = [
  'curve25519-sha256',
  'curve25519-sha256@libssh.org',
  'ecdh-sha2-nistp256',
  'ecdh-sha2-nistp384',
  'ecdh-sha2-nistp521',
  'diffie-hellman-group-exchange-sha256',
  'diffie-hellman-group16-sha512',
  'diffie-hellman-group15-sha512',
  'diffie-hellman-group14-sha256',
  // Legacy: required for IOS 12.x/15.0, Comware 5, ProCurve, RouterOS 6.
  'diffie-hellman-group14-sha1',
  'diffie-hellman-group-exchange-sha1',
  'diffie-hellman-group1-sha1',
];

const PREFERRED_HOST_KEY = [
  'ssh-ed25519',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'rsa-sha2-512',
  'rsa-sha2-256',
  // Legacy: the only format older firmware presents.
  'ssh-rsa',
  'ssh-dss',
];

const PREFERRED_CIPHER = [
  'aes128-gcm@openssh.com',
  'aes256-gcm@openssh.com',
  'chacha20-poly1305@openssh.com',
  'aes128-ctr',
  'aes192-ctr',
  'aes256-ctr',
  // Legacy: Cisco IOS < 15.1 and RouterOS 6 offer only CBC.
  'aes128-cbc',
  'aes192-cbc',
  'aes256-cbc',
  '3des-cbc',
];

const PREFERRED_MAC = [
  'hmac-sha2-256-etm@openssh.com',
  'hmac-sha2-512-etm@openssh.com',
  'hmac-sha1-etm@openssh.com',
  'hmac-sha2-256',
  'hmac-sha2-512',
  'hmac-sha1',
  // Legacy: still offered by old firmware, and it is what some devices pick
  // even when a stronger one is available.
  'hmac-sha1-96',
  'hmac-md5',
  'hmac-md5-96',
];

const unique = (values: string[]): string[] => values.filter((value, index) => values.indexOf(value) === index);

/**
 * Keep the preference order, drop anything this ssh2 build cannot run, and fall
 * back to the supported list in its own order when nothing preferred survives.
 */
export function orderAlgorithms(preferred: string[], supported: readonly string[]): string[] {
  const available = new Set(supported);
  const usable = unique(preferred).filter((name) => available.has(name));
  return usable.length > 0 ? usable : [...supported];
}

/**
 * The algorithm lists handed to ssh2. `supported` comes from ssh2's constants at
 * runtime so a future ssh2 that drops an old algorithm simply stops offering it
 * instead of failing every connection.
 */
export function buildAlgorithms(supported: Partial<SshAlgorithmLists>): {
  kex: string[];
  cipher: string[];
  hmac: string[];
  serverHostKey: string[];
} {
  return {
    kex: orderAlgorithms(PREFERRED_KEX, supported.kex ?? []),
    cipher: orderAlgorithms(PREFERRED_CIPHER, supported.cipher ?? []),
    hmac: orderAlgorithms(PREFERRED_MAC, supported.hmac ?? []),
    serverHostKey: orderAlgorithms(PREFERRED_HOST_KEY, supported.serverHostKey ?? []),
  };
}

/**
 * What the installed ssh2 can execute, read from its own constants module. The
 * module is not part of ssh2's public typings, so it is read defensively: if a
 * future version moves it, the caller gets empty lists and ssh2's own defaults
 * apply, which is the previous behaviour rather than a crash.
 */
export function supportedAlgorithms(): Partial<SshAlgorithmLists> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const constants = require('ssh2/lib/protocol/constants') as {
      SUPPORTED_KEX?: string[];
      SUPPORTED_CIPHER?: string[];
      SUPPORTED_MAC?: string[];
      SUPPORTED_SERVER_HOST_KEY?: string[];
    };
    return {
      kex: constants.SUPPORTED_KEX ?? [],
      cipher: constants.SUPPORTED_CIPHER ?? [],
      hmac: constants.SUPPORTED_MAC ?? [],
      serverHostKey: constants.SUPPORTED_SERVER_HOST_KEY ?? [],
    };
  } catch {
    return {};
  }
}

/**
 * Algorithms for a real connection attempt, with legacy suites appended. The
 * cast is confined to this boundary: ssh2's typings name the fields
 * (`hmac`, `serverHostKey`) and omit `ssh-dss`, while the runtime accepts both.
 */
export function switchAlgorithms(): Algorithms {
  return buildAlgorithms(supportedAlgorithms()) as unknown as Algorithms;
}

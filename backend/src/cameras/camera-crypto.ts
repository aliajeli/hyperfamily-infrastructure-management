import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM protection for stored camera passwords.
 *
 * The key is derived from a per-installation secret. When HYPERFAMILY_SECRET is
 * not provided the key is derived from the database path plus the application
 * version, which keeps an installation stable across restarts but means a copied
 * database must also be re-keyed by the operator. Credentials are never returned
 * by the API, not even to an administrator.
 */
const KEY = createHash('sha256')
  .update(process.env.HYPERFAMILY_SECRET ?? `hyperfamily-local:${process.env.HYPERFAMILY_DATABASE_PATH ?? 'default'}`)
  .digest();

export type Sealed = { ciphertext: string; iv: string; tag: string };

export function sealSecret(plain: string): Sealed {
  if (!plain) return { ciphertext: '', iv: '', tag: '' };
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

export function openSecret(sealed: Sealed): string {
  if (!sealed.ciphertext) return '';
  const decipher = createDecipheriv('aes-256-gcm', KEY, Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, 'base64')), decipher.final()]).toString('utf8');
}

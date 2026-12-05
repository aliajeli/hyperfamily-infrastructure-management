import { Client } from 'ssh2';
import type { Socket } from 'node:net';
import { classifySshError, SshError, type HostKey, toHostKey } from './ssh.client';

/**
 * Record a switch's configuration with an SSH file transfer, so a copy lives off
 * the device before a change.
 *
 * This path is deliberately separate from the command path: it needs an SFTP
 * subsystem the device may not offer, it is optional, and it is only used when
 * the adapter's own text output is not enough. Password authentication is the
 * only method used, mirrored from the stored credentials.
 */

export type RecordOptions = {
  host: string;
  port: number;
  username: string;
  password: string;
  hostKey: HostKey | null;
  /** The remote file to read, e.g. `flash:/running-config`. */
  remotePath: string;
  allowFirstUse?: boolean;
  timeoutMs?: number;
};

export type RecordResult = { content: string; hostKey: HostKey | null };

export class TransferUnsupported extends SshError {
  constructor(message: string) {
    super(message, 'protocol');
    this.name = 'TransferUnsupported';
  }
}

/** Download one file over SFTP. Rejects with `TransferUnsupported` when the device has no SFTP. */
export function recordRemoteConfig(options: RecordOptions): Promise<RecordResult> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  return new Promise<RecordResult>((resolve, reject) => {
    const client = new Client();
    let presented: HostKey | null = null;
    let settled = false;
    const finish = (error: Error | null, result?: RecordResult) => {
      if (settled) return;
      settled = true;
      client.end();
      if (error) reject(error);
      else resolve(result as RecordResult);
    };

    const timer = setTimeout(() => finish(new SshError('The file transfer timed out.', 'timeout')), timeoutMs);
    client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, done) => {
      done(prompts.map(() => options.password));
    });
    client.on('error', (error: Error & { level?: string }) => {
      clearTimeout(timer);
      finish(classifySshError(error));
    });
    client.on('ready', () => {
      client.sftp((error, sftp) => {
        if (error) {
          clearTimeout(timer);
          finish(new TransferUnsupported('The device did not offer an SFTP subsystem: ' + error.message));
          return;
        }
        const chunks: Buffer[] = [];
        const stream = sftp.createReadStream(options.remotePath);
        stream.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          if (Buffer.concat(chunks).length > 2 * 1024 * 1024) {
            stream.destroy();
            clearTimeout(timer);
            finish(new SshError('The configuration file is larger than 2 MB; it was not recorded.', 'protocol'));
          }
        });
        stream.on('error', (streamError: Error) => {
          clearTimeout(timer);
          finish(streamError.name === 'NoSuchPathError' || /no such file/i.test(streamError.message)
            ? new TransferUnsupported('The device has no file at ' + options.remotePath + '.')
            : classifySshError(streamError));
        });
        stream.on('close', () => {
          clearTimeout(timer);
          finish(null, { content: Buffer.concat(chunks).toString('utf8'), hostKey: presented });
        });
      });
    });

    try {
      client.connect({
        host: options.host,
        port: options.port,
        username: options.username,
        password: options.password,
        readyTimeout: 15_000,
        tryKeyboard: true,
        hostVerifier: (blob: Buffer) => {
          const key = toHostKey(blob);
          presented = key;
          if (!options.hostKey?.base64) {
            if (!options.allowFirstUse) {
              finish(new SshError('This device has no pinned host key.', 'hostkey'));
              return false;
            }
            return true;
          }
          return key.base64 === options.hostKey.base64;
        },
      });
    } catch (error) {
      clearTimeout(timer);
      finish(classifySshError(error as Error));
    }
  });
}

/** Kept for symmetry with the exec client so the two share a socket type. */
export type RecorderSocket = Socket;

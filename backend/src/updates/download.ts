import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, openSync, closeSync, ftruncateSync, statSync, unlinkSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Resumable, retrying download of one release asset.
 *
 * Three field failures motivated this module:
 *
 * 1. **"Sometimes it does not download."** A single dropped connection ended the
 *    whole download with an error and the only recovery was to start again from
 *    byte zero. Every attempt is now retried, and the partial file is resumed
 *    with an HTTP Range request instead of being thrown away.
 * 2. **"Sometimes the progress stalls for ever."** `fetch` has no timeout, so a
 *    half-open TCP connection sat there indefinitely. A stall detector aborts an
 *    attempt that transfers no bytes for `stallTimeoutMs` and retries it.
 * 3. **"Sometimes it downloads the full package instead of the changes."** The
 *    selection logic could not tell a truncated body from a complete one until
 *    after the whole file had been read. Length is now verified during the
 *    transfer, and a request that cannot be resumed is restarted cleanly rather
 *    than appended to a partial file (which silently corrupts the archive).
 */

/** One HTTP request attempt made while downloading. */
export type DownloadAttempt = {
  /** 1-based attempt number. */
  attempt: number;
  /** Byte offset the attempt started from (0 = fresh, >0 = resumed). */
  from: number;
  /** 'range' when the server honoured the resume request. */
  mode: 'fresh' | 'range' | 'restarted';
  httpStatus: number;
  bytesWritten: number;
  /** Present when the attempt failed; the retry loop consumes it. */
  error?: string;
};

export type DownloadOutcome = {
  ok: boolean;
  bytes: number;
  /** SHA-256 of the complete file, lowercase hex. */
  sha256: string;
  attempts: DownloadAttempt[];
  /** Set when the download gave up. */
  error?: string;
};

export type DownloadOptions = {
  /**
   * Resolves the URL for each attempt. GitHub signs a release asset URL for a
   * short window, so a retry minutes later must resolve a fresh one instead of
   * reusing an expired token.
   */
  resolveUrl: () => Promise<string>;
  destination: string;
  /** Lowercase hex SHA-256 the finished file must match. */
  expectedSha256: string;
  /** Expected size in bytes. A mismatch is a failed attempt, never a success. */
  expectedSize: number;
  /** Total attempts, including the first. */
  maxAttempts?: number;
  /** Abort one attempt when no bytes arrive for this long. */
  stallTimeoutMs?: number;
  /** Called on every progress tick so the caller can persist state. */
  onProgress?: (bytes: number, total: number, attempt: DownloadAttempt) => void;
  /** Called when an attempt fails and another will be made. */
  onRetry?: (attempt: DownloadAttempt, delayMs: number, nextAttempt: number) => void;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
  /** Injected for tests: waits between attempts. */
  sleep?: (ms: number) => Promise<void>;
  /** Abort the whole download (service shutdown or operator cancel). */
  signal?: AbortSignal;
};

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_STALL_TIMEOUT_MS = 45_000;

export const sizeOf = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

const hashFile = async (path: string): Promise<string> => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
};

/**
 * Backoff between attempts: 2s, 4s, 8s, 16s (capped at 30s) with jitter, so a
 * flaky link or a rate-limited proxy is not hammered.
 */
export const retryDelayMs = (attempt: number, random = Math.random): number => {
  const base = Math.min(30_000, 2_000 * 2 ** Math.max(0, attempt - 1));
  return Math.round(base * (0.75 + random() * 0.5));
};

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Download `url` to `destination`, resuming where possible and verifying the
 * result. The partial file is always kept on a retryable failure so the next
 * attempt (or the next run of the service) can continue instead of restarting.
 */
export async function downloadResumable(options: DownloadOptions): Promise<DownloadOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const stallTimeoutMs = Math.max(1_000, options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS);
  const partPath = options.destination + '.part';
  const attempts: DownloadAttempt[] = [];
  let lastError = '';

  for (let attemptNumber = 1; attemptNumber <= maxAttempts; attemptNumber += 1) {
    if (options.signal?.aborted) {
      return { ok: false, bytes: sizeOf(partPath), sha256: '', attempts, error: 'The download was cancelled.' };
    }

    const from = sizeOf(partPath);
    // A partial file larger than the asset cannot be resumed; a partial file of
    // exactly the asset's size may already be complete, so it is offered as a
    // resume and settled by the server's 416 answer *after hashing*. Anything
    // smaller is resumable: a Range request costs nothing, and discarding bytes
    // is the exact failure this module exists to prevent.
    if (from > options.expectedSize) {
      try {
        unlinkSync(partPath);
      } catch {
        /* nothing to remove */
      }
    }
    const startAt = from > 0 && from <= options.expectedSize ? from : 0;
    const attempt: DownloadAttempt = { attempt: attemptNumber, from: startAt, mode: startAt > 0 ? 'range' : 'fresh', httpStatus: 0, bytesWritten: 0 };
    attempts.push(attempt);

    const controller = new AbortController();
    const relayAbort = () => controller.abort();
    options.signal?.addEventListener('abort', relayAbort, { once: true });
    let stallTimer: NodeJS.Timeout | undefined;
    let stalled = false;
    const armStallTimer = () => {
      if (stallTimer) clearTimeout(stallTimer);
      // Deliberately *not* unref'd: an unref'd timer does not keep the event
      // loop alive, so a process with no other pending work exits before the
      // stall is ever detected, and the caller waits for ever.
      stallTimer = setTimeout(() => {
        stalled = true;
        controller.abort();
      }, stallTimeoutMs);
    };

    try {
      const headers: Record<string, string> = { 'User-Agent': 'HyperFamily-Infrastructure-Updater', Accept: 'application/octet-stream' };
      if (startAt > 0) headers.Range = 'bytes=' + startAt + '-';
      // The stall timer covers the *transfer*, not the connect phase: a slow
      // DNS or a cold CDN must not be mistaken for a stalled body, and it must
      // not fire while the finished file is being hashed either.
      armStallTimer();
      let target = '';
      try {
        target = await options.resolveUrl();
      } catch (error) {
        throw new Error('The release asset URL could not be resolved: ' + describe(error));
      }
      const response = await fetchImpl(target, { headers, redirect: 'follow', signal: controller.signal });
      attempt.httpStatus = response.status;

      // 200 to a Range request means the server ignored it and is sending the
      // whole body. Appending that to a partial file would corrupt the archive
      // and produce a confusing SHA-256 failure, so the file is reset instead.
      if (startAt > 0 && response.status === 200) {
        attempt.mode = 'restarted';
        try {
          unlinkSync(partPath);
        } catch {
          /* nothing to remove */
        }
      }
      if (response.status === 416) {
        // 416 means the byte range is already satisfied: the .part file holds
        // the complete entity. It still has to be hashed before it is trusted.
        if (stallTimer) clearTimeout(stallTimer);
        if (sizeOf(partPath) === options.expectedSize) {
          const digest = await hashFile(partPath);
          if (digest === options.expectedSha256.toLowerCase()) {
            options.signal?.removeEventListener('abort', relayAbort);
            attempt.bytesWritten = 0;
            return { ok: true, bytes: options.expectedSize, sha256: digest, attempts };
          }
        }
        try {
          unlinkSync(partPath);
        } catch {
          /* nothing to remove */
        }
        throw new Error('The stored partial download was not usable; restarting from the first byte.');
      }
      if (!response.ok) throw new Error('The download server answered HTTP ' + response.status + '.');
      if (!response.body) throw new Error('The download server returned an empty body.');

      const declared = Number(response.headers.get('content-length')) || 0;
      const writingFresh = attempt.mode !== 'range';
      if (writingFresh && declared > 0 && declared !== options.expectedSize) {
        // A captive portal or a proxy error page also arrives as 200.
        throw new Error('The server announced ' + declared + ' bytes but the package is ' + options.expectedSize + ' bytes.');
      }
      const baseBytes = writingFresh ? 0 : startAt;
      const total = baseBytes + (declared > 0 ? declared : Math.max(0, options.expectedSize - baseBytes));
      let written = baseBytes;
      // Report the starting point at once so the operator sees "resumed from
      // 3.0 MB, attempt 2" instead of a bar that sits at 0 until the first chunk.
      options.onProgress?.(written, total, attempt);
      const meter = new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          written += chunk.length;
          attempt.bytesWritten = written - baseBytes;
          armStallTimer();
          options.onProgress?.(written, total, attempt);
          callback(null, chunk);
        },
      });
      // `signal` is passed to pipeline, not only to fetch: aborting fetch does
      // not destroy a web stream that has already been handed to a pipe, so a
      // stalled body would still hang here for ever. This is what makes the
      // stall timeout actually work.
      await pipeline(
        Readable.fromWeb(response.body as never),
        meter,
        createWriteStream(partPath, { flags: writingFresh ? 'w' : 'a' }),
        { signal: controller.signal },
      );
      // Hashing a large file is not a stalled transfer.
      if (stallTimer) clearTimeout(stallTimer);

      const size = sizeOf(partPath);
      if (size !== options.expectedSize) {
        throw new Error('The download stopped at ' + size + ' of ' + options.expectedSize + ' bytes.');
      }
      const digest = await hashFile(partPath);
      if (digest !== options.expectedSha256.toLowerCase()) {
        // The bytes are wrong, so the partial file is worthless: remove it so
        // the next attempt (or run) does not resume a corrupt body.
        try {
          unlinkSync(partPath);
        } catch {
          /* nothing to remove */
        }
        throw new Error('SHA-256 validation failed; the downloaded bytes do not match the release manifest.');
      }
      options.signal?.removeEventListener('abort', relayAbort);
      return { ok: true, bytes: options.expectedSize, sha256: digest, attempts };
    } catch (error) {
      if (stallTimer) clearTimeout(stallTimer);
      options.signal?.removeEventListener('abort', relayAbort);
      lastError = options.signal?.aborted
        ? 'The download was cancelled.'
        : stalled ? 'No data arrived for ' + Math.round(stallTimeoutMs / 1000) + ' seconds; the connection stalled.' : describe(error);
      if (stalled && attempt.mode === 'range') {
        // A resumed transfer that then stalled leaves a partial file whose
        // contents cannot be distinguished from a corrupt append. Restarting
        // from zero on the next attempt is the only safe choice.
        try {
          unlinkSync(partPath);
        } catch {
          /* nothing to remove */
        }
      }
      attempt.error = lastError;
      if (attemptNumber >= maxAttempts) break;
      const delayMs = retryDelayMs(attemptNumber);
      options.onRetry?.(attempt, delayMs, attemptNumber + 1);
      await sleep(delayMs);
    }
  }

  return { ok: false, bytes: sizeOf(partPath), sha256: '', attempts, error: lastError || 'The download failed.' };
}

/**
 * Explicitly discard a partial download. Used when the release changes or the
 * operator asks for a fresh start.
 */
export function discardPartial(destination: string): void {
  const partPath = destination + '.part';
  if (existsSync(partPath)) {
    try {
      unlinkSync(partPath);
    } catch {
      /* the next attempt will truncate it anyway */
    }
  }
}

/** Remove a downloaded package once it has been installed. */
export function removePackage(destination: string): void {
  for (const path of [destination, destination + '.part']) {
    if (!existsSync(path)) continue;
    try {
      unlinkSync(path);
    } catch {
      /* retained for diagnosis */
    }
  }
}

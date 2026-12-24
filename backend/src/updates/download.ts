/**
 * Parallel, resumable download of one release asset.
 *
 * Three complaints drove this rewrite:
 *
 * 1. **"The download is very slow."** A single HTTP stream leaves the link mostly
 *    idle: one TCP connection does not fill a fast line, and a CDN throttles a single
 *    connection far below what the line can carry. The file is now split into byte
 *    ranges fetched over several connections at once (4 by default, 16 at most), each
 *    writing straight into its own offset of one pre-allocated file. Nothing is
 *    buffered in memory and nothing is re-assembled afterwards.
 * 2. **"The progress bar jumps from 0 to 100."** Progress was persisted to disk on
 *    *every* chunk, each write being a temp-file + rename; on a slow disk that cost
 *    more than the transfer, and a delayed sample made the bar leap. Samples are now
 *    coalesced (about 5 per second) and every sample is monotonic.
 * 3. **"It has to start over when the connection drops."** A worker that loses its
 *    connection re-requests *only its own remaining range*, so a dropped connection
 *    costs a few hundred kilobytes instead of tens of megabytes, and the bytes other
 *    workers already wrote stay valid.
 *
 * Fallbacks are deliberate rather than silent:
 *  - a server that ignores `Range` (200 response) or advertises none turns the
 *    download into a plain single stream, which is what a proxy that buffers the
 *    whole response gives you anyway;
 *  - a resumed file whose `.ranges` sidecar is missing cannot be trusted to be a
 *    prefix of the same bytes, so it is discarded instead of being hashed into a
 *    confusing checksum failure.
 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  existsSync,
  fstatSync,
  ftruncateSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadable } from 'node:stream/web';

/** One HTTP request made while downloading: a segment, or a whole-file attempt. */
export type DownloadAttempt = {
  /** 1-based attempt number of the segment or of the single stream. */
  attempt: number;
  /** Byte offset the attempt started from (0 = fresh, > 0 = resumed). */
  from: number;
  /** 'range' when the server honoured the resume request. */
  mode: 'fresh' | 'range' | 'restarted' | 'segment';
  httpStatus: number;
  bytesWritten: number;
  /** Present when the attempt failed; the retry loop consumes it. */
  error?: string;
  /** 0-based index of the worker when the attempt was a byte range. */
  segment?: number;
};

export type DownloadOutcome = {
  ok: boolean;
  bytes: number;
  /** SHA-256 of the complete file, lowercase hex. */
  sha256: string;
  attempts: DownloadAttempt[];
  /** How many connections actually carried bytes. */
  connections: number;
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
  /** Total attempts per segment (or for the single stream). */
  maxAttempts?: number;
  /** Abort one attempt when no bytes arrive for this long. */
  stallTimeoutMs?: number;
  /** Called on a coalesced progress tick so the caller can persist state. */
  onProgress?: (bytes: number, total: number, attempt: DownloadAttempt) => void;
  /** Called when an attempt fails and another will be made. */
  onRetry?: (attempt: DownloadAttempt, delayMs: number, nextAttempt: number) => void;
  /** Parallel connections to use. Defaults to 4, capped at 16. */
  connections?: number;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
  /** Injected for tests: waits between attempts. */
  sleep?: (ms: number) => Promise<void>;
  /** Abort the whole download (service shutdown or operator cancel). */
  signal?: AbortSignal;
};

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_STALL_TIMEOUT_MS = 45_000;
/** Samples per second for the progress callback. */
const PROGRESS_INTERVAL_MS = 200;
/** Below this size one connection is faster than the bookkeeping. */
const PARALLEL_THRESHOLD_BYTES = 1_500_000;
/** Each worker gets at least this many bytes; fewer, bigger segments beat many small ones. */
const MIN_SEGMENT_BYTES = 1_000_000;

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

/** How many connections this file should use. */
export function connectionCount(expectedSize: number, requested?: number): number {
  if (expectedSize < PARALLEL_THRESHOLD_BYTES) return 1;
  const cap = Math.min(16, Math.max(1, Math.floor(requested ?? 4)));
  const bySize = Math.max(1, Math.floor(expectedSize / MIN_SEGMENT_BYTES));
  return Math.max(1, Math.min(cap, bySize));
}

/** Split `total` bytes into `count` contiguous ranges. */
export function segmentRanges(total: number, count: number): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  const slice = Math.ceil(total / count);
  for (let start = 0; start < total; start += slice) {
    ranges.push({ start, end: Math.min(total, start + slice) - 1 });
  }
  return ranges;
}

/* --------------------------------------------------------------- sidecar */

/**
 * The `.ranges` sidecar records how far each worker got.
 *
 * Without it a partial file cannot be resumed safely: bytes can be missing from the
 * middle, and appending would produce a file of the right *size* with the wrong
 * contents — which only shows up as a checksum failure after the whole transfer.
 */
type RangeState = { total: number; writes: Record<string, number> };

const sidecarOf = (destination: string): string => destination + '.ranges';

const readSidecar = (destination: string, total: number): RangeState | null => {
  try {
    const parsed = JSON.parse(readFileSync(sidecarOf(destination), 'utf8')) as RangeState;
    if (!parsed || parsed.total !== total || typeof parsed.writes !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
};

const writeSidecar = (destination: string, state: RangeState): void => {
  try {
    writeFileSync(sidecarOf(destination), JSON.stringify(state), 'utf8');
  } catch {
    /* the next run simply starts from zero */
  }
};

const removeSidecar = (destination: string): void => {
  const path = sidecarOf(destination);
  if (!existsSync(path)) return;
  try {
    unlinkSync(path);
  } catch {
    /* nothing to remove */
  }
};

/* ------------------------------------------------------------- download */

/**
 * Download `url` to `destination`, in parallel where the server allows it, resuming
 * where possible and verifying the result before returning success.
 */
export async function downloadResumable(options: DownloadOptions): Promise<DownloadOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const stallTimeoutMs = Math.max(1_000, options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS);
  const partPath = options.destination + '.part';
  const attempts: DownloadAttempt[] = [];

  if (options.signal?.aborted) {
    return { ok: false, bytes: sizeOf(partPath), sha256: '', attempts, connections: 0, error: 'The download was cancelled.' };
  }

  // A file larger than the asset cannot be a prefix of it.
  if (sizeOf(partPath) > options.expectedSize) {
    try {
      unlinkSync(partPath);
    } catch {
      /* nothing to remove */
    }
    removeSidecar(options.destination);
  }

  const parallel = connectionCount(options.expectedSize, options.connections);
  const outcome = parallel > 1
    ? await downloadInParallel({ ...options, fetchImpl, sleep, maxAttempts, stallTimeoutMs, partPath, attempts, parallel })
    : await downloadSingleStream({ ...options, fetchImpl, sleep, maxAttempts, stallTimeoutMs, partPath, attempts });

  if (!outcome.ok) return outcome;

  /* ------------------------------------------------------------ verify */
  if (sizeOf(partPath) !== options.expectedSize) {
    return {
      ...outcome,
      ok: false,
      error: 'The download stopped at ' + sizeOf(partPath) + ' of ' + options.expectedSize + ' bytes.',
    };
  }
  const digest = await hashFile(partPath);
  if (digest !== options.expectedSha256.toLowerCase()) {
    // The bytes are wrong, so the partial file is worthless: remove it so the next
    // attempt does not resume a corrupt body. The sidecar goes with it, otherwise a
    // retry would resume ranges that are already known to be wrong.
    try {
      unlinkSync(partPath);
    } catch {
      /* nothing to remove */
    }
    removeSidecar(options.destination);
    return {
      ...outcome,
      ok: false,
      sha256: digest,
      error: 'SHA-256 validation failed; the downloaded bytes do not match the release manifest.',
    };
  }
  // The `.part` file is left in place on success: the caller promotes it, so a
  // verified download that fails to be promoted is still on disk for the retry.
  // The sidecar, however, is now meaningless — the file is complete and verified.
  removeSidecar(options.destination);
  return { ...outcome, ok: true, bytes: options.expectedSize, sha256: digest };
}

type Internal = DownloadOptions & {
  fetchImpl: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  maxAttempts: number;
  stallTimeoutMs: number;
  partPath: string;
  attempts: DownloadAttempt[];
  parallel?: number;
};

/**
 * One connection, appending to the `.part` file.
 *
 * Used for small files and whenever the server refuses ranges. Kept close to the
 * previous implementation because its resume behaviour is what makes a slow link
 * survive: the `.part` file is a plain prefix, so `Range: bytes=<size>-` is correct.
 */
async function downloadSingleStream(context: Internal): Promise<DownloadOutcome> {
  const { fetchImpl, sleep, maxAttempts, stallTimeoutMs, partPath, attempts, options } = { ...context, options: context };
  let lastError = '';
  let stalledAny = false;

  for (let attemptNumber = 1; attemptNumber <= maxAttempts; attemptNumber += 1) {
    if (context.signal?.aborted) {
      return { ok: false, bytes: sizeOf(partPath), sha256: '', attempts, connections: 0, error: 'The download was cancelled.' };
    }
    const from = sizeOf(partPath);
    const startAt = from > 0 && from <= context.expectedSize ? from : 0;
    const attempt: DownloadAttempt = {
      attempt: attemptNumber,
      from: startAt,
      mode: startAt > 0 ? 'range' : 'fresh',
      httpStatus: 0,
      bytesWritten: 0,
    };
    attempts.push(attempt);

    const controller = new AbortController();
    const relayAbort = () => controller.abort();
    context.signal?.addEventListener('abort', relayAbort, { once: true });
    let stallTimer: NodeJS.Timeout | undefined;
    let stalled = false;
    const armStallTimer = () => {
      if (stallTimer) clearTimeout(stallTimer);
      // Deliberately *not* unref'd: an unref'd timer does not keep the event loop
      // alive, so a process with no other pending work exits before the stall is
      // detected and the caller waits for ever.
      stallTimer = setTimeout(() => {
        stalled = true;
        controller.abort();
      }, stallTimeoutMs);
    };

    let fd = -1;
    try {
      const headers: Record<string, string> = {
        'User-Agent': 'HyperFamily-Infrastructure-Updater',
        Accept: 'application/octet-stream',
      };
      if (startAt > 0) headers.Range = 'bytes=' + startAt + '-';
      armStallTimer();
      let target = '';
      try {
        target = await options.resolveUrl();
      } catch (error) {
        throw new Error('The release asset URL could not be resolved: ' + describe(error));
      }
      const response = await fetchImpl(target, { headers, redirect: 'follow', signal: controller.signal });
      attempt.httpStatus = response.status;

      if (startAt > 0 && response.status === 200) {
        // The server ignored the Range header and is sending the whole body;
        // appending it would corrupt the archive.
        attempt.mode = 'restarted';
        try {
          unlinkSync(partPath);
        } catch {
          /* nothing to remove */
        }
      }
      if (response.status === 416) {
        if (stallTimer) clearTimeout(stallTimer);
        if (sizeOf(partPath) === context.expectedSize) {
          context.signal?.removeEventListener('abort', relayAbort);
          attempt.bytesWritten = 0;
          return { ok: true, bytes: context.expectedSize, sha256: '', attempts, connections: 1 };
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
      if (writingFresh && declared > 0 && declared !== context.expectedSize) {
        throw new Error(
          'The server announced ' + declared + ' bytes but the package is ' + context.expectedSize + ' bytes.',
        );
      }
      const baseBytes = writingFresh ? 0 : startAt;
      const total = baseBytes + (declared > 0 ? declared : Math.max(0, context.expectedSize - baseBytes));
      let written = baseBytes;
      options.onProgress?.(written, total, attempt);

      fd = openSync(partPath, writingFresh ? 'w' : 'a');
      const reader = (response.body as unknown as WebReadable<Uint8Array>).getReader();
      // Aborting the fetch does not tear down a body that has already been handed
      // over, so the reader is cancelled explicitly. Without this the stall timer
      // fired but the read kept waiting, and the transfer hung exactly as before.
      const cancelReader = () => {
        void reader.cancel().catch(() => undefined);
      };
      controller.signal.addEventListener('abort', cancelReader, { once: true });
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || !value.byteLength) continue;
          writeSync(fd, value, 0, value.byteLength);
          written += value.byteLength;
          attempt.bytesWritten = written - baseBytes;
          armStallTimer();
          options.onProgress?.(written, total, attempt);
        }
      } finally {
        controller.signal.removeEventListener('abort', cancelReader);
      }
      closeSync(fd);
      fd = -1;
      if (stallTimer) clearTimeout(stallTimer);
      if (written < context.expectedSize) {
        // A stream that simply ends early is a dropped connection, not a finished
        // download: it must be retried and resumed rather than accepted and then
        // rejected by the size check with no retry left.
        throw new Error('The download stopped at ' + written + ' of ' + context.expectedSize + ' bytes.');
      }
      context.signal?.removeEventListener('abort', relayAbort);
      return { ok: true, bytes: written, sha256: '', attempts, connections: 1 };
    } catch (error) {
      if (stallTimer) clearTimeout(stallTimer);
      context.signal?.removeEventListener('abort', relayAbort);
      if (fd >= 0) {
        try {
          closeSync(fd);
        } catch {
          /* already closed */
        }
      }
      lastError = context.signal?.aborted
        ? 'The download was cancelled.'
        : stalled
          ? 'No data arrived for ' + Math.round(stallTimeoutMs / 1000) + ' seconds; the connection stalled.'
          : describe(error);
      stalledAny = stalledAny || stalled;
      if (stalled && attempt.mode === 'range') {
        // A resumed transfer that stalled may have a corrupt tail.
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
  return {
    ok: false,
    bytes: sizeOf(partPath),
    sha256: '',
    attempts,
    connections: 1,
    error: lastError || 'The download failed.',
  };
}

/** Ask once whether the server honours byte ranges (206 to a one-byte range). */
async function probeRangeSupport(context: Internal): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const target = await context.resolveUrl();
    const response = await context.fetchImpl(target, {
      headers: { 'User-Agent': 'HyperFamily-Infrastructure-Updater', Range: 'bytes=0-0' },
      redirect: 'follow',
      signal: controller.signal,
    });
    // The body is not read: the answer to the question is the status code alone,
    // and cancelling the stream keeps the probe as cheap as one response header.
    void response.body?.cancel().catch(() => undefined);
    return response.status === 206;
  } catch {
    // An unreachable server is not a range problem; the first worker will report it
    // with its own error and its own retries.
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Read a whole response into memory, with the same stall guard as the streams. */
async function readWholeBody(response: Response, controller: AbortController, stallTimeoutMs: number): Promise<Buffer> {
  if (!response.body) throw new Error('The download server returned an empty body.');
  const reader = (response.body as unknown as WebReadable<Uint8Array>).getReader();
  let stallTimer: NodeJS.Timeout | undefined;
  const armStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      void reader.cancel().catch(() => undefined);
      controller.abort();
    }, stallTimeoutMs);
  };
  const chunks: Uint8Array[] = [];
  try {
    armStallTimer();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value);
      armStallTimer();
    }
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
  }
  return Buffer.concat(chunks);
}

/**
 * Many connections, one pre-allocated file, each worker writing its own byte range.
 *
 * Every worker owns a contiguous slice of the file, so no lock is needed: two
 * workers never touch the same bytes. A worker that falls behind is retried on its
 * own remaining range, not on the whole file.
 */
async function downloadInParallel(context: Internal): Promise<DownloadOutcome> {
  const { fetchImpl, sleep, maxAttempts, stallTimeoutMs, partPath, attempts, signal } = context;
  const total = context.expectedSize;
  const ranges = segmentRanges(total, context.parallel ?? 1);
  /**
   * Whether the server honours byte ranges is decided once, before any worker runs,
   * because a server that ignores them makes every worker except the first useless
   * and makes them all re-download the whole file. A one-byte probe is cheaper than
   * that: `206` means ranges work, anything else means one plain stream.
   */
  const rangesSupported = await probeRangeSupport(context);
  if (!rangesSupported) {
    return downloadSingleStream({ ...context, partPath, attempts });
  }
  const state = readSidecar(context.destination, total) ?? { total, writes: {} };

  // The file is created (and, when it is a fresh start, sized) once, before any
  // worker runs, so every worker can write at an absolute offset. The sidecar is
  // what makes the file resumable: without it, missing bytes in the middle are
  // invisible and the file would be "complete" at the wrong moment.
  const resumable = sizeOf(partPath) > 0 && existsSync(sidecarOf(context.destination));
  const existed = resumable && sizeOf(partPath) === total;
  const fd = openSync(partPath, existed ? 'r+' : 'w+');
  if (!existed) {
    ftruncateSync(fd, total);
    for (const key of Object.keys(state.writes)) delete state.writes[key];
    writeSidecar(context.destination, state);
  }
  const initialSize = fstatSync(fd).size;

  // Each worker owns a different byte range. Its local "written" count starts at
  // zero, so reporting that number directly under-counts a parallel transfer
  // (four workers each report at most one quarter of the package). Keep one
  // byte counter per range and publish their sum as the global transfer progress.
  const workerProgress = ranges.map((range, index) => {
    const length = range.end - range.start + 1;
    return existed ? Math.min(state.writes[String(index)] ?? 0, length) : 0;
  });
  const totalWritten = () => workerProgress.reduce((sum, bytes) => sum + bytes, 0);
  const progress = makeProgressReporter({
    total,
    onProgress: context.onProgress,
    partPath,
  });

  let connections = 0;
  const failures: string[] = [];

  await Promise.all(
    ranges.map(async (range, index) => {
      const key = String(index);
      // Only a file that was truncated to the full size can be resumed; anything else
      // is a leftover single-stream partial and is rewritten from the first byte.
      let written = workerProgress[index];
      // Counted per worker, once, the first time it actually carries bytes: the
      // number is reported to the operator as "connections used".
      let counted = written > 0;
      if (counted) connections += 1;
      let attemptNumber = 0;
      while (written < range.end - range.start + 1) {
        if (signal?.aborted) return;
        attemptNumber += 1;
        if (attemptNumber > maxAttempts) {
          failures.push('Segment ' + (index + 1) + ' could not be completed after ' + maxAttempts + ' attempts.');
          return;
        }
        const from = range.start + written;
        const end = range.end;
        const attempt: DownloadAttempt = {
          attempt: attemptNumber,
          from,
          mode: written > 0 ? 'range' : 'segment',
          httpStatus: 0,
          bytesWritten: 0,
          segment: index,
        };
        attempts.push(attempt);
        const controller = new AbortController();
        const relayAbort = () => controller.abort();
        signal?.addEventListener('abort', relayAbort, { once: true });
        let stallTimer: NodeJS.Timeout | undefined;
        let stalled = false;
        const armStallTimer = () => {
          if (stallTimer) clearTimeout(stallTimer);
          stallTimer = setTimeout(() => {
            stalled = true;
            controller.abort();
          }, stallTimeoutMs);
        };
        try {
          const target = await context.resolveUrl();
          // Stated as an explicit byte range: a server that ignores it answers 200
          // and the whole-file body is detected below instead of being written into
          // the middle of the file.
          armStallTimer();
          const response = await fetchImpl(target, {
            headers: {
              'User-Agent': 'HyperFamily-Infrastructure-Updater',
              Accept: 'application/octet-stream',
              ...(rangesSupported ? { Range: 'bytes=' + from + '-' + end } : {}),
            },
            redirect: 'follow',
            signal: controller.signal,
          });
          attempt.httpStatus = response.status;
          /**
           * A server that ignores `Range` answers 200 with the whole body, and that
           * can only be honoured by one worker: the first, which writes the whole
           * file. Every other worker yields, and the ones after it have nothing left
           * to do. This is what turns a proxy that buffers the entire response into a
           * working (if single-stream) download instead of a corrupt file.
           */
          if (response.status === 200 && from > 0) {
            if (index !== 0) return;
            const whole = await readWholeBody(response, controller, stallTimeoutMs);
            if (whole.byteLength !== context.expectedSize) {
              throw new Error(
                'The server announced ' + whole.byteLength + ' bytes but the package is ' + context.expectedSize + ' bytes.',
              );
            }
            writeSync(fd, whole, 0, whole.byteLength, 0);
            written = whole.byteLength;
            // A proxy that ignores Range has now supplied the entire file. Replace
            // the segment counters with that complete body so later worker samples
            // cannot make the aggregate exceed the package size.
            workerProgress.fill(0);
            workerProgress[0] = whole.byteLength;
            counted = true;
            connections = Math.max(connections, 1);
            progress.report(totalWritten(), attempt);
            return;
          }
          if (response.status === 416 && written > 0) {
            // The range is already satisfied; nothing left to fetch for this worker.
            written = range.end - range.start + 1;
            workerProgress[index] = written;
            progress.report(totalWritten(), attempt);
            break;
          }
          if (!response.ok) throw new Error('The download server answered HTTP ' + response.status + '.');
          if (!response.body) throw new Error('The download server returned an empty body.');
          const reader = (response.body as unknown as WebReadable<Uint8Array>).getReader();
          const cancelReader = () => {
            void reader.cancel().catch(() => undefined);
          };
          controller.signal.addEventListener('abort', cancelReader, { once: true });
          let position = from;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || !value.byteLength) continue;
            // Never write past the slice this worker owns.
            const room = Math.min(value.byteLength, end - position + 1);
            if (room <= 0) break;
            writeSync(fd, value, 0, room, position);
            position += room;
            written += room;
            workerProgress[index] = written;
            attempt.bytesWritten += room;
            state.writes[key] = written;
            if (!counted) {
              counted = true;
              connections += 1;
            }
            armStallTimer();
            progress.report(totalWritten(), attempt);
          }
          controller.signal.removeEventListener('abort', cancelReader);
          if (stallTimer) clearTimeout(stallTimer);
          signal?.removeEventListener('abort', relayAbort);
          if (position <= end) {
            throw new Error('The connection closed before the byte range was complete.');
          }
        } catch (error) {
          if (stallTimer) clearTimeout(stallTimer);
          signal?.removeEventListener('abort', relayAbort);
          attempt.error = signal?.aborted
            ? 'The download was cancelled.'
            : stalled
              ? 'No data arrived for ' + Math.round(stallTimeoutMs / 1000) + ' seconds; the connection stalled.'
              : describe(error);
          if (attemptNumber <= maxAttempts) {
            const delayMs = retryDelayMs(attemptNumber);
            context.onRetry?.(attempt, delayMs, attemptNumber + 1);
            await sleep(delayMs);
          }
        }
      }
    }),
  );

  progress.flush();
  try {
    closeSync(fd);
  } catch {
    /* already closed */
  }
  writeSidecar(context.destination, state);

  if (failures.length) {
    return {
      ok: false,
      bytes: sizeOf(partPath),
      sha256: '',
      attempts,
      connections: Math.max(1, connections),
      error: failures[0],
    };
  }
  return {
    ok: true,
    bytes: initialSize === total ? total : Math.min(total, sizeOf(partPath)),
    sha256: '',
    attempts,
    connections: Math.max(1, connections),
  };
}

/**
 * Coalesced, monotonic progress.
 *
 * The download can report thousands of chunks per second; persisting every one of
 * them wrote the status file just as often and made the page's bar lurch. Samples are
 * limited to ~5 per second, and a sample lower than the previous one is dropped, so
 * the bar can never go backwards in the middle of a transfer.
 */
function makeProgressReporter(options: {
  total: number;
  partPath: string;
  onProgress?: DownloadOptions['onProgress'];
}) {
  let lastAt = 0;
  let highest = 0;
  let pendingBytes = 0;
  let pending: DownloadAttempt | null = null;
  const emit = (bytes: number, attempt: DownloadAttempt) => {
    const measurable = Math.min(options.total, bytes);
    highest = Math.max(highest, measurable);
    options.onProgress?.(highest, options.total, attempt);
  };
  return {
    report(bytes: number, attempt: DownloadAttempt): void {
      const now = Date.now();
      pending = attempt;
      // Preserve the newest coalesced value even when this sample falls inside
      // the 200 ms write window. flush() must publish the latest received bytes,
      // not merely repeat the last value that happened to be emitted.
      pendingBytes = Math.max(pendingBytes, Math.min(options.total, bytes));
      if (now - lastAt < PROGRESS_INTERVAL_MS) return;
      lastAt = now;
      emit(pendingBytes, pending);
    },
    flush(): void {
      if (!pending) return;
      emit(pendingBytes, pending);
    },
  };
}

/**
 * Explicitly discard a partial download and its resume sidecar. Used when the
 * release changes or the operator asks for a fresh start.
 */
export function discardPartial(destination: string): void {
  for (const path of [destination + '.part', sidecarOf(destination)]) {
    if (!existsSync(path)) continue;
    try {
      unlinkSync(path);
    } catch {
      /* the next attempt will truncate it anyway */
    }
  }
}

/** Remove a downloaded package once it has been installed. */
export function removePackage(destination: string): void {
  discardPartial(destination);
  if (!existsSync(destination)) return;
  try {
    unlinkSync(destination);
  } catch {
    /* retained for diagnosis */
  }
}

/**
 * Remove every release package in `directory` except the one that is needed now.
 *
 * The complaint: "the old release files stay and waste disk space". Each release
 * left a package-<tag>.zip behind, and nothing ever deleted it — tens of megabytes
 * per update, for ever. The package that is about to be installed is kept; every
 * other `package-*.zip` (and its `.part` / `.ranges` leftovers) is removed.
 */
export function purgeOldPackages(directory: string, keepPath: string): { removed: string[]; freedBytes: number } {
  const removed: string[] = [];
  let freedBytes = 0;
  let entries: string[] = [];
  try {
    entries = readdirSyncNames(directory);
  } catch {
    return { removed, freedBytes };
  }
  for (const name of entries) {
    const isPackage = /^package-.*\.zip(\.part|\.ranges)?$/.test(name);
    if (!isPackage) continue;
    const full = joinPath(directory, name);
    if (full === keepPath || full === keepPath + '.part' || full === keepPath + '.ranges') continue;
    const size = sizeOf(full);
    try {
      unlinkSync(full);
      removed.push(name);
      freedBytes += size;
    } catch {
      /* a locked file is retried on the next update */
    }
  }
  return { removed, freedBytes };
}

/* Kept local so this module does not import `node:path` for two calls. */
function readdirSyncNames(directory: string): string[] {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { readdirSync } = require('node:fs') as typeof import('node:fs');
  return readdirSync(directory);
}

function joinPath(directory: string, name: string): string {
  return directory.endsWith('/') || directory.endsWith('\\')
    ? directory + name
    : directory + (process.platform === 'win32' ? '\\' : '/') + name;
}

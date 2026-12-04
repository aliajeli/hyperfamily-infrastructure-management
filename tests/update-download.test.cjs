'use strict';
/**
 * The update downloader, tested against failures that happen in the field.
 *
 * Three reported symptoms drive these tests:
 *
 *   "sometimes it does not download"            -> a dropped connection must be
 *                                                  retried and resumed, not lost
 *   "sometimes it does not install"             -> a truncated file must never be
 *                                                  reported as downloaded
 *   "sometimes it downloads the whole file"     -> selection and its explanation
 *                                                  must be explicit, and the full
 *                                                  package must be requestable
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { downloadResumable, retryDelayMs, sizeOf, discardPartial } = require('../backend-dist/updates/download');
const { checksumFrom, downloadMessage, selectUpdatePackage, deltaBaseAccepts } = require('../backend-dist/updates/updates.service');

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-download-'));
  return { dir, destination: path.join(dir, 'package.zip'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** Body of `size` bytes with a recognisable pattern. */
const body = (size, seed = 7) => Buffer.from(Array.from({ length: size }, (_, index) => (index * seed) % 251));

/**
 * A fetch stand-in. `script` is one entry per attempt:
 *   { send: n }                 send n bytes then drop the connection
 *   { status: 416 }             byte range already satisfied
 *   { ignoreRange: true }       answer 200 to a Range request (whole body)
 *   { fail: 'message' }         reject like a network error
 */
function fakeFetch(payload, script) {
  const calls = [];
  let index = 0;
  const impl = async (url, init) => {
    const step = script[Math.min(index, script.length - 1)];
    index += 1;
    const rangeHeader = init?.headers?.Range;
    const from = rangeHeader ? Number(/bytes=(\d+)-/.exec(rangeHeader)[1]) : 0;
    calls.push({ url, range: rangeHeader ?? null, from });
    if (step.fail) {
      const error = new Error(step.fail);
      throw error;
    }
    if (step.status === 416) {
      return new Response(null, { status: 416 });
    }
    const honourRange = from > 0 && !step.ignoreRange;
    const chunk = honourRange ? payload.subarray(from) : payload;
    const limit = typeof step.send === 'number' ? Math.min(step.send, chunk.length) : chunk.length;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(chunk.subarray(0, limit));
        controller.close();
      },
    });
    // A real server answers 206 Partial Content to a Range request; the
    // difference matters, because a 200 means "here is everything" and the
    // downloader must restart rather than append.
    // `declared` models an honest server whose connection drops mid-body: the
    // announced length is the real one, fewer bytes actually arrive.
    const declared = step.declared ?? chunk.length;
    return new Response(stream, {
      status: honourRange ? 206 : 200,
      headers: { 'content-length': String(declared) },
    });
  };
  return { impl, calls };
}

const baseOptions = (destination, payload, overrides = {}) => ({
  resolveUrl: async () => 'https://cdn.example.invalid/asset',
  destination,
  expectedSha256: sha256(payload),
  expectedSize: payload.length,
  stallTimeoutMs: 1_000,
  maxAttempts: 4,
  sleep: async () => {},
  ...overrides,
});

test('a dropped transfer is retried and resumed, not restarted', async () => {
  const w = workspace();
  try {
    const payload = body(300 * 1024);
    const summary = [];
    // First attempt delivers 200 KB then drops; the second resumes and finishes.
    const { impl, calls } = fakeFetch(payload, [{ send: 200 * 1024 }, {}]);
    const outcome = await downloadResumable({
      ...baseOptions(w.destination, payload),
      fetchImpl: impl,
      onRetry: (attempt, delay, next) => summary.push({ attempt: attempt.attempt, next, from: attempt.from }),
    });

    assert.equal(outcome.ok, true);
    assert.equal(outcome.bytes, payload.length);
    assert.equal(outcome.attempts.length, 2);
    assert.equal(calls[1].range, 'bytes=' + 200 * 1024 + '-', 'the second attempt must resume from the partial file');
    assert.equal(summary.length, 1);
    assert.equal(outcome.attempts[1].from, 200 * 1024, 'the retry starts at the byte the first attempt reached');
    assert.equal(outcome.attempts[1].mode, 'range', 'the retry is a Range request, not a fresh GET');
    assert.equal(fs.readFileSync(w.destination + '.part').length, payload.length);
  } finally {
    w.cleanup();
  }
});

test('a partial file is kept after the last failure so a retry can resume it', async () => {
  const w = workspace();
  try {
    const payload = body(400 * 1024);
    // Every attempt announces the true size and then drops after 100 KB, so the
    // download can never complete but each attempt makes progress.
    const { impl } = fakeFetch(payload, [{ declared: payload.length, send: 100 * 1024 }]);
    const outcome = await downloadResumable({
      ...baseOptions(w.destination, payload, { maxAttempts: 3 }),
      fetchImpl: impl,
    });
    assert.equal(outcome.ok, false);
    assert.match(outcome.error, /stopped at|bytes/i);
    assert.ok(sizeOf(w.destination + '.part') > 0, 'the partial download must survive a retryable failure');
    assert.equal(fs.existsSync(w.destination), false, 'an incomplete file must never look downloaded');
  } finally {
    w.cleanup();
  }
});

test('a stalled connection is aborted instead of hanging for ever', async () => {
  const w = workspace();
  try {
    const payload = body(64 * 1024);
    let attempt = 0;
    const outcome = await downloadResumable({
      ...baseOptions(w.destination, payload, { maxAttempts: 2, stallTimeoutMs: 300 }),
      fetchImpl: async () => {
        attempt += 1;
        if (attempt === 1) {
          // Never sends a byte and never closes: only the abort can end this.
          const stream = new ReadableStream({ start() { /* stays open */ } });
          return new Response(stream, { status: 200, headers: { 'content-length': String(payload.length) } });
        }
        return new Response(new ReadableStream({
          start(c) { c.enqueue(payload); c.close(); },
        }), { status: 200, headers: { 'content-length': String(payload.length) } });
      },
    });
    assert.equal(outcome.ok, true, 'the stalled attempt must be retried');
    assert.equal(outcome.attempts.length, 2);
    assert.match(outcome.attempts[0].error, /stalled/i);
  } finally {
    w.cleanup();
  }
});

test('a server that ignores the range request restarts cleanly instead of corrupting the file', async () => {
  const w = workspace();
  try {
    const payload = body(300 * 1024);
    // Leave a partial file behind, as a previous run would.
    fs.writeFileSync(w.destination + '.part', payload.subarray(0, 200 * 1024));
    const { impl, calls } = fakeFetch(payload, [{ ignoreRange: true }]);
    const outcome = await downloadResumable({ ...baseOptions(w.destination, payload), fetchImpl: impl });

    assert.equal(outcome.ok, true);
    assert.equal(calls[0].from, 200 * 1024, 'the resume offset was offered');
    assert.equal(outcome.attempts[0].mode, 'restarted', 'a 200 answer to a Range request must reset the file');
    assert.equal(fs.readFileSync(w.destination + '.part').length, payload.length);
  } finally {
    w.cleanup();
  }
});

test('a wrong body is rejected by checksum, and the corrupt partial is not resumed', async () => {
  const w = workspace();
  try {
    const payload = body(64 * 1024);
    const wrong = body(64 * 1024, 11);
    const outcome = await downloadResumable({
      ...baseOptions(w.destination, payload, { maxAttempts: 2 }),
      fetchImpl: async () => new Response(new ReadableStream({
        start(c) { c.enqueue(wrong); c.close(); },
      }), { status: 200, headers: { 'content-length': String(wrong.length) } }),
    });
    assert.equal(outcome.ok, false);
    assert.match(outcome.error, /SHA-256/i);
    assert.equal(fs.existsSync(w.destination), false);
    assert.equal(sizeOf(w.destination + '.part'), 0, 'a corrupt body must not be kept for a resume');
  } finally {
    w.cleanup();
  }
});

test('a wrong content-length is caught before the bytes are trusted', async () => {
  const w = workspace();
  try {
    const payload = body(32 * 1024);
    const outcome = await downloadResumable({
      ...baseOptions(w.destination, payload, { maxAttempts: 1 }),
      fetchImpl: async () => new Response(new ReadableStream({
        start(c) { c.enqueue(payload); c.close(); },
      }), { status: 200, headers: { 'content-length': '1024' } }),
    });
    assert.equal(outcome.ok, false);
    assert.match(outcome.error, /announced/i);
  } finally {
    w.cleanup();
  }
});

test('a completed partial file is accepted through a 416 response, but still hashed', async () => {
  const w = workspace();
  try {
    const payload = body(300 * 1024);
    fs.writeFileSync(w.destination + '.part', payload);
    const { impl } = fakeFetch(payload, [{ status: 416 }]);
    const outcome = await downloadResumable({ ...baseOptions(w.destination, payload), fetchImpl: impl });
    assert.equal(outcome.ok, true);
    assert.equal(outcome.sha256, sha256(payload));
  } finally {
    w.cleanup();
  }
});

test('backoff grows with the attempt and stays bounded', () => {
  const delay = (attempt) => retryDelayMs(attempt, () => 0.5);
  assert.ok(delay(1) < delay(2));
  assert.ok(delay(2) < delay(3));
  assert.ok(delay(9) <= 30_000, 'the delay is capped');
  assert.ok(delay(1) >= 1_000, 'the first retry waits long enough to matter');
});

test('the checksum manifest match is exact, never a suffix of another asset', () => {
  const sums = [
    'a'.repeat(64) + '  HyperFamily-Infrastructure-Delta-x64.zip',
    'b'.repeat(64) + '  HyperFamily-Infrastructure-Payload-x64.zip',
    'c'.repeat(64) + '  DELTA-INFO.json',
  ].join('\r\n');
  assert.equal(checksumFrom(sums, 'DELTA-INFO.json'), 'c'.repeat(64));
  assert.equal(checksumFrom(sums, 'HyperFamily-Infrastructure-Delta-x64.zip'), 'a'.repeat(64));
  assert.equal(checksumFrom(sums, 'HyperFamily-Infrastructure-Delta-x64.zip.part'), undefined);
  assert.equal(checksumFrom('not a manifest', 'DELTA-INFO.json'), undefined);
});

test('the progress message says which attempt and whether it resumed', () => {
  assert.match(downloadMessage('delta', 1, 5, 'fresh'), /incremental changes/);
  assert.match(downloadMessage('full', 1, 5, 'fresh'), /full update package/);
  assert.match(downloadMessage('delta', 2, 5, 'range'), /resuming, attempt 2 of 5/);
  assert.match(downloadMessage('delta', 2, 5, 'restarted'), /attempt 2 of 5/);
});

test('the full package is selected when the delta cannot apply, and says why', () => {
  const release = {
    tag_name: '0.8.0-develop.9',
    assets: [
      { name: 'HyperFamily-Infrastructure-Payload-x64.zip', size: 90_000_000, browser_download_url: 'u' },
      { name: 'HyperFamily-Infrastructure-Delta-x64.zip', size: 280_000, browser_download_url: 'u' },
    ],
  };
  const info = {
    baseVersion: '0.8.0-develop.1',
    targetVersion: '0.8.0-develop.9',
    assetName: 'HyperFamily-Infrastructure-Delta-x64.zip',
    size: 280_000,
    sha256: 'f'.repeat(64),
  };
  // The workstation is one release behind the delta's base, so it must take the
  // full package — this is the "it downloaded everything" case made explicit.
  const selected = selectUpdatePackage(release, '0.8.0-develop.0', info);
  assert.equal(selected.type, 'full');
  assert.equal(deltaBaseAccepts(info.baseVersion, '0.8.0-develop.0'), false);
  // On the exact base, the delta is used and is tiny.
  const delta = selectUpdatePackage(release, info.baseVersion, info);
  assert.equal(delta.type, 'delta');
  assert.equal(delta.totalSize, 280_000);
});

test('discarding a partial download removes only the .part file', () => {
  const w = workspace();
  try {
    fs.writeFileSync(w.destination + '.part', 'partial');
    fs.writeFileSync(w.destination, 'complete');
    discardPartial(w.destination);
    assert.equal(fs.existsSync(w.destination + '.part'), false);
    assert.equal(fs.existsSync(w.destination), true);
  } finally {
    w.cleanup();
  }
});

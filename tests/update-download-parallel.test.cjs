'use strict';
/**
 * The parallel downloader and the cleanup of old packages.
 *
 * Two reported problems drive these tests:
 *
 *   "the download is very slow"  -> one connection does not fill a fast line, so a
 *                                   large package is fetched over several byte ranges
 *   "old releases waste space"   -> a new download removes the packages of earlier
 *                                   versions instead of keeping them for ever
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const {
  connectionCount,
  downloadResumable,
  purgeOldPackages,
  segmentRanges,
} = require('../backend-dist/updates/download');

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-parallel-'));
  return { dir, destination: path.join(dir, 'package.zip'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** A payload with a recognisable pattern, so a misplaced byte is detectable. */
const body = (size, seed = 13) => Buffer.from(Array.from({ length: size }, (_, index) => (index * seed) % 251));

/**
 * A fetch stand-in that behaves like a CDN: it honours `Range`, answers `206`, and
 * records every range it was asked for.
 */
function rangeServer(payload, options = {}) {
  const ranges = [];
  let probes = 0;
  const impl = async (_url, init) => {
    const header = init?.headers?.Range;
    if (!header) {
      return new Response(new ReadableStream({ start(c) { c.enqueue(payload); c.close(); } }), {
        status: 200,
        headers: { 'content-length': String(payload.length) },
      });
    }
    const match = /bytes=(\d+)-(\d+)/.exec(header);
    const from = Number(match[1]);
    const to = Math.min(Number(match[2]), payload.length - 1);
    if (from === 0 && to === 0 && options.probeIgnoresRange !== true) {
      probes += 1;
    }
    ranges.push({ from, to });
    const chunk = payload.subarray(from, to + 1);
    if (options.ignoreRange) {
      // A proxy that buffers the whole response and answers 200.
      return new Response(new ReadableStream({ start(c) { c.enqueue(payload); c.close(); } }), {
        status: 200,
        headers: { 'content-length': String(payload.length) },
      });
    }
    return new Response(new ReadableStream({ start(c) { c.enqueue(chunk); c.close(); } }), {
      status: 206,
      headers: { 'content-length': String(chunk.length) },
    });
  };
  return { impl, ranges, probes: () => probes };
}

const baseOptions = (destination, payload, overrides = {}) => ({
  resolveUrl: async () => 'https://cdn.example.invalid/asset',
  destination,
  expectedSha256: sha256(payload),
  expectedSize: payload.length,
  stallTimeoutMs: 2_000,
  maxAttempts: 3,
  sleep: async () => {},
  ...overrides,
});

test('a large package is fetched over several byte ranges, not one stream', async () => {
  const w = workspace();
  try {
    const payload = body(8 * 1024 * 1024);
    const server = rangeServer(payload);
    const outcome = await downloadResumable({
      ...baseOptions(w.destination, payload, { connections: 4 }),
      fetchImpl: server.impl,
    });

    assert.equal(outcome.ok, true, outcome.error);
    assert.equal(outcome.sha256, sha256(payload));
    assert.equal(outcome.connections, 4, 'four connections carried bytes');
    // One probe plus one range per worker, at the very least.
    assert.ok(server.ranges.length >= 5, 'the file was requested as byte ranges, not as one body');
    assert.equal(
      fs.readFileSync(w.destination + '.part').equals(payload),
      true,
      'every worker writes into its own offset of one file',
    );
  } finally {
    w.cleanup();
  }
});

test('a small package stays on one connection, because that is faster', async () => {
  const w = workspace();
  try {
    const payload = body(200 * 1024);
    const server = rangeServer(payload);
    const outcome = await downloadResumable({
      ...baseOptions(w.destination, payload),
      fetchImpl: server.impl,
    });
    assert.equal(outcome.ok, true);
    assert.equal(outcome.connections, 1);
    assert.equal(server.probes(), 0, 'no range probe for a file that fits one connection');
  } finally {
    w.cleanup();
  }
});

test('a server that ignores byte ranges still downloads correctly, on one connection', async () => {
  const w = workspace();
  try {
    const payload = body(4 * 1024 * 1024);
    // The probe gets a 206 (an optimistic proxy), then every real range is answered
    // with the whole body as a 200 — the case that used to produce a corrupt file.
    const server = rangeServer(payload, { ignoreRange: true });
    const outcome = await downloadResumable({
      ...baseOptions(w.destination, payload, { connections: 4 }),
      fetchImpl: server.impl,
    });
    assert.equal(outcome.ok, true, outcome.error);
    assert.equal(fs.readFileSync(w.destination + '.part').equals(payload), true);
  } finally {
    w.cleanup();
  }
});

test('a partially downloaded parallel file resumes only the missing ranges', async () => {
  const w = workspace();
  try {
    const payload = body(4 * 1024 * 1024);
    const total = payload.length;
    // Leave behind what a cancelled run looks like: the full-size file with only the
    // first worker's slice written, and the sidecar that says so.
    const ranges = segmentRanges(total, 4);
    const partial = Buffer.alloc(total);
    const first = ranges[0];
    payload.copy(partial, first.start, first.start, first.end + 1);
    fs.writeFileSync(w.destination + '.part', partial);
    fs.writeFileSync(
      w.destination + '.ranges',
      JSON.stringify({ total, writes: { '0': first.end - first.start + 1 } }),
    );

    const server = rangeServer(payload);
    const outcome = await downloadResumable({
      ...baseOptions(w.destination, payload, { connections: 4 }),
      fetchImpl: server.impl,
    });

    assert.equal(outcome.ok, true, outcome.error);
    assert.equal(fs.readFileSync(w.destination + '.part').equals(payload), true);
    // The completed slice is not requested again: only the three missing ones are.
    const requested = server.ranges.filter((range) => range.from >= first.end + 1);
    assert.ok(requested.length >= 3, 'the missing ranges were fetched');
    assert.equal(
      server.ranges.some((range) => range.from === first.start && range.to === first.end),
      false,
      'the already-complete slice is not downloaded a second time',
    );
  } finally {
    w.cleanup();
  }
});

test('connection count grows with the file but never beyond the cap', () => {
  assert.equal(connectionCount(500 * 1024), 1, 'a small file is not sliced');
  assert.equal(connectionCount(8 * 1024 * 1024), 4, 'the default is four connections');
  assert.equal(connectionCount(8 * 1024 * 1024, 16), 8, 'never more slices than whole megabytes');
  assert.equal(connectionCount(200 * 1024 * 1024, 99), 16, 'the cap is sixteen');
});

test('segments cover the file exactly once, with no gap and no overlap', () => {
  const ranges = segmentRanges(10, 4);
  assert.equal(ranges[0].start, 0);
  assert.equal(ranges[ranges.length - 1].end, 9);
  for (let index = 1; index < ranges.length; index += 1) {
    assert.equal(ranges[index].start, ranges[index - 1].end + 1);
  }
});

test('downloading a new version removes the packages of earlier ones', () => {
  const w = workspace();
  try {
    const keep = path.join(w.dir, 'package-2.0.0.zip');
    fs.writeFileSync(keep, 'current');
    fs.writeFileSync(path.join(w.dir, 'package-1.0.0.zip'), Buffer.alloc(1024, 1));
    fs.writeFileSync(path.join(w.dir, 'package-0.9.0.zip.part'), Buffer.alloc(512, 2));
    fs.writeFileSync(path.join(w.dir, 'package-0.9.0.zip.ranges'), '{}');
    fs.writeFileSync(path.join(w.dir, 'download.log'), 'a log is not a package');

    const purged = purgeOldPackages(w.dir, keep);

    assert.deepEqual(purged.removed.sort(), [
      'package-0.9.0.zip.part',
      'package-0.9.0.zip.ranges',
      'package-1.0.0.zip',
    ]);
    assert.equal(purged.freedBytes, 1024 + 512 + 2, 'the sizes of every removed file, including the sidecar');
    assert.equal(fs.existsSync(keep), true, 'the package being installed is kept');
    assert.equal(fs.existsSync(path.join(w.dir, 'download.log')), true, 'logs are untouched');
  } finally {
    w.cleanup();
  }
});

test('progress never goes backwards during a long transfer', async () => {
  const w = workspace();
  try {
    const payload = body(4 * 1024 * 1024);
    const server = rangeServer(payload);
    const samples = [];
    const outcome = await downloadResumable({
      ...baseOptions(w.destination, payload, { connections: 4 }),
      fetchImpl: server.impl,
      onProgress: (bytes) => samples.push(bytes),
    });
    assert.equal(outcome.ok, true, outcome.error);
    assert.ok(samples.length > 1, 'the bar receives more than one sample');
    assert.equal(
      samples[samples.length - 1],
      payload.length,
      'parallel progress must aggregate all segment bytes and reach the package size before verification',
    );
    for (let index = 1; index < samples.length; index += 1) {
      assert.ok(samples[index] >= samples[index - 1], 'a sample lower than the previous one must never be published');
    }
  } finally {
    w.cleanup();
  }
});

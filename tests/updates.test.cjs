'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { appendBoundedLog, redactSensitiveText, recoverPersistedUpdate, resolveHelperExitState, selectUpdatePackage } = require('../backend-dist/updates/updates.service');
const { mkdtempSync, readFileSync, rmSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const fullName = 'HyperFamily-Infrastructure-Payload-x64.zip';
const deltaName = 'HyperFamily-Infrastructure-Delta-x64.zip';
const release = {
  tag_name: '0.6.3-develop.123',
  assets: [
    { name: fullName, size: 800, browser_download_url: 'https://example.invalid/full' },
    { name: deltaName, size: 120, browser_download_url: 'https://example.invalid/delta' }
  ]
};
const deltaInfo = {
  baseVersion: '0.6.2-develop.456',
  targetVersion: '0.6.3-develop.123',
  assetName: deltaName,
  size: 120,
  sha256: 'a'.repeat(64)
};

test('selects the delta package only when the installed base version exactly matches', () => {
  const selected = selectUpdatePackage(release, deltaInfo.baseVersion, deltaInfo);
  assert.equal(selected.type, 'delta');
  assert.equal(selected.asset.name, deltaName);
  assert.equal(selected.totalSize, 120);
});

test('falls back to the full payload when the workstation skipped a release', () => {
  const selected = selectUpdatePackage(release, '0.6.1-develop.100', deltaInfo);
  assert.equal(selected.type, 'full');
  assert.equal(selected.asset.name, fullName);
  assert.equal(selected.totalSize, 800);
});

test('falls back to full payload when delta metadata is inconsistent', () => {
  const selected = selectUpdatePackage(release, deltaInfo.baseVersion, { ...deltaInfo, sha256: 'invalid' });
  assert.equal(selected.type, 'full');
});

test('converts an interrupted persisted download into a retryable error', () => {
  const result = recoverPersistedUpdate({ state: 'downloading', updatedAt: new Date().toISOString() }, false);
  assert.equal(result.state, 'error');
  assert.match(result.message, /download was interrupted/i);
});

test('keeps installation active while its detached helper process is alive', () => {
  const original = { state: 'installing', helperPid: 1234, updatedAt: new Date().toISOString() };
  assert.equal(recoverPersistedUpdate(original, true), original);
});

test('recovers a stale installation lock when its helper process has exited', () => {
  const result = recoverPersistedUpdate({ state: 'installing', helperPid: 1234, updatedAt: new Date().toISOString() }, false);
  assert.equal(result.state, 'error');
  assert.match(result.message, /no longer running/i);
});

test('keeps a starting installation active while the child process PID is being assigned', () => {
  const now = Date.now();
  const starting = { state: 'installing', phase: 'starting', updatedAt: new Date(now - 500).toISOString() };
  assert.equal(recoverPersistedUpdate(starting, false, now), starting);
});

test('recovers a starting installation after the helper startup grace period expires', () => {
  const now = Date.now();
  const starting = { state: 'installing', phase: 'starting', updatedAt: new Date(now - 31_000).toISOString() };
  const result = recoverPersistedUpdate(starting, false, now);
  assert.equal(result.state, 'error');
  assert.match(result.message, /no longer running/i);
});

test('records a non-zero helper exit as a retryable failure with the exit code', () => {
  const result = resolveHelperExitState({ state: 'installing', phase: 'starting', updatedAt: new Date().toISOString() }, 17);
  assert.equal(result.state, 'error');
  assert.equal(result.phase, 'helper-exit');
  assert.match(result.message, /exit code 17/i);
});

test('does not overwrite a helper-reported terminal failure with a generic exit error', () => {
  const failed = { state: 'error', phase: 'failed', message: 'Archive validation failed.', updatedAt: new Date().toISOString() };
  assert.equal(resolveHelperExitState(failed, 1), failed);
});

test('does not turn a completed helper into a failure when its process exits', () => {
  const completed = { state: 'completed', phase: 'completed', message: 'Health check passed.', updatedAt: new Date().toISOString() };
  assert.equal(resolveHelperExitState(completed, 0), completed);
});


test('redacts common credential fields, authorization headers and bearer tokens', () => {
  const input = 'password=secret123 "password":"json-secret" Authorization: Bearer abc.def token:xyz api_key="private" https://host/path?access_token=hidden';
  const safe = redactSensitiveText(input);
  for (const secret of ['secret123', 'json-secret', 'abc.def', 'xyz', 'private', 'hidden']) assert.equal(safe.includes(secret), false);
  assert.match(safe, /\[REDACTED\]/);
});

test('bounds updater logs and rotates the previous log before appending', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hyperfamily-updater-log-'));
  const logPath = join(directory, 'helper.log');
  try {
    appendBoundedLog(logPath, 'A'.repeat(90) + '\n', 128);
    appendBoundedLog(logPath, 'B'.repeat(90) + '\n', 128);
    assert.ok(statSync(logPath).size <= 128);
    assert.ok(statSync(logPath + '.1').size <= 128);
    assert.match(readFileSync(logPath, 'utf8'), /B{20,}/);
    assert.match(readFileSync(logPath + '.1', 'utf8'), /A{20,}/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { recoverPersistedUpdate, selectUpdatePackage } = require('../backend-dist/updates/updates.service');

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

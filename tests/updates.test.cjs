'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { appendBoundedLog, redactSensitiveText, recoverPersistedUpdate, resolveHelperExitState, selectUpdatePackage, normalizeChannel, releaseMatchesChannel, deltaBaseAccepts } = require('../backend-dist/updates/updates.service');
const { createScheduledTaskXml, deleteWindowsScheduledTask, launchWindowsScheduledTask } = require('../backend-dist/updates/windows-update-task');
const { existsSync, mkdtempSync, readFileSync, rmSync, statSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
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



test('escapes Task Scheduler XML and Windows command-line arguments safely', () => {
  const xml = createScheduledTaskXml({
    executable: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    args: ['-File', 'C:\\Program Files\\HyperFamily\\apply update.ps1', '-Value', 'quote " and & angle <'],
    workingDirectory: 'C:\\Program Files\\HyperFamily'
  });
  assert.match(xml, /<RunLevel>HighestAvailable<\/RunLevel>/);
  // The principal deliberately omits UserId/LogonType: /RU SYSTEM supplies them,
  // and spelling them out fails real registration. Verified by the Windows CI
  // job, which registers and runs this task.
  assert.doesNotMatch(xml, /<LogonType>/);
  assert.doesNotMatch(xml, /<UserId>/);
  assert.match(xml, /&amp;/);
  assert.match(xml, /&lt;/);
  assert.match(xml, /&quot;/);
});

test('runs the updater as a SYSTEM scheduled task that survives its Node parent (Windows)', {
  skip: process.platform !== 'win32'
}, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'hyperfamily-scheduled-helper-'));
  const marker = join(directory, 'survived.txt');
  const taskName = '\\HyperFamily-Infrastructure-Update-Test-' + process.pid + '-' + Date.now();
  t.after(async () => {
    deleteWindowsScheduledTask(taskName);
    const cleanupDeadline = Date.now() + 10_000;
    while (Date.now() < cleanupDeadline) {
      try {
        rmSync(directory, { recursive: true, force: true });
        if (!existsSync(directory)) return;
      } catch (error) {
        if (error?.code !== 'EBUSY' && error?.code !== 'EPERM') throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  });

  const powershell = join(process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const markerLiteral = "'" + marker.replace(/'/g, "''") + "'";
  const command = [
    '$ErrorActionPreference = "Stop"',
    'Start-Sleep -Seconds 3',
    '[IO.File]::WriteAllText(' + markerLiteral + ', [Security.Principal.WindowsIdentity]::GetCurrent().Name)'
  ].join('; ');
  const encodedCommand = Buffer.from(command, 'utf16le').toString('base64');
  const modulePath = require.resolve('../backend-dist/updates/windows-update-task');
  const helperArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedCommand];
  const launcher = [
    'const { launchWindowsScheduledTask } = require(' + JSON.stringify(modulePath) + ');',
    'launchWindowsScheduledTask({',
    '  taskName: ' + JSON.stringify(taskName) + ',',
    '  executable: ' + JSON.stringify(powershell) + ',',
    '  args: ' + JSON.stringify(helperArgs) + ',',
    '  workingDirectory: ' + JSON.stringify(directory) + ',',
    '  temporaryDirectory: ' + JSON.stringify(directory),
    '});'
  ].join('\n');

  const launch = spawnSync(process.execPath, ['-e', launcher], {
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true
  });
  assert.equal(launch.error, undefined, launch.error?.message);
  assert.equal(launch.status, 0, launch.stderr || 'Task Scheduler helper launcher did not exit successfully.');

  const deadline = Date.now() + 15_000;
  while (!existsSync(marker) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.equal(existsSync(marker), true,
    'SYSTEM scheduled task did not survive its Node parent process.');
  assert.equal(readFileSync(marker, 'utf8').trim().toLowerCase(), 'nt authority\\system',
    'The scheduled updater must run under LocalSystem, not the interactive test account.');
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

test('the console channel "stable" is the production channel "main"', () => {
  assert.equal(normalizeChannel('stable'), 'main');
  assert.equal(normalizeChannel('develop'), 'develop');
  assert.throws(() => normalizeChannel('nightly'), /stable, beta or develop/);
});

test('a production workstation is never offered a prerelease', () => {
  const developRelease = { tag_name: '0.7.2-develop.47080593031', prerelease: true, draft: false };
  const productionRelease = { tag_name: '0.6.3', prerelease: false, draft: false };
  const draftRelease = { tag_name: '0.6.4', prerelease: false, draft: true };
  assert.equal(releaseMatchesChannel(developRelease, 'main'), false);
  assert.equal(releaseMatchesChannel(productionRelease, 'main'), true);
  assert.equal(releaseMatchesChannel(draftRelease, 'main'), false);
  assert.equal(releaseMatchesChannel(developRelease, 'develop'), true);
  assert.equal(releaseMatchesChannel(developRelease, 'beta'), false);
  assert.equal(releaseMatchesChannel({ tag_name: '0.7.0-beta.1', prerelease: true, draft: false }, 'beta'), true);
});

test('a delta only applies to the exact payload it was built against', () => {
  // A delta is a file-level diff, so any other installed version makes it
  // undefined. Only a leading `v` differs between the stable and prerelease
  // tag shapes.
  assert.equal(deltaBaseAccepts('v0.8.0', '0.8.0'), true);
  assert.equal(deltaBaseAccepts('0.8.0-beta.47178129513', '0.8.0-beta.47178129513'), true);
  assert.equal(deltaBaseAccepts('v0.7.5', '0.7.4'), false, 'one release behind still needs the full package');
  assert.equal(deltaBaseAccepts('v0.7.5', '0.8.0'), false);
  assert.equal(deltaBaseAccepts('0.8.0-beta.1', '0.8.0'), false);
  assert.equal(deltaBaseAccepts('', '0.7.5'), false);

  const release = {
    tag_name: 'v0.8.0',
    prerelease: false,
    draft: false,
    html_url: 'https://example.invalid',
    created_at: new Date().toISOString(),
    assets: [
      { name: 'HyperFamily-Infrastructure-Payload-x64.zip', size: 500, browser_download_url: 'https://example.invalid/p.zip' },
      { name: 'HyperFamily-Infrastructure-Delta-x64.zip', size: 100, browser_download_url: 'https://example.invalid/d.zip' },
    ],
  };
  const deltaInfo = {
    baseVersion: 'v0.7.5',
    targetVersion: 'v0.8.0',
    assetName: 'HyperFamily-Infrastructure-Delta-x64.zip',
    size: 100,
    sha256: 'a'.repeat(64),
  };
  assert.equal(selectUpdatePackage(release, '0.7.5', deltaInfo).type, 'delta');
  assert.equal(selectUpdatePackage(release, 'v0.7.5', deltaInfo).type, 'delta');
  assert.equal(selectUpdatePackage(release, '0.7.4', deltaInfo).type, 'full');
});

test('each channel only ever sees its own builds', () => {
  const develop = { tag_name: '0.8.0-develop.47178129513', prerelease: true, draft: false };
  const beta = { tag_name: '0.8.0-beta.47178129513', prerelease: true, draft: false };
  const stable = { tag_name: 'v0.8.0', prerelease: false, draft: false };
  assert.equal(releaseMatchesChannel(develop, 'develop'), true);
  assert.equal(releaseMatchesChannel(develop, 'beta'), false, 'a beta workstation never receives a develop build');
  assert.equal(releaseMatchesChannel(beta, 'beta'), true);
  assert.equal(releaseMatchesChannel(beta, 'develop'), false);
  assert.equal(releaseMatchesChannel(stable, 'main'), true);
  assert.equal(releaseMatchesChannel(beta, 'main'), false);
  assert.equal(releaseMatchesChannel(stable, 'beta'), false, 'beta is for candidates, not the shipped version');
});

test('an install survives the service restart it causes, and is not declared failed', () => {
  // Paths are derived from HYPERFAMILY_DATABASE_PATH at construction time.
  const { mkdtempSync, writeFileSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const directory = mkdtempSync(join(tmpdir(), 'hyperfamily-recovery-'));
  const previous = process.env.HYPERFAMILY_DATABASE_PATH;
  process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'hyperfamily-web.sqlite');
  const statusPath = join(directory, 'update-status.json');
  const { UpdatesService } = require('../backend-dist/updates/updates.service');
  try {
    // The helper is mid-install and alive (it is this very process): exactly the
    // situation after the helper restarted the Windows Service.
    writeFileSync(statusPath, JSON.stringify({
      state: 'installing', phase: 'health-check', percent: 95, version: '9.9.9',
      helperPid: process.pid, updatedAt: new Date().toISOString(),
      message: 'The new service is running; waiting for its health check.',
    }));
    assert.equal(new UpdatesService().publicStatus().state, 'installing',
      'a live helper must not be reported as a failed install');

    // A helper that really is gone must still be reported, otherwise a crashed
    // install would leave the page spinning for ever.
    writeFileSync(statusPath, JSON.stringify({
      state: 'installing', phase: 'health-check', percent: 95, version: '9.9.9',
      helperPid: 0x7ffffff, updatedAt: new Date().toISOString(), message: 'waiting',
    }));
    assert.equal(new UpdatesService().publicStatus().state, 'error');
  } finally {
    if (previous === undefined) delete process.env.HYPERFAMILY_DATABASE_PATH;
    else process.env.HYPERFAMILY_DATABASE_PATH = previous;
  }
});

test('a cross-channel base still applies when the installed build matches it exactly', () => {
  const { selectUpdatePackage, deltaBaseAccepts } = require('../backend-dist/updates/updates.service');
  // A beta release can be diffed against a develop payload (publish-release.ps1
  // falls back when a channel has no predecessor). The delta names that develop
  // tag as its base; an installed develop build of the same commit is the same
  // tree, so the delta applies — but only to that exact version string.
  const release = {
    tag_name: '0.8.1-beta.100',
    assets: [
      { name: 'HyperFamily-Infrastructure-Payload-x64.zip', size: 88_442_173 },
      { name: 'HyperFamily-Infrastructure-Delta-x64.zip', size: 290_000 },
    ],
  };
  const deltaInfo = {
    baseVersion: '0.8.1-develop.99',
    targetVersion: '0.8.1-beta.100',
    assetName: 'HyperFamily-Infrastructure-Delta-x64.zip',
    size: 290_000,
    sha256: 'a'.repeat(64),
  };
  assert.equal(selectUpdatePackage(release, '0.8.1-develop.99', deltaInfo).type, 'delta');
  // Any other installed version still falls back to the full package: guessing
  // here would produce a corrupt release.
  assert.equal(selectUpdatePackage(release, '0.8.0-develop.98', deltaInfo).type, 'full');
  assert.equal(selectUpdatePackage(release, '1.0.0', deltaInfo).type, 'full');
  assert.equal(deltaBaseAccepts('0.8.1-develop.99', '0.8.1-develop.99'), true);
});

test('publishes helper-written install progress and completion to existing SSE clients', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const directory = mkdtempSync(join(tmpdir(), 'hyperfamily-helper-status-stream-'));
  const previousPath = process.env.HYPERFAMILY_DATABASE_PATH;
  const previousDisable = process.env.HYPERFAMILY_DISABLE_UPDATE_CHECK;
  process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'hyperfamily-web.sqlite');
  process.env.HYPERFAMILY_DISABLE_UPDATE_CHECK = '1';
  const statusPath = join(directory, 'update-status.json');
  const baseTime = Date.now();
  const writeStatus = (state, phase, percent, offset) => writeFileSync(statusPath, JSON.stringify({
    state, phase, percent, version: '9.9.9', helperPid: process.pid,
    updatedAt: new Date(baseTime + offset).toISOString(),
    message: phase,
  }));
  let service;
  let subscription;
  try {
    writeStatus('installing', 'installing', 55, 0);
    const { UpdatesService } = require('../backend-dist/updates/updates.service');
    service = new UpdatesService();
    const snapshots = [];
    subscription = service.events().subscribe(({ data }) => snapshots.push(data));

    writeStatus('installing', 'staging', 65, 2_000);
    const progressDeadline = Date.now() + 4_000;
    while (!snapshots.some(item => item.phase === 'staging' && item.percent === 65) && Date.now() < progressDeadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(snapshots.some(item => item.phase === 'staging' && item.percent === 65),
      'an external helper progress write must be forwarded to the existing EventSource connection');

    writeStatus('completed', 'completed', 100, 4_000);
    const completionDeadline = Date.now() + 4_000;
    while (!snapshots.some(item => item.state === 'completed') && Date.now() < completionDeadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(snapshots.some(item => item.state === 'completed'),
      'the old page must receive completion after the new service has started');
  } finally {
    subscription?.unsubscribe();
    service?.onModuleDestroy();
    if (previousPath === undefined) delete process.env.HYPERFAMILY_DATABASE_PATH;
    else process.env.HYPERFAMILY_DATABASE_PATH = previousPath;
    if (previousDisable === undefined) delete process.env.HYPERFAMILY_DISABLE_UPDATE_CHECK;
    else process.env.HYPERFAMILY_DISABLE_UPDATE_CHECK = previousDisable;
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a finished installation is acknowledged once instead of trapping the page', () => {
  // The helper writes `completed`. Nothing cleared it, so every visit to the
  // Updates page saw a finished install, said "Installed - reloading" and reloaded
  // itself again, and Check/Download were unreachable.
  const { acknowledgeCompleted } = require('../backend-dist/updates/updates.service');
  const completed = {
    state: 'completed', phase: 'completed', percent: 100, version: '0.9.0',
    channel: 'beta', message: 'The new version is installed.', updatedAt: new Date().toISOString(),
  };
  const cleared = acknowledgeCompleted(completed);
  assert.equal(cleared.state, 'idle');
  assert.match(cleared.message, /installed/);
  // Any other state is left exactly as it is: acknowledging must never hide a
  // real error or cancel a running download.
  for (const state of ['idle', 'downloading', 'downloaded', 'error', 'installing']) {
    const unchanged = { ...completed, state };
    assert.deepEqual(acknowledgeCompleted(unchanged), unchanged);
  }
});

test('the hourly automatic check asks the right channel and never clobbers an operation', () => {
  const {
    autoCheckTargetChannel,
    autoCheckCanRecord,
    autoCheckDue,
    AUTO_CHECK_INTERVAL_MS,
  } = require('../backend-dist/updates/updates.service');

  // A fresh install has no recorded channel: the service follows the default
  // the Updates page shows, which is the develop channel.
  assert.equal(autoCheckTargetChannel(undefined), 'develop');
  assert.equal(autoCheckTargetChannel({}), 'develop');
  // The operator's recorded choice is honoured, including the console's alias.
  assert.equal(autoCheckTargetChannel({ channel: 'beta' }), 'beta');
  assert.equal(autoCheckTargetChannel({ channel: 'main' }), 'main');
  // A corrupted status file must never silently move a production workstation
  // to a prerelease channel; the unknown value is rejected.
  assert.throws(() => autoCheckTargetChannel({ channel: 'nightly' }), /Channel must be/);

  // Background checks may only own a resting status. Everything the operator
  // started — a download, an install, the completed notice — stays untouched.
  for (const state of ['idle', 'current', 'available']) {
    assert.equal(autoCheckCanRecord({ state }), true, state + ' may be recorded');
  }
  for (const state of ['downloading', 'downloaded', 'installing', 'completed', 'error']) {
    assert.equal(autoCheckCanRecord({ state }), false, state + ' must not be overwritten');
  }

  // Cadence: due when never run, due after an hour, not due before it.
  const now = Date.parse('2026-12-19T12:00:00.000Z');
  assert.equal(autoCheckDue(null, now), true);
  assert.equal(autoCheckDue('not-a-date', now), true);
  assert.equal(autoCheckDue(new Date(now - 60_000).toISOString(), now), false);
  assert.equal(autoCheckDue(new Date(now - AUTO_CHECK_INTERVAL_MS).toISOString(), now), true);
  assert.ok(AUTO_CHECK_INTERVAL_MS === 60 * 60 * 1000, 'the check runs hourly');
});

test('an automatic check records its timestamp without touching an offline error state', async () => {
  const { mkdtempSync, writeFileSync, rmSync, readFileSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const directory = mkdtempSync(join(tmpdir(), 'hyperfamily-autocheck-'));
  const previousPath = process.env.HYPERFAMILY_DATABASE_PATH;
  const previousDisable = process.env.HYPERFAMILY_DISABLE_UPDATE_CHECK;
  process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'hyperfamily-web.sqlite');
  delete process.env.HYPERFAMILY_DISABLE_UPDATE_CHECK;
  try {
    const { UpdatesService } = require('../backend-dist/updates/updates.service');
    // A failed manual download must survive the background check: the operator
    // needs the resume button, not a silent "update available" over it.
    writeFileSync(join(directory, 'update-status.json'), JSON.stringify({
      state: 'error', phase: 'download', message: 'The transfer stopped.',
      updatedAt: new Date().toISOString(),
    }));
    const service = new UpdatesService();
    // The check is stubbed offline so the assertion does not depend on GitHub
    // being reachable from the machine that runs the suite.
    service.check = async () => { throw new Error('offline'); };
    await service.runAutoCheck();
    const status = service.publicStatus();
    assert.equal(status.state, 'error');
    assert.equal(status.phase, 'download');
    assert.equal(typeof status.lastAutoCheckAt, 'string');
    assert.ok(Date.parse(status.lastAutoCheckAt) > 0);
    service.onModuleDestroy();
    const persisted = JSON.parse(readFileSync(join(directory, 'update-status.json'), 'utf8'));
    assert.equal(persisted.state, 'error');
  } finally {
    if (previousPath === undefined) delete process.env.HYPERFAMILY_DATABASE_PATH;
    else process.env.HYPERFAMILY_DATABASE_PATH = previousPath;
    if (previousDisable === undefined) delete process.env.HYPERFAMILY_DISABLE_UPDATE_CHECK;
    else process.env.HYPERFAMILY_DISABLE_UPDATE_CHECK = previousDisable;
    rmSync(directory, { recursive: true, force: true });
  }
});

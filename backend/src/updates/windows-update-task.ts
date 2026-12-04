import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

export type ScheduledTaskRequest = {
  taskName: string;
  executable: string;
  args: string[];
  workingDirectory: string;
  temporaryDirectory: string;
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** The account the update helper runs as; must match the task principal. */
const SYSTEM_ACCOUNT = 'NT AUTHORITY\\SYSTEM';

export function quoteWindowsArgument(value: string): string {
  if (value.length > 0 && !/[\s"]/u.test(value)) return value;

  let result = '"';
  let backslashes = 0;
  for (const character of value) {
    if (character === '\\') {
      backslashes += 1;
      continue;
    }
    if (character === '"') {
      result += '\\'.repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
      continue;
    }
    result += '\\'.repeat(backslashes) + character;
    backslashes = 0;
  }
  result += '\\'.repeat(backslashes * 2) + '"';
  return result;
}

export function createScheduledTaskXml(request: Pick<ScheduledTaskRequest, 'executable' | 'args' | 'workingDirectory'>): string {
  const argumentsValue = request.args.map(quoteWindowsArgument).join(' ');
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    '    <Description>HyperFamily Infrastructure update helper. Runs independently from the Windows Service lifecycle.</Description>',
    '  </RegistrationInfo>',
    '  <Triggers />',
    '  <Principals>',
    '    <Principal id="Author">',
    // A <Principal> without <UserId> and <LogonType> is not a valid task
    // definition, and schtasks does *not* fill them in from /RU SYSTEM: Windows
    // answers "The parameter is incorrect. (14,8):UserId:" and no task is
    // registered. That is one of the two reasons an update sometimes refused to
    // install at all.
    '      <UserId>S-1-5-18</UserId>',
    '      <LogonType>ServiceAccount</LogonType>',
    '      <RunLevel>HighestAvailable</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <AllowHardTerminate>false</AllowHardTerminate>',
    '    <StartWhenAvailable>true</StartWhenAvailable>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>true</Hidden>',
    '    <ExecutionTimeLimit>PT3H</ExecutionTimeLimit>',
    '    <Priority>7</Priority>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    '      <Command>' + escapeXml(request.executable) + '</Command>',
    '      <Arguments>' + escapeXml(argumentsValue) + '</Arguments>',
    '      <WorkingDirectory>' + escapeXml(request.workingDirectory) + '</WorkingDirectory>',
    '    </Exec>',
    '  </Actions>',
    '</Task>'
  ].join('\n');
}

function validateTaskName(taskName: string): void {
  if (!/^\\HyperFamily-Infrastructure-Update-[A-Za-z0-9._-]{1,100}$/.test(taskName)) {
    throw new Error('Invalid HyperFamily update task name.');
  }
}

function getSchtasksPath(): string {
  return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'schtasks.exe');
}

function runSchtasksOnce(args: string[], operation: string): { status: number | null; detail: string; error?: Error } {
  const result = spawnSync(getSchtasksPath(), args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000
  });
  const detail = [result.stdout, result.stderr].filter(Boolean).join('\n').trim().slice(-1600);
  return { status: result.status, detail, error: result.error ?? undefined };
}

/**
 * Task Scheduler can answer with a transient sharing violation when another
 * Task Scheduler instance is mid-write (common on a freshly booted machine, or
 * while a previous one-shot task is still being cleaned up). Retrying a few
 * times turns a spurious "it just did not install" into a normal install.
 */
function runSchtasks(args: string[], operation: string): void {
  let last: { status: number | null; detail: string; error?: Error } = { status: null, detail: '' };
  for (let attempt = 1; attempt <= 3; attempt++) {
    last = runSchtasksOnce(args, operation);
    if (last.error) {
      throw new Error('Task Scheduler ' + operation + ' could not be started: ' + last.error.message);
    }
    if (last.status === 0) return;
    const retryable = /sharing violation|being used by another process|RPC|0x80070020|0x80070005/i.test(last.detail);
    if (!retryable || attempt === 3) break;
    sleepSyncMs(400 * attempt);
  }
  throw new Error('Task Scheduler ' + operation + ' failed (exit code ' + (last.status ?? 'unknown') + ').' + (last.detail ? ' ' + last.detail : ''));
}

/** A blocking pause between schtasks attempts; the helper launch is synchronous by design. */
function sleepSyncMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function deleteWindowsScheduledTask(taskName: string): boolean {
  validateTaskName(taskName);
  const result = spawnSync(getSchtasksPath(), ['/Delete', '/TN', taskName, '/F'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000
  });
  return !result.error && result.status === 0;
}

export function launchWindowsScheduledTask(request: ScheduledTaskRequest): { taskName: string } {
  validateTaskName(request.taskName);
  if (!request.executable || !request.workingDirectory || !request.temporaryDirectory) {
    throw new Error('Task Scheduler requires an executable, working directory and temporary directory.');
  }

  mkdirSync(request.temporaryDirectory, { recursive: true });
  const xmlPath = join(request.temporaryDirectory, 'scheduled-update-' + randomUUID() + '.xml');
  const xml = createScheduledTaskXml(request);

  try {
    writeFileSync(xmlPath, Buffer.from('\uFEFF' + xml, 'utf16le'));
    runSchtasks(['/Create', '/TN', request.taskName, '/XML', xmlPath, '/RU', SYSTEM_ACCOUNT, '/F'], 'registration');
    runSchtasks(['/Run', '/TN', request.taskName], 'start');
    return { taskName: request.taskName };
  } catch (error) {
    try { deleteWindowsScheduledTask(request.taskName); } catch { /* best-effort cleanup */ }
    throw error;
  } finally {
    try { rmSync(xmlPath, { force: true }); } catch { /* best-effort cleanup */ }
  }
}

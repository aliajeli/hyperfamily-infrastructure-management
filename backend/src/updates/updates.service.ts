import { BadRequestException, ConflictException, Injectable, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { launchWindowsScheduledTask } from './windows-update-task';
import { Observable, Subject, map, startWith } from 'rxjs';
import { connectionCount, discardPartial, downloadResumable, purgeOldPackages, removePackage, sizeOf } from './download';

type Channel = 'main' | 'beta' | 'develop';
type PackageType = 'delta' | 'full';
type State = {
  state: string; channel?: Channel; version?: string; message?: string; phase?: string;
  percent?: number; transferredBytes?: number; totalBytes?: number; bytesPerSecond?: number;
  releaseUrl?: string; downloadedPath?: string; packageType?: PackageType; baseVersion?: string;
  helperPid?: number; scheduledTaskName?: string; updatedAt: string;
  /** Which download attempt is running and whether it resumed. */
  downloadAttempt?: number; downloadMaxAttempts?: number; downloadResumed?: boolean;
  /** Bytes kept from a previous run; 0 on a fresh start. */
  downloadResumeFrom?: number;
  /** Why the delta could not be used, when the full package was chosen instead. */
  deltaFallback?: string;
  /** Number of attempts already spent on this download, surfaced for the UI. */
  lastErrorPhase?: string;
  /** When the service last checked its release channel by itself (hourly cadence). */
  lastAutoCheckAt?: string;
};
type Asset = { name: string; size: number; browser_download_url: string };
type Release = { tag_name: string; draft: boolean; prerelease: boolean; html_url: string; created_at: string; published_at?: string; assets: Asset[] };
type SelectedPackage = { asset: Asset; type: PackageType; baseVersion?: string; totalSize: number; sha256?: string; fullSha256?: string };
type UpdatePlan = {
  channel: Channel; currentVersion: string; release: Release; selected?: SelectedPackage;
  fullSha256?: string; deltaFallback?: string; expiresAt: number;
};
type DeltaInfo = { baseVersion: string; targetVersion: string; assetName: string; size: number; sha256: string };

const REPO = 'aliajeli/hyperfamily-infrastructure-management';
const PAYLOAD = 'HyperFamily-Infrastructure-Payload-x64.zip';
const DELTA = 'HyperFamily-Infrastructure-Delta-x64.zip';
const DELTA_INFO = 'DELTA-INFO.json';
const SUMS = 'SHA256SUMS.txt';
const MAX = 700 * 1024 * 1024;

// A dropped connection, a stalled TCP half-open and a rate-limited proxy are
// all expected on a warehouse network; five attempts with backoff covers them
// without leaving an operator staring at a frozen bar.
const DOWNLOAD_MAX_ATTEMPTS = 5;
const DOWNLOAD_STALL_TIMEOUT_MS = 45_000;
// GitHub only resolves a release asset to its CDN URL for a short window, so a
// long download resolves the URL immediately before the transfer starts.
const ASSET_URL_TTL_MS = 5 * 60_000;
const RELEASE_LIST_CACHE_MS = 60_000;
const ASSET_TEXT_CACHE_MS = 30 * 60_000;
const UPDATE_PLAN_CACHE_MS = 10 * 60_000;

const INSTALL_HELPER_STARTUP_GRACE_MS = 30_000;
const MAX_HELPER_LOG_BYTES = 5 * 1024 * 1024;

/**
 * The application checks its release channel on its own once an hour, so an
 * operator who never opens Settings still gets a fresh availability status.
 * The first check runs shortly after startup rather than immediately: a service
 * that has just booted should settle before it reaches for the network, and a
 * workstation that is offline at boot must not report a failure for it.
 */
export const AUTO_CHECK_INTERVAL_MS = 60 * 60 * 1000;
export const AUTO_CHECK_STARTUP_DELAY_MS = 120_000;

/**
 * Which channel an automatic check asks about.
 *
 * The operator's channel choice lives in the browser and is only sent with an
 * explicit check or download, so the service falls back to the last channel it
 * recorded — and to `develop` on a fresh install, which is the default the
 * Updates page shows. An unknown stored value is rejected rather than silently
 * downgraded: a production workstation must never be moved to another channel
 * by a corrupted status file.
 */
export function autoCheckTargetChannel(persisted: Pick<State, 'channel'> | undefined | null): Channel {
  return normalizeChannel(persisted?.channel ?? 'develop');
}

/**
 * Whether an automatic check may write its result into the persisted status.
 *
 * An automatic check is a background nicety: it must never clobber an operation
 * the operator started (a running download, a pending install) or erase the
 * completed-install notice before the page has acknowledged it.
 */
export function autoCheckCanRecord(state: Pick<State, 'state'>): boolean {
  return state.state === 'idle' || state.state === 'current' || state.state === 'available';
}

/**
 * Whether the hourly cadence is due. The interval timer normally provides the
 * pacing; this predicate covers a service that was asleep across a boundary and
 * is asked to decide from the recorded timestamp alone.
 */
export function autoCheckDue(lastAutoCheckAt: string | undefined | null, now = Date.now(), intervalMs = AUTO_CHECK_INTERVAL_MS): boolean {
  if (!lastAutoCheckAt) return true;
  const last = Date.parse(lastAutoCheckAt);
  if (!Number.isFinite(last)) return true;
  return now - last >= intervalMs;
}

export function redactSensitiveText(value: string): string {
  return value
    .replace(/(["']?(?:password|passwd|pwd|token|access[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key|secret)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[REDACTED]')
    .replace(/(["']?authorization["']?\s*[:=]\s*)(?:(?:bearer|basic)\s+)?(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:access_token|token|key|password|secret)=)[^&#\s]*/gi, '$1[REDACTED]');
}

export function appendBoundedLog(filePath: string, content: string, maxBytes = MAX_HELPER_LOG_BYTES): void {
  if (!Number.isInteger(maxBytes) || maxBytes < 128) throw new Error('Log size limit must be at least 128 bytes.');
  try {
    const safe = Buffer.from(redactSensitiveText(content), 'utf8');
    const previous = existsSync(filePath) ? readFileSync(filePath) : Buffer.alloc(0);
    if (previous.length + safe.length > maxBytes) {
      writeFileSync(filePath + '.1', previous.subarray(Math.max(0, previous.length - maxBytes)));
      writeFileSync(filePath, safe.length > maxBytes ? safe.subarray(safe.length - maxBytes) : safe);
      return;
    }
    writeFileSync(filePath, safe, { flag: 'a' });
  } catch {
    // Diagnostic logging must never interrupt an update or service lifecycle.
  }
}


export function recoverPersistedUpdate(state: State, helperIsRunning: boolean, now = Date.now()): State {
  if (state.state === 'downloading') return { ...state, state: 'error', phase: 'recovery', message: 'The previous download was interrupted when the Windows Service restarted. Start the download again.', updatedAt: new Date(now).toISOString(), helperPid: undefined };
  if (state.state === 'installing' && !helperIsRunning) {
    // spawn() assigns the child PID asynchronously. Do not mistake the short
    // "starting" window for a dead helper, especially during an API poll or
    // a service restart immediately after the install request.
    const startedAt = Date.parse(state.updatedAt);
    const awaitingPid = !state.helperPid && state.phase === 'starting' &&
      Number.isFinite(startedAt) && now >= startedAt &&
      now - startedAt < INSTALL_HELPER_STARTUP_GRACE_MS;
    if (awaitingPid) return state;
    return { ...state, state: 'error', phase: 'recovery', message: 'The previous installation process is no longer running. The update did not report success; the previous application version should remain available. Download and retry the update.', updatedAt: new Date(now).toISOString(), helperPid: undefined };
  }
  return state;
}

/**
 * A finished installation is a one-shot notice, not a persistent state.
 *
 * The helper writes `completed` to the status file. Nothing used to clear it, so
 * the console saw "Installed — reloading" on every single visit to the Updates
 * page and reloaded itself in a loop, which also hid the Check/Download buttons
 * the operator needed. The status is now acknowledged once (and is always
 * acknowledged when the page asks for it after the reload), then falls back to
 * `idle` so the page is usable again.
 */
export function acknowledgeCompleted(state: State, acknowledgedAt?: string): State {
  if (state.state !== 'completed') return state;
  return {
    state: 'idle',
    channel: state.channel,
    version: state.version,
    packageType: state.packageType,
    baseVersion: state.baseVersion,
    releaseUrl: state.releaseUrl,
    message: 'Update ' + (state.version ?? '') + ' is installed. This build is now the running version.',
    percent: 100,
    updatedAt: acknowledgedAt ?? new Date().toISOString(),
  };
}

export function resolveHelperExitState(state: State, exitCode: number | null): State {
  if (state.state !== 'installing') return state;
  const detail = exitCode === null ? 'without an exit code' : 'with exit code ' + exitCode;
  return { ...state, state: 'error', phase: 'helper-exit',
    message: 'The update helper exited ' + detail + ' before reporting a completed installation. The previous application version should remain available; inspect the updater helper log before retrying.',
    updatedAt: new Date().toISOString(), helperPid: undefined };
}

/**
 * The console offers `stable`, the updater talks to `main`. Anything else is a
 * programming error and must be rejected rather than silently defaulted.
 */
export function normalizeChannel(value: unknown): Channel {
  if (value === 'stable') return 'main';
  if (value !== 'main' && value !== 'beta' && value !== 'develop') {
    throw new BadRequestException('Channel must be stable, beta or develop.');
  }
  return value;
}

/** Which releases belong to a channel. Production must never see a prerelease. */
export function releaseMatchesChannel(release: { tag_name: string; prerelease: boolean; draft: boolean }, channel: Channel): boolean {
  if (release.draft) return false;
  if (channel === 'main') return !release.prerelease && !/-/.test(release.tag_name);
  // Beta builds are tagged 0.8.0-beta.<run_id>; a beta workstation must never be
  // offered a develop build, which is newer but untested.
  if (channel === 'beta') return release.prerelease && /-beta\./i.test(release.tag_name);
  return release.prerelease && /develop/i.test(release.tag_name);
}

/**
 * Whether a delta package may be applied to the installed version.
 *
 * A delta is a file-level diff against **one** payload, so it only applies when
 * the installed version is exactly the base it was built from. Installed a
 * release later, or one earlier, and any other difference in the payload makes
 * the diff undefined -- the workstation must take the full package instead.
 *
 * The only tolerance is a leading `v`: the stable channel tags `v0.8.0` while a
 * prerelease tags `0.8.0-beta.<run_id>`, and both are recorded verbatim in
 * build-info.json.
 */
export function deltaBaseAccepts(baseVersion: string, currentVersion: string): boolean {
  if (!baseVersion || !currentVersion) return false;
  const canonical = (value: string): string => value.trim().replace(/^v/i, '');
  return canonical(baseVersion) === canonical(currentVersion);
}

/**
 * Read one SHA-256 from a `SHA256SUMS.txt` manifest. The filename match is
 * anchored on a separator so `...Delta-x64.zip` never matches
 * `...Delta-x64.zip.part` or a longer, similarly named asset.
 */
export function checksumFrom(manifest: string, assetName: string): string | undefined {
  for (const line of manifest.split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (!match) continue;
    if (match[2].trim() === assetName) return match[1].toLowerCase();
  }
  return undefined;
}

/** The message shown while a transfer is (re)starting. */
/**
 * Purge packages of earlier versions without ever failing the caller.
 *
 * A locked file must not turn into a failed download: the previous package may still
 * be open by the update helper, and space can be reclaimed on the next run.
 */
export function safePurgeOldPackages(directory: string, keepPath: string): { removed: string[]; freedBytes: number } {
  try {
    return purgeOldPackages(directory, keepPath);
  } catch {
    return { removed: [], freedBytes: 0 };
  }
}

export function downloadMessage(
  type: PackageType,
  attempt: number,
  maxAttempts: number,
  mode: 'fresh' | 'range' | 'restarted' | 'segment',
): string {
  const base = type === 'delta' ? 'Downloading the incremental changes' : 'Downloading the full update package';
  if (attempt <= 1 && (mode === 'fresh' || mode === 'segment')) return base + '…';
  if (mode === 'range') return base + ' — resuming, attempt ' + attempt + ' of ' + maxAttempts + '…';
  return base + ' — attempt ' + attempt + ' of ' + maxAttempts + '…';
}

export function selectUpdatePackage(release: Release, currentVersion: string, deltaInfo?: DeltaInfo): SelectedPackage {
  const full = release.assets.find(asset => asset.name === PAYLOAD);
  if (!full) throw new Error('Selected release has no full update payload.');
  const delta = release.assets.find(asset => asset.name === DELTA);
  if (delta && deltaInfo && deltaInfo.targetVersion === release.tag_name &&
      deltaBaseAccepts(deltaInfo.baseVersion, currentVersion) &&
      deltaInfo.assetName === DELTA && deltaInfo.size === delta.size && /^[a-f0-9]{64}$/i.test(deltaInfo.sha256)) {
    return { asset: delta, type: 'delta', baseVersion: deltaInfo.baseVersion, totalSize: delta.size };
  }
  return { asset: full, type: 'full', totalSize: full.size };
}

@Injectable()
export class UpdatesService implements OnModuleDestroy {
  private readonly dataRoot = dirname(process.env.HYPERFAMILY_DATABASE_PATH ?? join(process.env.ProgramData ?? 'C:\\ProgramData', 'HyperFamily', 'Infrastructure', 'hyperfamily-web.sqlite'));
  private readonly updateRoot = join(this.dataRoot, 'updates');
  private readonly statusPath = join(this.dataRoot, 'update-status.json');
  private busy = false;
  private state: State;
  /** Aborts the running download on cancel or service shutdown. */
  private downloadAbort = new AbortController();
  /** Why the full package was chosen over the delta, reported to the operator. */
  private pendingDeltaFallback?: string;
  /** Resolved CDN URL and when it was obtained, so a long transfer starts promptly. */
  private resolvedAsset?: { url: string; at: number };
  private releaseListCache?: { etag?: string; expiresAt: number; releases: Release[] };
  private readonly assetTextCache = new Map<string, { text: string; expiresAt: number }>();
  private updatePlan?: UpdatePlan;
  private readonly updateEvents = new Subject<Record<string, unknown>>();
  /** Hourly automatic channel check; both handles are unref'd so tests and CLI use never hang. */
  private autoCheckStartup?: NodeJS.Timeout;
  private autoCheckInterval?: NodeJS.Timeout;
  /** Publishes status changes written by the detached SYSTEM helper after this service restarts. */
  private helperStatusPoller?: NodeJS.Timeout;

  constructor() {
    mkdirSync(this.updateRoot, { recursive: true });
    const persisted = this.readPersisted();
    this.state = recoverPersistedUpdate(persisted, this.isProcessRunning(persisted.helperPid));
    if (this.state.state !== persisted.state || this.state.message !== persisted.message) this.persistState();
    this.scheduleAutoCheck();
    // The installer runs outside Node under Task Scheduler and writes this file directly.
    // An older browser bundle has no polling fallback, so mirror those snapshots to SSE.
    this.helperStatusPoller = setInterval(() => {
      if (this.state.state !== 'installing') return;
      const previousUpdatedAt = this.state.updatedAt;
      try {
        this.refreshPersistedState();
        if (this.state.updatedAt !== previousUpdatedAt) {
          this.updateEvents.next(this.publicSnapshot());
        }
      } catch {
        // A transient file replacement must not take down the API or service.
      }
    }, 1_000);
    this.helperStatusPoller.unref?.();
  }

  onModuleDestroy(): void {
    if (this.autoCheckStartup) clearTimeout(this.autoCheckStartup);
    if (this.autoCheckInterval) clearInterval(this.autoCheckInterval);
    if (this.helperStatusPoller) clearInterval(this.helperStatusPoller);
    this.autoCheckStartup = undefined;
    this.autoCheckInterval = undefined;
    this.helperStatusPoller = undefined;
  }

  /**
   * Check the release channel once an hour, starting two minutes after boot.
   *
   * The check is read-only and fully guarded: it never runs while a download or
   * installation is in progress, never overwrites the completed-install notice,
   * and treats an unreachable network as a normal outcome (an offline warehouse
   * workstation is expected, not an error). The result is only recorded when the
   * status is one an automatic check may own, so an operator's in-flight work is
   * never replaced by a background poll.
   */
  private scheduleAutoCheck(): void {
    if (process.env.HYPERFAMILY_DISABLE_UPDATE_CHECK === '1') return;
    this.autoCheckStartup = setTimeout(() => {
      void this.runAutoCheck();
      this.autoCheckInterval = setInterval(() => void this.runAutoCheck(), AUTO_CHECK_INTERVAL_MS);
      this.autoCheckInterval.unref?.();
    }, AUTO_CHECK_STARTUP_DELAY_MS);
    this.autoCheckStartup.unref?.();
  }

  /** One automatic check; a failure (offline) is recorded only as a timestamp. */
  async runAutoCheck(): Promise<void> {
    if (process.env.HYPERFAMILY_DISABLE_UPDATE_CHECK === '1') return;
    if (this.busy || ['downloading', 'installing', 'completed'].includes(this.state.state)) return;
    const checkedAt = new Date().toISOString();
    try {
      const channel = autoCheckTargetChannel(this.state);
      const result = await this.check(channel);
      this.refreshPersistedState();
      if (result.state === 'available' && autoCheckCanRecord(this.state)) {
        this.set({
          ...this.state, state: 'available', channel, version: result.version,
          message: result.message, packageType: (result.packageType ?? undefined) as PackageType | undefined,
          baseVersion: (result.baseVersion ?? undefined) as string | undefined,
          releaseUrl: result.releaseUrl, deltaFallback: (result.deltaFallback ?? undefined) as string | undefined,
          phase: undefined, percent: undefined,
          transferredBytes: result.state === 'available' ? 0 : undefined,
          totalBytes: result.state === 'available' ? result.size : undefined,
          lastAutoCheckAt: checkedAt,
        });
      } else {
        // A status the check may not own still gets its freshness timestamp:
        // `lastAutoCheckAt` is additive and never disturbs the operation state.
        this.set({ ...this.state, lastAutoCheckAt: checkedAt });
      }
    } catch {
      // Offline is a normal state for this product. Record only the timestamp so
      // the operator can see when the channel was last reached, and leave the
      // existing status untouched.
      this.refreshPersistedState();
      this.set({ ...this.state, lastAutoCheckAt: checkedAt });
    }
  }

  async check(value: unknown) {
    const channel = this.channel(value);
    const plan = await this.resolvePlan(channel);
    const release = plan.release;
    const currentVersion = plan.currentVersion;
    const result = currentVersion === release.tag_name
      ? { state: 'current' as const, channel, currentVersion, version: release.tag_name,
          message: 'This installation is up to date.', size: 0, packageType: null, releaseUrl: release.html_url }
      : (() => {
          const selected = plan.selected!;
          const fallback = plan.deltaFallback;
          return {
            state: 'available' as const, channel, currentVersion, version: release.tag_name,
            message: selected.type === 'delta'
              ? 'An incremental update from ' + currentVersion + ' is available (' + selected.totalSize + ' bytes instead of ' +
                (release.assets.find(asset => asset.name === PAYLOAD)?.size ?? 0) + ').'
              : 'A full update package is required for this version.' + (fallback ? ' ' + fallback : ''),
            size: selected.totalSize, packageType: selected.type, baseVersion: selected.baseVersion,
            deltaFallback: fallback, releaseUrl: release.html_url,
          };
        })();

    // Persist a successful check so startup notifications, the Updates page and
    // the Download button all share the same verified package plan/status.
    this.refreshPersistedState();
    if (autoCheckCanRecord(this.state)) {
      this.set({
        ...this.state,
        state: result.state,
        channel,
        version: result.version,
        message: result.message,
        packageType: (result.packageType ?? undefined) as PackageType | undefined,
        baseVersion: ('baseVersion' in result ? result.baseVersion : undefined) as string | undefined,
        releaseUrl: result.releaseUrl,
        totalBytes: result.size,
        transferredBytes: result.state === 'available' ? 0 : undefined,
        percent: undefined,
        phase: undefined,
        bytesPerSecond: undefined,
        downloadedPath: undefined,
        deltaFallback: ('deltaFallback' in result ? result.deltaFallback : undefined) as string | undefined,
        helperPid: undefined,
      });
    }
    return result;
  }

  /**
   * Start a download. `forceFull` skips the incremental package: an operator
   * whose delta failed to apply needs a way to ask for the complete package
   * without editing anything, and a delta that will not install must never be
   * the only option offered.
   */
  async startDownload(value: unknown, forceFull = false) {
    const channel = this.channel(value);
    this.refreshPersistedState();
    if (this.busy || this.state.state === 'installing') throw new ConflictException('An update operation is already in progress.');
    const plan = await this.resolvePlan(channel);
    const release = plan.release;
    if (plan.currentVersion === release.tag_name || !plan.selected) throw new ConflictException('This installation is already up to date.');
    let selected = plan.selected;
    let deltaFallback = plan.deltaFallback;
    if (forceFull && selected.type === 'delta') {
      const full = release.assets.find(asset => asset.name === PAYLOAD);
      if (!full || !plan.fullSha256) throw new ServiceUnavailableException('The verified full package is not available.');
      selected = { asset: full, type: 'full', totalSize: full.size, sha256: plan.fullSha256, fullSha256: plan.fullSha256 };
      deltaFallback = 'The full package was requested instead of the incremental one.';
    }
    if (!selected.sha256 || !/^[a-f0-9]{64}$/i.test(selected.sha256)) {
      throw new ServiceUnavailableException('The update package has no verified SHA-256 checksum.');
    }
    if (selected.totalSize < 1 || selected.totalSize > MAX) throw new ServiceUnavailableException('Update package exceeds the permitted size.');

    this.busy = true;
    const destination = join(this.updateRoot, 'package-' + release.tag_name + '-' + selected.type + '.zip');
    const purged = safePurgeOldPackages(this.updateRoot, destination);
    if (purged.removed.length) {
      appendBoundedLog(join(this.updateRoot, 'download.log'), JSON.stringify({
        timestamp: new Date().toISOString(), event: 'purge-old-packages',
        removed: purged.removed, freedBytes: purged.freedBytes }) + '\n');
    }
    this.set({ state: 'downloading', channel, version: release.tag_name,
      message: selected.type === 'delta' ? 'Downloading incremental changes…' : 'Downloading full update package…',
      phase: 'download', percent: 0, transferredBytes: 0, totalBytes: selected.totalSize,
      releaseUrl: release.html_url, packageType: selected.type, baseVersion: selected.baseVersion,
      downloadedPath: destination, deltaFallback, downloadAttempt: 0, downloadMaxAttempts: DOWNLOAD_MAX_ATTEMPTS,
      helperPid: undefined });
    void this.download(selected, release.tag_name, channel, release.html_url, destination);
    return this.publicStatus();
  }

  /**
   * Called by the console after it has shown (and reloaded for) a finished
   * installation, so the next visit starts from a usable page.
   */
  acknowledge() {
    this.refreshPersistedState();
    if (this.state.state === 'completed') {
      this.set(acknowledgeCompleted(this.state) as never);
    }
    return this.publicStatus();
  }

  private publicSnapshot(state: State = this.state) {
    const { downloadedPath: _path, helperPid: _pid, scheduledTaskName: _task, ...safe } = state;
    return safe;
  }

  publicStatus() {
    this.refreshPersistedState();
    return this.publicSnapshot();
  }

  events(): Observable<{ data: Record<string, unknown> }> {
    return this.updateEvents.asObservable().pipe(
      startWith(this.publicSnapshot()),
      map((data) => ({ data })),
    );
  }

  startInstall() {
    this.refreshPersistedState();
    if (this.state.state === 'installing') throw new ConflictException('An installation process is already in progress.');
    if (this.state.state !== 'downloaded' || !this.state.downloadedPath || !this.state.version || !this.state.packageType) {
      throw new ConflictException('Download and validate an update package before installing.');
    }
    // The helper must come from the active release, otherwise a running service
    // could re-apply an older script than the one it was installed with.
    const scriptCandidates = [
      join(process.cwd(), 'scripts', 'apply-update.ps1'),
      join(process.cwd(), '..', '..', 'releases', String(this.state.version), 'scripts', 'apply-update.ps1')
    ];
    const script = scriptCandidates.find((candidate) => existsSync(candidate));
    if (!script) throw new ServiceUnavailableException('The update helper script is missing from this installation. Reinstall from the setup package.');
    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const logDirectory = join(this.updateRoot, 'logs');
    mkdirSync(logDirectory, { recursive: true });
    const helperLogPath = join(logDirectory, 'helper-' + this.state.version + '.log');
    const taskName = '\\HyperFamily-Infrastructure-Update-' + randomUUID();
    const helperStartedAt = new Date().toISOString();
    this.set({ ...this.state, state: 'installing', phase: 'starting', percent: 2,
      helperPid: undefined, scheduledTaskName: taskName,
      message: 'Registering the update helper with Windows Task Scheduler. The Windows Service will restart during installation.' });
    appendBoundedLog(helperLogPath, JSON.stringify({ timestamp: helperStartedAt, event: 'task-launch-requested',
      version: this.state.version, packageType: this.state.packageType, executable: powershell, script,
      taskName, servicePid: process.pid }) + '\n');

    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
      '-PayloadZip', this.state.downloadedPath, '-ReleaseVersion', this.state.version,
      '-StatusPath', this.statusPath, '-PackageType', this.state.packageType, '-BaseVersion', this.state.baseVersion ?? '',
      '-LogPath', helperLogPath, '-ScheduledTaskName', taskName];
    try {
      launchWindowsScheduledTask({
        taskName,
        executable: powershell,
        args,
        workingDirectory: dirname(script),
        temporaryDirectory: this.updateRoot
      });
      appendBoundedLog(helperLogPath, JSON.stringify({ timestamp: new Date().toISOString(), event: 'task-started',
        taskName, executable: powershell }) + '\n');
      return this.publicStatus();
    } catch (error) {
      const detail = redactSensitiveText(error instanceof Error ? error.message : String(error));
      appendBoundedLog(helperLogPath, JSON.stringify({ timestamp: new Date().toISOString(), event: 'task-launch-error',
        taskName, message: detail }) + '\n');
      const persisted = this.readPersisted();
      if (persisted.state === 'installing' && persisted.phase === 'starting') {
        this.set({ ...persisted, state: 'error', phase: 'task-launch', helperPid: undefined,
          scheduledTaskName: undefined,
          message: 'Could not register or start the Windows update task. Inspect the updater helper log for a redacted diagnostic.' });
      }
      throw new ServiceUnavailableException('Could not start the Windows update helper through Task Scheduler. Inspect the updater helper log.');
    }
  }
  /**
   * Choose between the delta and the full package, and record *why* the full
   * package was chosen. "It downloaded the whole file instead of the changes"
   * was previously indistinguishable from a correct full download, so every
   * fallback now carries a reason the operator can act on.
   */
  private async assetText(url: string): Promise<string> {
    const cached = this.assetTextCache.get(url);
    if (cached && cached.expiresAt > Date.now()) return cached.text;
    const text = await (await this.asset(url)).text();
    this.assetTextCache.set(url, { text, expiresAt: Date.now() + ASSET_TEXT_CACHE_MS });
    return text;
  }

  private async resolvePlan(channel: Channel): Promise<UpdatePlan> {
    const currentVersion = this.buildInfo().version;
    if (this.updatePlan && this.updatePlan.channel === channel &&
        this.updatePlan.currentVersion === currentVersion && this.updatePlan.expiresAt > Date.now()) {
      return this.updatePlan;
    }
    const release = await this.withUpstreamErrors(() => this.latest(channel));
    if (currentVersion === release.tag_name) {
      const currentPlan: UpdatePlan = { channel, currentVersion, release, expiresAt: Date.now() + UPDATE_PLAN_CACHE_MS };
      this.updatePlan = currentPlan;
      return currentPlan;
    }
    const selected = await this.withUpstreamErrors(() => this.packageFor(release, currentVersion));
    const plan: UpdatePlan = {
      channel, currentVersion, release, selected,
      fullSha256: selected.fullSha256 ?? selected.sha256,
      deltaFallback: this.pendingDeltaFallback,
      expiresAt: Date.now() + UPDATE_PLAN_CACHE_MS,
    };
    this.updatePlan = plan;
    return plan;
  }

  private async packageFor(release: Release, currentVersion: string): Promise<SelectedPackage> {
    this.pendingDeltaFallback = undefined;
    const full = release.assets.find(asset => asset.name === PAYLOAD);
    const sumsAsset = release.assets.find(asset => asset.name === SUMS);
    if (!full) throw new ServiceUnavailableException('Selected release has no full update payload.');
    if (!sumsAsset) throw new ServiceUnavailableException('Release is missing the checksum manifest.');
    const sumsText = await this.assetText(sumsAsset.browser_download_url);
    const fullSha256 = checksumFrom(sumsText, PAYLOAD);
    if (!fullSha256) throw new ServiceUnavailableException('Release checksum manifest has no valid SHA-256 entry for the full payload.');
    const asFull = (reason: string): SelectedPackage => {
      this.pendingDeltaFallback = reason;
      return { asset: full, type: 'full', totalSize: full.size, sha256: fullSha256, fullSha256 };
    };
    const infoAsset = release.assets.find(asset => asset.name === DELTA_INFO);
    if (!infoAsset) return asFull('This release has no incremental package; the full package is used.');
    try {
      const infoText = await this.assetText(infoAsset.browser_download_url);
      const infoHash = createHash('sha256').update(infoText).digest('hex');
      if (checksumFrom(sumsText, DELTA_INFO) !== infoHash) {
        return asFull('The incremental package metadata failed its checksum; the full package is used.');
      }
      let info: DeltaInfo;
      try {
        info = JSON.parse(infoText.replace(String.fromCharCode(0xFEFF), '')) as DeltaInfo;
      } catch {
        return asFull('The incremental package metadata could not be read; the full package is used.');
      }
      const deltaHash = checksumFrom(sumsText, DELTA);
      if (!deltaHash || deltaHash !== info.sha256?.toLowerCase()) {
        return asFull('The incremental package does not match its checksum; the full package is used.');
      }
      const selected = selectUpdatePackage(release, currentVersion, info);
      if (selected.type === 'full') {
        const reason = info.baseVersion === currentVersion
          ? 'The incremental package could not be used for this release; the full package is used.'
          : 'The incremental package is built for ' + info.baseVersion + ' and this installation is ' +
            currentVersion + ', so the full package is used. Incremental updates only apply to the immediately previous release.';
        return asFull(reason);
      }
      return { ...selected, sha256: deltaHash, fullSha256 };
    } catch (error) {
      return asFull('The incremental package metadata could not be read (' +
        redactSensitiveText(error instanceof Error ? error.message : String(error)) +
        '); the full package is used.');
    }
  }

  private async download(selected: SelectedPackage, version: string, channel: Channel, url: string, destination: string) {
    try {
      const expected = selected.sha256;
      if (!expected || !/^[a-f0-9]{64}$/i.test(expected)) throw new Error('The update plan does not contain a valid SHA-256 checksum.');

      // Resume a partial transfer from an earlier run only when it belongs to
      // the same release file; otherwise the bytes are from a different package
      // and appending them would produce a valid-looking but corrupt archive.
      const partial = sizeOf(destination + '.part');
      const resumedFrom = partial > 0 && partial < selected.totalSize ? partial : 0;
      if (partial > 0 && resumedFrom === 0) discardPartial(destination);
      if (resumedFrom > 0) {
        // Recorded before the first byte arrives, so the page can say "resuming
        // from 3.0 MB" immediately instead of waiting for a chunk, and logged so
        // a failed install can be diagnosed after the fact.
        appendBoundedLog(join(this.updateRoot, 'download.log'), JSON.stringify({
          timestamp: new Date().toISOString(), event: 'resume', version,
          from: resumedFrom, remaining: selected.totalSize - resumedFrom }) + '\n');
        this.set({ ...this.state, state: 'downloading', phase: 'download',
          downloadResumeFrom: resumedFrom, downloadResumed: true,
          downloadAttempt: 1, downloadMaxAttempts: DOWNLOAD_MAX_ATTEMPTS });
      }

      // Re-resolved for every attempt: GitHub signs the asset URL for minutes.
      this.resolvedAsset = undefined;
      const transferStartedAt = Date.now();
      const connections = connectionCount(selected.totalSize);
      const outcome = await downloadResumable({
        resolveUrl: () => this.resolveAssetUrl(selected.asset.browser_download_url),
        destination,
        expectedSha256: expected,
        expectedSize: selected.totalSize,
        maxAttempts: DOWNLOAD_MAX_ATTEMPTS,
        stallTimeoutMs: DOWNLOAD_STALL_TIMEOUT_MS,
        connections,
        signal: this.downloadAbort.signal,
        onProgress: (bytes, total, attempt) => {
          /**
           * The bar must move the way a bar is expected to move: forward, and
           * smoothly. Two rules enforce that. The percentage never decreases,
           * because a new attempt (or a resumed range) used to report a smaller
           * value than the one already shown and the bar visibly jumped back. And
           * a percentage point is only published when it actually changes, while
           * byte counters still update on every sample — that keeps the number
           * moving without writing the status file for every chunk.
           */
          const raw = Math.min(99, Math.floor((bytes / Math.max(1, total)) * 100));
          const percent = Math.max(this.state.percent ?? 0, raw);
          const elapsed = Math.max(1, Date.now() - transferStartedAt) / 1000;
          this.set({
            ...this.state, state: 'downloading', phase: 'download',
            percent,
            transferredBytes: Math.max(this.state.transferredBytes ?? 0, Math.min(bytes, total)),
            totalBytes: total,
            bytesPerSecond: Math.round(Math.max(0, bytes - resumedFrom) / elapsed),
            downloadAttempt: attempt.attempt, downloadMaxAttempts: DOWNLOAD_MAX_ATTEMPTS,
            downloadResumed: attempt.mode === 'range', downloadResumeFrom: attempt.from,
            message: downloadMessage(selected.type, attempt.attempt, DOWNLOAD_MAX_ATTEMPTS, attempt.mode),
          });
        },
        onRetry: (attempt, delayMs, nextAttempt) => {
          appendBoundedLog(join(this.updateRoot, 'download.log'), JSON.stringify({
            timestamp: new Date().toISOString(), event: 'retry', version,
            attempt: attempt.attempt, nextAttempt, delayMs, from: attempt.from,
            mode: attempt.mode, httpStatus: attempt.httpStatus, error: attempt.error,
          }) + '\n');
          this.set({ ...this.state, state: 'downloading', phase: 'retry',
            downloadAttempt: attempt.attempt, downloadMaxAttempts: DOWNLOAD_MAX_ATTEMPTS,
            message: 'Transfer interrupted (' + redactSensitiveText(attempt.error ?? 'connection lost') +
              '). Retrying in ' + Math.round(delayMs / 1000) + ' seconds, attempt ' + nextAttempt +
              ' of ' + DOWNLOAD_MAX_ATTEMPTS + (attempt.from > 0 ? ', resuming from ' + Math.round(attempt.from / 1024) + ' KB.' : '.') });
        },
      });

      if (!outcome.ok) throw new Error(outcome.error ?? 'The download failed.');
      if (existsSync(destination)) unlinkSync(destination);
      renameSync(destination + '.part', destination);
      this.downloadAbort = new AbortController();
      this.set({ ...this.state, state: 'downloaded', channel, version,
        message: (selected.type === 'delta'
          ? 'Incremental download verified and ready to install.'
          : 'Full download verified and ready to install.') +
          (outcome.attempts.length > 1 ? ' Transferred in ' + outcome.attempts.length + ' attempts.' : ''),
        phase: 'verified', percent: 100, transferredBytes: selected.totalSize, totalBytes: selected.totalSize,
        releaseUrl: url, downloadedPath: destination, packageType: selected.type,
        baseVersion: selected.baseVersion, helperPid: undefined,
        downloadAttempt: outcome.attempts.length, downloadMaxAttempts: DOWNLOAD_MAX_ATTEMPTS,
        downloadResumed: outcome.attempts.some((attempt) => attempt.mode === 'range'),
        downloadResumeFrom: undefined, deltaFallback: this.pendingDeltaFallback });
      appendBoundedLog(join(this.updateRoot, 'download.log'), JSON.stringify({
        timestamp: new Date().toISOString(), event: 'completed', version,
        packageType: selected.type, baseVersion: selected.baseVersion,
        bytes: selected.totalSize, attempts: outcome.attempts.map((attempt) => ({
          attempt: attempt.attempt, mode: attempt.mode, from: attempt.from,
          httpStatus: attempt.httpStatus, bytesWritten: attempt.bytesWritten, error: attempt.error,
        })),
      }) + '\n');
    } catch (error) {
      // Keep the partial file: the next attempt resumes from it instead of
      // re-downloading tens of megabytes over a slow link.
      this.downloadAbort = new AbortController();
      this.set({ ...this.state, state: 'error', phase: 'download', channel, version, helperPid: undefined,
        message: redactSensitiveText(error instanceof Error ? error.message : String(error)),
        releaseUrl: url });
    } finally { this.busy = false; }
  }

  /**
   * Network and TLS failures must reach the operator as an explanation, not as
   * an opaque 500. Nest turns anything that is not an HttpException into
   * "Internal server error", which hid offline workstations and proxies.
   */
  private async withUpstreamErrors<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof ServiceUnavailableException || error instanceof ConflictException) throw error;
      const message = redactSensitiveText(error instanceof Error ? error.message : String(error));
      throw new ServiceUnavailableException('The update channel could not be reached: ' + message);
    }
  }

  private async latest(channel: Channel): Promise<Release> {
    let releases: Release[];
    const cached = this.releaseListCache;
    if (cached && cached.expiresAt > Date.now()) {
      releases = cached.releases;
    } else {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'HyperFamily-Infrastructure-Updater',
      };
      if (cached?.etag) headers['If-None-Match'] = cached.etag;
      const response = await fetch('https://api.github.com/repos/' + REPO + '/releases?per_page=100', { headers });
      if (response.status === 304 && cached) {
        releases = cached.releases;
        this.releaseListCache = { ...cached, expiresAt: Date.now() + RELEASE_LIST_CACHE_MS };
      } else {
        if (!response.ok) throw new ServiceUnavailableException('GitHub Releases returned HTTP ' + response.status + '.');
        releases = await response.json() as Release[];
        this.releaseListCache = {
          etag: response.headers.get('etag') ?? undefined,
          expiresAt: Date.now() + RELEASE_LIST_CACHE_MS,
          releases,
        };
      }
    }
    const candidates = releases.filter((release) => releaseMatchesChannel(release, channel));
    candidates.sort((left, right) => Date.parse(right.published_at ?? right.created_at) - Date.parse(left.published_at ?? left.created_at));
    if (!candidates.length) throw new ServiceUnavailableException('No published ' + channel + ' release found.');
    const latest = candidates[0];
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(latest.tag_name) || latest.tag_name.includes('..')) throw new ServiceUnavailableException('The release tag is not a safe version identifier.');
    return latest;
  }

  /**
   * The active release, read from the manifest the versioned installer writes.
   * The backend runs inside `<installRoot>/releases/<version>`, so the manifest
   * lives two levels above the working directory. Every candidate is validated
   * before use; a missing manifest simply reports `null`.
   */
  installedReleases() {
    const current = this.buildInfo();
    const candidates = [
      join(process.cwd(), 'active-release.json'),
      join(process.cwd(), '..', '..', 'active-release.json'),
      join(this.dataRoot, 'active-release.json')
    ];
    for (const manifestPath of candidates) {
      if (!existsSync(manifestPath)) continue;
      try {
        const active = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: string; path?: string; activatedAtUtc?: string };
        if (!active.version) continue;
        return { current: current.version, active: { version: active.version, path: active.path ?? '', activatedAtUtc: active.activatedAtUtc ?? '' } };
      } catch { /* try the next candidate */ }
    }
    return { current: current.version, active: null };
  }

  /**
   * Stop a running download. The partial file is kept, so resuming continues
   * from where it stopped instead of starting over.
   */
  cancelDownload(): void {
    if (this.state.state !== 'downloading') throw new ConflictException('No download is in progress.');
    this.downloadAbort.abort();
    this.downloadAbort = new AbortController();
    this.set({ ...this.state, state: 'error', phase: 'cancelled',
      message: 'Download cancelled. The partial transfer was kept; starting the download again resumes from ' +
        Math.round(sizeOf((this.state.downloadedPath ?? '') + '.part') / 1024) + ' KB.' });
  }

  /**
   * Resolve a `releases/download/...` URL to the CDN URL before a long
   * transfer. GitHub's signed URL is short-lived, so resolving it again for
   * every attempt keeps a retried download from failing on an expired token.
   */
  private async resolveAssetUrl(url: string): Promise<string> {
    const cached = this.resolvedAsset;
    if (cached && cached.url.length > 0 && Date.now() - cached.at < ASSET_URL_TTL_MS) return cached.url;
    const response = await this.asset(url);
    // The response body would download the whole asset, so the resolved URL is
    // taken from the redirect target and the body is discarded.
    const target = response.url;
    void response.body?.cancel().catch(() => { /* nothing to release */ });
    this.resolvedAsset = { url: target, at: Date.now() + ASSET_URL_TTL_MS };
    return target;
  }

  private async asset(url: string) {
    if (!url.startsWith('https://github.com/' + REPO + '/releases/download/')) throw new BadRequestException('Asset URL is outside the trusted repository.');
    const response = await fetch(url, { headers: { 'User-Agent': 'HyperFamily-Infrastructure-Updater' }, redirect: 'follow' });
    if (!response.ok) throw new ServiceUnavailableException('GitHub asset download returned HTTP ' + response.status + '.');
    if (!['release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github.com'].includes(new URL(response.url).hostname)) throw new BadRequestException('GitHub redirected to an untrusted host.');
    return response;
  }

  private channel(value: unknown): Channel {
    return normalizeChannel(value);
  }

  private buildInfo(): { version: string; commitSha: string } {
    try { return JSON.parse(readFileSync(join(process.cwd(), 'build-info.json'), 'utf8')) as { version: string; commitSha: string }; }
    catch { return { version: 'unknown', commitSha: 'unknown' }; }
  }

  private readPersisted(): State {
    try { return JSON.parse(readFileSync(this.statusPath, 'utf8').replace(String.fromCharCode(0xFEFF), '')) as State; }
    catch { return { state: 'idle', updatedAt: new Date().toISOString() }; }
  }

  private refreshPersistedState() {
    const persisted = this.readPersisted();
    if (Date.parse(persisted.updatedAt) > Date.parse(this.state.updatedAt)) this.state = persisted;
    if (this.state.state === 'downloading' && !this.busy) {
      this.state = recoverPersistedUpdate(this.state, false);
      this.persistState();
    } else if (this.state.state === 'installing') {
      // The service restarts *during* the install, so the first thing a fresh
      // process sees is an "installing" record written by the helper. Whether
      // that install is still alive must be answered by looking at the helper
      // PID; passing `false` here declared every healthy install dead and
      // turned a successful update into "the installation failed".
      const running = this.isProcessRunning(this.state.helperPid);
      if (!running) {
        this.state = recoverPersistedUpdate(this.state, false);
        this.persistState();
      }
    }
  }

  private isProcessRunning(pid?: number) {
    if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
  }

  private set(state: Omit<State, 'updatedAt'> & { updatedAt?: string }) {
    this.state = { ...state, updatedAt: new Date().toISOString() };
    this.persistState();
    this.updateEvents.next(this.publicSnapshot());
  }

  private persistState() {
    const temporary = this.statusPath + '.tmp';
    writeFileSync(temporary, JSON.stringify(this.state), 'utf8');
    renameSync(temporary, this.statusPath);
  }
}
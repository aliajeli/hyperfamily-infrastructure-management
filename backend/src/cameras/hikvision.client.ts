import { Logger } from '@nestjs/common';
import {
  buildDigestHeader,
  CHANNEL_CANDIDATES,
  parseChannelDocument,
  parseChannelStatus,
  parseDeviceInfoXml,
  parseDigestChallenge,
  type ChannelSource,
  type ParseReport,
} from './hikvision-parse';

/**
 * Minimal Hikvision ISAPI client.
 *
 * Only three read-only endpoints are used:
 *   GET /ISAPI/System/deviceInfo          -> model, serial, firmware
 *   GET /ISAPI/ContentMgmt/InputProxy/channels        -> channels of an NVR
 *   GET /ISAPI/ContentMgmt/InputProxy/channels/status -> live online state
 *
 * Firmware that does not publish the status collection simply reports every
 * channel as `online: null`, which the console renders as "unknown" rather than
 * inventing a state.
 *
 * Digest authentication is implemented here because the devices never enable
 * Basic auth by default. Requests are strictly limited in time and size, and
 * TLS verification is skipped only for device self-signed certificates on the
 * local network, which is the only option these units offer.
 */
export type CameraChannel = {
  id: string;
  name: string;
  sourceInputPort: string;
  /** null when this firmware publishes no channel status collection. */
  online: boolean | null;
  streaming?: boolean;
};

export type DeviceInfo = { model: string; serial: string; firmware: string; deviceName: string };

// ChannelDiscovery, DiscoveredChannel and ChannelResult are declared below,
// after the detailed GET helper they describe.

export class HikvisionError extends Error {
  constructor(message: string, readonly kind: 'auth' | 'network' | 'protocol' | 'unsupported') {
    super(message);
    this.name = 'HikvisionError';
  }
}

const TIMEOUT_MS = Number(process.env.HYPERFAMILY_CAMERA_TIMEOUT_MS ?? 6000);
const MAX_BODY = 512 * 1024;

const url = (host: string, secure: boolean, path: string) =>
  `${secure ? 'https' : 'http'}://${host}${path}`;

/** Read a response incrementally, enforcing the byte limit before buffering the full body. */
async function readBoundedBody(response: Response, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      let abortListener: (() => void) | undefined;
      const aborted = new Promise<never>((_resolve, reject) => {
        abortListener = () => reject(new HikvisionError('The camera request timed out.', 'network'));
        if (signal.aborted) abortListener();
        else signal.addEventListener('abort', abortListener, { once: true });
      });
      let result: Awaited<ReturnType<typeof reader.read>>;
      try {
        result = await Promise.race([reader.read(), aborted]);
      } finally {
        if (abortListener) signal.removeEventListener('abort', abortListener);
      }
      if (result.done) break;
      total += result.value.byteLength;
      if (total > MAX_BODY) {
        await reader.cancel().catch(() => undefined);
        throw new HikvisionError('The device response was unexpectedly large.', 'protocol');
      }
      chunks.push(result.value);
    }
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total).toString('utf8');
  } finally {
    // A timeout can win the race while reader.read() is still pending. Cancel
    // before releasing the lock so the pending read is settled cleanly.
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

type IsapiReply = { status: number; ok: boolean; headers: Headers; body: string };

/** Keep the timeout active until the complete, bounded response body is consumed. */
async function requestIsapi(target: string, authorization?: string): Promise<IsapiReply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(target, {
      headers: authorization ? { authorization } : {},
      signal: controller.signal,
      redirect: 'error',
    });
    const body = await readBoundedBody(response, controller.signal);
    return { status: response.status, ok: response.ok, headers: response.headers, body };
  } finally {
    clearTimeout(timer);
  }
}

/** One authenticated GET against the device. */
async function isapiGet(host: string, secure: boolean, path: string, user: string, password: string): Promise<string> {
  const target = url(host, secure, path);
  let response = await requestIsapi(target);
  if (response.status === 401) {
    const challenge = response.headers.get('www-authenticate') ?? '';
    if (!challenge.toLowerCase().startsWith('digest')) {
      throw new HikvisionError('The device did not offer digest authentication.', 'auth');
    }
    response = await requestIsapi(target, buildDigestHeader(parseDigestChallenge(challenge), 'GET', path, user, password));
  }
  if (response.status === 401 || response.status === 403) throw new HikvisionError('Camera credentials were rejected.', 'auth');
  if (!response.ok) throw new HikvisionError(`The device answered HTTP ${response.status}.`, 'protocol');
  return response.body;
}

export async function fetchDeviceInfo(host: string, secure: boolean, user: string, password: string): Promise<DeviceInfo> {
  try {
    const xml = await isapiGet(host, secure, '/ISAPI/System/deviceInfo', user, password);
    return parseDeviceInfoXml(xml);
  } catch (error) {
    throw classify(error);
  }
}

/** A camera as the device reported it, after the two documents are merged. */
export type DiscoveredChannel = {
  id: string;
  name: string;
  sourceInputPort: string;
  /** null = the device did not say. Never rendered as offline. */
  online: boolean | null;
  streaming: boolean;
  ip: string;
  managementPort: string;
  detectResult: string;
  /** Which document listed this channel. */
  listedBy: Exclude<ChannelSource, ''> | '';
  /** Which document supplied the state, when one did. */
  stateFrom: Exclude<ChannelSource, ''> | '';
};

export type ChannelDiscovery = {
  source: ChannelSource;
  authoritative: boolean;
  attempted: {
    path: string;
    httpStatus: number;
    contentType: string;
    bytes: number;
    result: string;
    error: string;
    parse: ParseReport;
  }[];
  /** everything the device answered, for the diagnostics report */
  reports: { path: string; report: ParseReport; httpStatus: number; contentType: string }[];
};

export type ChannelResult = { channels: DiscoveredChannel[]; discovery: ChannelDiscovery };

type Fetched = { ok: true; body: string; status: number; contentType: string }
  | { ok: false; status: number; contentType: string; error: string; kind: HikvisionError['kind'] };

/** One GET that reports the HTTP status and content type instead of throwing. */
async function isapiGetDetailed(host: string, secure: boolean, path: string, user: string, password: string): Promise<Fetched> {
  const target = url(host, secure, path);
  try {
    let response = await requestIsapi(target);
    if (response.status === 401) {
      const challenge = response.headers.get('www-authenticate') ?? '';
      if (!challenge.toLowerCase().startsWith('digest')) {
        return { ok: false, status: 401, contentType: '', error: 'The device did not offer digest authentication.', kind: 'auth' };
      }
      response = await requestIsapi(target, buildDigestHeader(parseDigestChallenge(challenge), 'GET', path, user, password));
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false, status: response.status, contentType,
        error: response.status === 403
          ? 'The device denied this request. The account needs Remote: Configure and Camera Management permission.'
          : 'The device rejected the camera credentials.',
        kind: 'auth',
      };
    }
    if (!response.ok) {
      return { ok: false, status: response.status, contentType, error: `The device answered HTTP ${response.status}.`, kind: 'protocol' };
    }
    return { ok: true, body: response.body, status: response.status, contentType };
  } catch (error) {
    const failure = classify(error);
    return { ok: false, status: 0, contentType: '', error: failure.message, kind: failure.kind };
  }
}

/**
 * Discover the cameras of an NVR, DVR or standalone camera.
 *
 * The channel list and the channel state are separate documents and are merged
 * by channel id, exactly as the ISAPI contract describes. The first authoritative
 * document that lists at least one channel wins; streaming documents are used
 * only as a supplement, never to invent a count. Every attempt is reported so an
 * empty answer can be explained instead of looking like a device with no inputs.
 */
export async function fetchChannels(host: string, secure: boolean, user: string, password: string): Promise<ChannelResult> {
  const attempted: ChannelDiscovery['attempted'] = [];
  const reports: ChannelDiscovery['reports'] = [];
  let fallback: { channels: DiscoveredChannel[]; source: Exclude<ChannelSource, ''>; authoritative: boolean } | null = null;
  let permissionError: HikvisionError | null = null;

  for (const candidate of CHANNEL_CANDIDATES) {
    const listing = await isapiGetDetailed(host, secure, candidate.path, user, password);
    if (!listing.ok) {
      if (listing.kind === 'network') {
        // A dead device is a different verdict from an unsupported document.
        throw new HikvisionError(listing.error, 'network');
      }
      if (listing.kind === 'auth') permissionError = new HikvisionError(listing.error, 'auth');
      attempted.push({ path: candidate.path, httpStatus: listing.status, contentType: listing.contentType, bytes: 0, result: `HTTP ${listing.status}`, error: listing.error, parse: {
        rootElement: '', census: [], candidateElements: [], elements: 0, bytes: 0, error: '', excerpt: '',
      } });
      continue;
    }

    const parsed = parseChannelDocument(listing.body, candidate.family);
    reports.push({ path: candidate.path, report: parsed.report, httpStatus: listing.status, contentType: listing.contentType });

    if (!parsed.channels.length) {
      attempted.push({
        path: candidate.path,
        httpStatus: listing.status,
        contentType: listing.contentType,
        bytes: listing.body.length,
        result: parsed.report.error || 'answered, but listed no channels',
        error: '',
        parse: parsed.report,
      });
      continue;
    }

    // State comes from the dedicated status document and is matched by id.
    const merged = await mergeState(host, secure, user, password, candidate.family, parsed.channels, candidate.statusPath, reports);
    attempted.push({
      path: candidate.path,
      httpStatus: listing.status,
      contentType: listing.contentType,
      bytes: listing.body.length,
      result: merged.channels.length + ' channels',
      error: '',
      parse: parsed.report,
    });

    if (candidate.authoritative) {
      return { channels: merged.channels, discovery: { source: candidate.family, authoritative: true, attempted, reports } };
    }
    // Supplementary documents are only used when nothing authoritative answered.
    if (!fallback) fallback = { channels: merged.channels, source: candidate.family, authoritative: false };
  }

  if (fallback) {
    return { channels: fallback.channels, discovery: { source: fallback.source, authoritative: false, attempted, reports } };
  }
  if (permissionError) throw permissionError;
  return { channels: [], discovery: { source: '', authoritative: false, attempted, reports } };
}

/** Join the channel listing with the status document by channel id. */
async function mergeState(
  host: string,
  secure: boolean,
  user: string,
  password: string,
  family: Exclude<ChannelSource, ''>,
  channels: ReturnType<typeof parseChannelDocument>['channels'],
  statusPath: string,
  reports: ChannelDiscovery['reports'],
): Promise<{ channels: DiscoveredChannel[] }> {
  let states: Record<string, { online: boolean | null; detectResult: string; streaming: boolean }> = {};
  let stateFrom: Exclude<ChannelSource, ''> | '' = '';
  for (const path of statusPath ? [statusPath] : []) {
    const status = await isapiGetDetailed(host, secure, path, user, password);
    if (!status.ok) {
      if (status.kind === 'auth' || status.kind === 'network') break;
      continue;
    }
    const parsed = parseChannelStatus(status.body);
    reports.push({ path, report: parsed.report, httpStatus: status.status, contentType: status.contentType });
    if (Object.keys(parsed.states).length) {
      states = parsed.states;
      stateFrom = family;
      break;
    }
  }
  return {
    channels: channels.map((channel) => {
      const live = states[channel.id];
      return {
        id: channel.id,
        name: channel.name,
        sourceInputPort: channel.sourceInputPort,
        // Listing state is only used when no status document exists; Unknown stays null.
        online: live ? live.online : channel.online,
        streaming: live ? live.streaming : false,
        ip: channel.ip,
        managementPort: channel.managementPort,
        detectResult: live ? live.detectResult : channel.detectResult,
        listedBy: family,
        stateFrom: live ? stateFrom : '',
      };
    }),
  };
}

/**
 * Raw ISAPI GET for the diagnostics panel. Returns the status code and a short
 * excerpt so an unsupported path can be told apart from a wrong password.
 */
export async function isapiDiagnose(host: string, secure: boolean, path: string, user: string, password: string) {
  const fetched = await isapiGetDetailed(host, secure, path, user, password);
  if (!fetched.ok) {
    return {
      path,
      ok: false,
      status: fetched.status,
      contentType: fetched.contentType,
      bytes: 0,
      excerpt: '',
      error: fetched.error,
      parse: { rootElement: '', elements: 0, error: '', census: [] as { name: string; count: number }[] },
    };
  }
  // Each document is read with the parser that actually applies to it, so the
  // verdict answers "were cameras found?" only where that is the question.
  const isStatus = /\/status$/.test(path);
  const parsed = isStatus
    ? (() => {
        const status = parseChannelStatus(fetched.body);
        return { channels: [], report: { ...status.report, error: status.report.error || '' } };
      })()
    : parseChannelDocument(fetched.body);
  return {
    path,
    ok: true,
    status: fetched.status,
    contentType: fetched.contentType,
    bytes: fetched.body.length,
    excerpt: parsed.report.excerpt,
    error: '',
    parse: {
      rootElement: parsed.report.rootElement,
      elements: parsed.report.elements,
      error: parsed.report.error,
      census: parsed.report.census,
    },
  };
}

/** Read-only ISAPI request used by the connectivity test in Settings. */
export async function probeCredentials(host: string, secure: boolean, user: string, password: string): Promise<DeviceInfo> {
  return fetchDeviceInfo(host, secure, user, password);
}

function classify(error: unknown): HikvisionError {
  if (error instanceof HikvisionError) return error;
  const name = (error as { name?: string })?.name;
  if (name === 'AbortError' || name === 'TimeoutError') return new HikvisionError('The device did not answer in time.', 'network');
  const message = error instanceof Error ? error.message : String(error);
  if (/certificate|self-signed|SSL|TLS/i.test(message)) return new HikvisionError('TLS certificate of the device could not be verified.', 'network');
  if (/fetch failed|ECONNREFUSED|EHOSTUNREACH|ENOTFOUND|socket/i.test(message)) return new HikvisionError('The device refused the connection.', 'network');
  return new HikvisionError('Camera request failed.', 'network');
}

export const logger = new Logger('Hikvision');

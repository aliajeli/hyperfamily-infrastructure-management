import { Logger } from '@nestjs/common';
import {
  buildDigestHeader,
  CHANNEL_CANDIDATES,
  parseChannelStatusXml,
  parseChannelsXml,
  parseDeviceInfoXml,
  parseDigestChallenge,
  parseStreamingChannelsXml,
  type ChannelSource,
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

/** Which endpoint produced the channel list, and what the others answered. */
export type ChannelDiscovery = { source: ChannelSource; attempted: { path: string; result: string }[] };

export type ChannelResult = { channels: CameraChannel[]; discovery: ChannelDiscovery };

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

/** One authenticated GET against the device. */
async function isapiGet(host: string, secure: boolean, path: string, user: string, password: string): Promise<string> {
  const target = url(host, secure, path);
  const attempt = async (authorization?: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      return await fetch(target, {
        headers: authorization ? { authorization } : {},
        signal: controller.signal,
        redirect: 'error',
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let response = await attempt();
  if (response.status === 401) {
    const challenge = response.headers.get('www-authenticate') ?? '';
    if (!challenge.toLowerCase().startsWith('digest')) {
      throw new HikvisionError('The device did not offer digest authentication.', 'auth');
    }
    response = await attempt(buildDigestHeader(parseDigestChallenge(challenge), 'GET', path, user, password));
  }
  if (response.status === 401 || response.status === 403) throw new HikvisionError('Camera credentials were rejected.', 'auth');
  if (!response.ok) throw new HikvisionError(`The device answered HTTP ${response.status}.`, 'protocol');
  const text = await response.text();
  if (text.length > MAX_BODY) throw new HikvisionError('The device response was unexpectedly large.', 'protocol');
  return text;
}

export async function fetchDeviceInfo(host: string, secure: boolean, user: string, password: string): Promise<DeviceInfo> {
  try {
    const xml = await isapiGet(host, secure, '/ISAPI/System/deviceInfo', user, password);
    return parseDeviceInfoXml(xml);
  } catch (error) {
    throw classify(error);
  }
}

/**
 * Read the channel list from whichever ISAPI endpoint this device family answers.
 *
 * Credentials are proven separately by `fetchDeviceInfo`, so a 401 here would be
 * a real error; anything else (404, 403 on an endpoint the model does not offer,
 * an empty list) means "try the next family". The attempts are returned so the
 * Cameras page can explain exactly what the device answered instead of showing
 * an empty card with no reason.
 */
export async function fetchChannels(host: string, secure: boolean, user: string, password: string): Promise<ChannelResult> {
  const attempted: { path: string; result: string }[] = [];
  let permissionError: HikvisionError | null = null;

  for (const candidate of CHANNEL_CANDIDATES) {
    let xml: string;
    try {
      xml = await isapiGet(host, secure, candidate.path, user, password);
    } catch (error) {
      const failure = classify(error);
      if (failure.kind === 'network') throw failure;
      if (failure.kind === 'auth') { permissionError = failure; attempted.push({ path: candidate.path, result: 'rejected (auth)' }); continue; }
      attempted.push({ path: candidate.path, result: failure.message });
      continue;
    }

    const channels = candidate.family === 'Camera'
      ? parseStreamingChannelsXml(xml)
      : parseChannelsXml(xml, candidate.family);
    if (!channels.length) {
      attempted.push({ path: candidate.path, result: 'answered, but listed no channels' });
      continue;
    }

    attempted.push({ path: candidate.path, result: `${channels.length} channels` });
    const embedded = channels.some((channel) => channel.online !== null);
    if (embedded || candidate.statusPath === candidate.path) {
      return { channels, discovery: { source: candidate.family, attempted } };
    }
    const status = await isapiGet(host, secure, candidate.statusPath, user, password)
      .then((body) => parseChannelStatusXml(body))
      .catch(() => null);
    const withState = status
      ? channels.map((channel) => {
          const live = status[channel.id];
          return { ...channel, online: live ? live.online : null, streaming: live?.streaming };
        })
      : channels.map((channel) => ({ ...channel, online: null }));
    return { channels: withState, discovery: { source: candidate.family, attempted } };
  }

  if (permissionError) throw permissionError;
  return { channels: [], discovery: { source: '', attempted } };
}

/**
 * Raw ISAPI GET for the diagnostics panel. Returns the status code and a short
 * excerpt so an unsupported path can be told apart from a wrong password.
 */
export async function isapiDiagnose(host: string, secure: boolean, path: string, user: string, password: string) {
  try {
    const text = await isapiGet(host, secure, path, user, password);
    return { path, ok: true, status: 200, excerpt: text.replace(/\s+/g, ' ').slice(0, 240) };
  } catch (error) {
    const failure = classify(error);
    return { path, ok: false, status: failure.kind === 'auth' ? 401 : failure.kind === 'protocol' ? 404 : 0, excerpt: '', error: failure.message };
  }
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

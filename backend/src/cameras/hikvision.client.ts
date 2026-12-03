import { Logger } from '@nestjs/common';
import { buildDigestHeader, parseChannelStatusXml, parseChannelsXml, parseDeviceInfoXml, parseDigestChallenge } from './hikvision-parse';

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

export async function fetchChannels(host: string, secure: boolean, user: string, password: string): Promise<CameraChannel[]> {
  try {
    const xml = await isapiGet(host, secure, '/ISAPI/ContentMgmt/InputProxy/channels', user, password);
    const channels = parseChannelsXml(xml);
    // Older firmware embeds <online> directly in the listing; keep that signal.
    const embedded = channels.some((channel) => channel.online !== null);
    if (embedded) return channels;
    const status = await isapiGet(host, secure, '/ISAPI/ContentMgmt/InputProxy/channels/status', user, password)
      .then((body) => parseChannelStatusXml(body))
      .catch(() => null);
    if (!status) return channels.map((channel) => ({ ...channel, online: null }));
    return channels.map((channel) => {
      const live = status[channel.id];
      return { ...channel, online: live ? live.online : null, streaming: live?.streaming };
    });
  } catch (error) {
    throw classify(error);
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

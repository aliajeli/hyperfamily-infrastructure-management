/**
 * Pure parsers for Hikvision ISAPI payloads and digest challenges.
 *
 * Kept free of I/O so they can be unit-tested without a device on the network.
 */
export type ParsedDeviceInfo = { model: string; serial: string; firmware: string; deviceName: string };
export type ParsedChannel = { id: string; name: string; sourceInputPort: string; online: boolean | null };

/** Where a device's channel list was found, so the UI can explain a model family. */
export type ChannelSource = 'InputProxy' | 'DVR' | 'Camera' | '';

const field = (xml: string, name: string): string => {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return match ? match[1].trim() : '';
};

export function parseDeviceInfoXml(xml: string): ParsedDeviceInfo {
  return {
    model: field(xml, 'model'),
    serial: field(xml, 'serialNumber'),
    firmware: field(xml, 'firmwareVersion'),
    deviceName: field(xml, 'deviceName'),
  };
}

/**
 * Channel listing for any of the three ISAPI families.
 *
 * An NVR answers `<InputProxyChannel>` elements, a DVR answers
 * `<DVRChannel>`/`<DVRChannelEntry>` and an IP camera answers `<Camera>` or a
 * bare `<ChannelEntry>`. Reading only the InputProxy shape made every DVR and
 * every standalone camera look like a device with no cameras at all.
 */
export function parseChannelsXml(xml: string, family: Exclude<ChannelSource, ''> = 'InputProxy'): ParsedChannel[] {
  // Each family is a set of element names because firmware revisions disagree:
  // a DVR may answer <StreamingProxyChannel>, <DVRChannel> or <DVRChannelEntry>.
  const blockNames = family === 'DVR'
    ? ['StreamingProxyChannel', 'DVRChannel', 'DVRChannelEntry', 'ChannelEntry']
    : family === 'Camera'
      ? ['StreamingChannel', 'Camera', 'VideoInputChannel', 'ChannelEntry']
      : ['InputProxyChannel', 'ChannelEntry'];
  let blocks: string[] = [];
  for (const blockName of blockNames) {
    blocks = xml.match(new RegExp(`<${blockName}>[\\s\\S]*?<\\/${blockName}>`, 'g')) ?? [];
    if (blocks.length) break;
  }
  if (!blocks.length) {
    // <Channels> works for the InputProxy family on some firmware revisions.
    blocks = xml.match(/<Channels>[\s\S]*?<\/Channels>/g) ?? [];
  }
  return blocks.map((block, index) => {
    // A DVR names the field <dvrChannelID>; an IP camera uses <videoInputChannelID>.
    const id = field(block, 'id') || field(block, 'dvrChannelID') || field(block, 'videoInputChannelID') || String(index + 1);
    const name = field(block, 'name')
      || field(block, 'channelName')
      || field(block, 'dvrChannelName')
      || field(block, 'videoInputChannelName')
      || `Channel ${id}`;
    const sourceInputPort = field(block, 'srcInputPort') || field(block, 'videoInputPortNo') || field(block, 'srcInputPortNo');
    // `null` (not `false`) when the firmware omits the element, so the caller
    // can tell "known to be offline" from "state not published here".
    const onlineElement = /<online>\s*(true|false)\s*<\/online>/i.exec(block);
    const enabledElement = /<enabled>\s*(true|false)\s*<\/enabled>/i.exec(block);
    const state = onlineElement ?? enabledElement;
    return {
      id,
      name,
      sourceInputPort,
      online: state ? /true/i.test(state[1]) : null,
    };
  });
}

/**
 * Candidate endpoints for the channel list, in the order they are tried.
 *
 * Hikvision families do not share one path: NVRs answer the InputProxy proxy
 * channel list, DVRs and many standalone cameras answer only
 * `ContentMgmt/StreamingProxy/channels`, and the legacy `Streaming/channels`
 * document is the last resort. The first answer with at least one channel wins.
 */
export const CHANNEL_CANDIDATES: {
  family: Exclude<ChannelSource, ''>;
  path: string;
  statusPath: string;
}[] = [
  { family: 'InputProxy', path: '/ISAPI/ContentMgmt/InputProxy/channels', statusPath: '/ISAPI/ContentMgmt/InputProxy/channels/status' },
  { family: 'DVR', path: '/ISAPI/ContentMgmt/StreamingProxy/channels', statusPath: '/ISAPI/ContentMgmt/StreamingProxy/channels/status' },
  { family: 'Camera', path: '/ISAPI/Streaming/channels', statusPath: '/ISAPI/Streaming/channels' },
];

/**
 * Per-channel stream URLs.
 *
 * Not every recorder answers the proxy channel list, but every Hikvision device
 * that has analogue or IP inputs answers this one. It is the reliable fallback
 * for "the model is reported but no cameras appear".
 */
export function parseStreamingChannelsXml(xml: string): ParsedChannel[] {
  const blocks = xml.match(/<StreamingChannel>[\s\S]*?<\/StreamingChannel>/g) ?? [];
  return blocks.map((block, index) => {
    const id = field(block, 'id') || String(index + 1);
    return {
      id,
      name: field(block, 'channelName') || field(block, 'name') || `Channel ${id}`,
      sourceInputPort: '',
      online: /<enabled>\s*(true|false)\s*<\/enabled>/i.test(block)
        ? /<enabled>\s*true\s*<\/enabled>/i.test(block)
        : null,
    };
  });
}

/**
 * Live channel state from `/ISAPI/ContentMgmt/InputProxy/channels/status`.
 *
 * The plain channel listing does not carry an `<online>` element on most NVR
 * firmware, so the listing alone can never report a channel as online. This
 * parser reads the dedicated status collection instead and returns a map of
 * channel id -> online.
 */
export function parseChannelStatusXml(xml: string): Record<string, { online: boolean; streaming: boolean }> {
  const result: Record<string, { online: boolean; streaming: boolean }> = {};
  const blocks = xml.match(/<InputProxyChannelStatus>[\s\S]*?<\/InputProxyChannelStatus>/g) ?? [];
  for (const block of blocks) {
    const id = field(block, 'id');
    if (!id) continue;
    result[id] = {
      online: /<online>\s*true\s*<\/online>/i.test(block),
      streaming: /<isStreaming>\s*true\s*<\/isStreaming>/i.test(block),
    };
  }
  return result;
}

export function parseDigestChallenge(header: string): Record<string, string> {
  const result: Record<string, string> = {};
  const pattern = /(\w+)=(?:"([^"]*)"|([^,]*))/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(header)) !== null) result[match[1]] = match[2] ?? match[3]?.trim() ?? '';
  return result;
}

const md5 = (value: string) => require('node:crypto').createHash('md5').update(value).digest('hex');

export function buildDigestHeader(
  challenge: Record<string, string>,
  method: string,
  path: string,
  user: string,
  password: string,
): string {
  const realm = challenge.realm ?? '';
  const nonce = challenge.nonce ?? '';
  const qop = challenge.qop?.split(',')[0]?.trim() ?? '';
  const nc = '00000001';
  const cnonce = Math.random().toString(36).slice(2, 10);
  const ha1 = md5(`${user}:${realm}:${password}`);
  const ha2 = md5(`${method}:${path}`);
  const response = qop ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${nonce}:${ha2}`);
  return `Digest ${[
    `username="${user}"`,
    `realm="${realm}"`,
    `nonce="${nonce}"`,
    `uri="${path}"`,
    `response="${response}"`,
    challenge.opaque ? `opaque="${challenge.opaque}"` : '',
    qop ? `qop=${qop}` : '',
    qop ? `nc=${nc}` : '',
    qop ? `cnonce="${cnonce}"` : '',
  ].filter(Boolean).join(', ')}`;
}

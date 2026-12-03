/**
 * Pure parsers for Hikvision ISAPI payloads and digest challenges.
 *
 * Kept free of I/O so they can be unit-tested without a device on the network.
 */
export type ParsedDeviceInfo = { model: string; serial: string; firmware: string; deviceName: string };
export type ParsedChannel = { id: string; name: string; sourceInputPort: string; online: boolean | null };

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

export function parseChannelsXml(xml: string): ParsedChannel[] {
  const blocks = xml.match(/<InputProxyChannel>[\s\S]*?<\/InputProxyChannel>/g) ?? [];
  return blocks.map((block, index) => {
    const id = field(block, 'id') || String(index + 1);
    return {
      id,
      name: field(block, 'name') || `Channel ${id}`,
      sourceInputPort: field(block, 'srcInputPort'),
      // `null` (not `false`) when the firmware omits the element, so the caller
      // can tell "known to be offline" from "state not published here".
      online: /<online>\s*(true|false)\s*<\/online>/i.test(block)
        ? /<online>\s*true\s*<\/online>/i.test(block)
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

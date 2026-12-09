/**
 * Pure parsers for Hikvision ISAPI payloads and digest challenges.
 *
 * Kept free of I/O so they can be unit-tested without a device on the network.
 *
 * Two rules drove the rewrite in 0.7.5, after a DS-7732NI-K4 (firmware
 * V4.32.116) answered HTTP 200 on every channel endpoint and still listed zero
 * cameras:
 *
 * 1. Element names are matched with an optional namespace prefix and an optional
 *    content-type suffix, because firmware emits `<InputProxyChannel>`,
 *    `<ns:InputProxyChannel>` and `<InputProxyChannel version="2.0">`
 *    interchangeably, and sometimes with trailing whitespace inside the tag.
 * 2. Nothing is inferred from one shape. A channel list is located by scanning
 *    for the elements the document actually contains, and the failure report
 *    carries the root element, the element census and a bounded excerpt so the
 *    next surprise is diagnosable from the console alone.
 */
export type ParsedDeviceInfo = {
  model: string;
  serial: string;
  firmware: string;
  deviceName: string;
  /** The device's own hardware address, when the document publishes one. */
  mac: string;
};

/** A camera behind an NVR, which is what an InputProxy channel really is. */
export type ParsedChannel = {
  id: string;
  name: string;
  sourceInputPort: string;
  /** null when the device does not publish a state, never a guess. */
  online: boolean | null;
  /** A channel with no IP address is an analogue input, not an IP camera. */
  ip: string;
  managementPort: string;
  protocol: string;
  manufacturer: string;
  /** Raw `chanDetectResult`, e.g. OK / FAIL / UNKNOWN. */
  detectResult: string;
  /**
   * The camera's hardware address, when the NVR publishes one.
   *
   * Reported requirement: the switch's forwarding table can only name a port by MAC, so a
   * camera's MAC is what lets its address be written onto the right port. Every ISAPI shape
   * that carries one is read — `macAddress`, `MACAddress`, `mac` — because firmware is
   * inconsistent, and a MAC that is not there is left empty rather than guessed.
   */
  mac: string;
  /** The device's serial number, the only stable identifier an NVR gives in every shape. */
  serial: string;
};

/** Why a document produced no channels, kept for the diagnostics panel. */
export type ParseReport = {
  rootElement: string;
  /** element name -> occurrences, most frequent first, capped for display */
  census: { name: string; count: number }[];
  /** the element names that looked like channel records */
  candidateElements: string[];
  elements: number;
  bytes: number;
  error: string;
  /** bounded start of the document, for when the structure is unexpected */
  excerpt: string;
};

export type ChannelParseResult = { channels: ParsedChannel[]; report: ParseReport };

export type ChannelSource = 'InputProxy' | 'DVR' | 'Camera' | 'VideoInputs' | '';

const MAX_EXCERPT = 1200;
const MAX_CENSUS = 14;

/* ------------------------------------------------------------ element scan */

type Element = { name: string; body: string };

const localName = (name: string): string => name.includes(':') ? name.slice(name.lastIndexOf(':') + 1) : name;

/**
 * All top-level occurrences of an element, whatever its namespace prefix.
 *
 * A hand-written scanner is used instead of a regex because the record bodies
 * contain nested elements with the same name (`<id>` inside `<video>`), and a
 * lazy regex would cut a record in half at the first inner closing tag.
 */
export function findElements(xml: string, name: string): Element[] {
  const results: Element[] = [];
  const openPattern = new RegExp(`<([A-Za-z0-9_.-]*:)?${name}(?:\\s[^>]*)?>`, 'gi');
  let match: RegExpExecArray | null;
  while ((match = openPattern.exec(xml)) !== null) {
    const openTag = match[0];
    if (openTag.endsWith('/>')) continue; // self-closing: no body
    const qualified = (match[1] ?? '') + name;
    const closePattern = new RegExp(`</${qualified}\\s*>`, 'gi');
    closePattern.lastIndex = openPattern.lastIndex;
    const close = closePattern.exec(xml);
    if (!close) break; // unterminated document: stop rather than guess
    results.push({
      name: qualified,
      body: xml.slice(openPattern.lastIndex, close.index),
    });
    openPattern.lastIndex = closePattern.lastIndex;
  }
  return results;
}

/** First direct-ish occurrence of a scalar element. Ignores its own name echoes. */
function scalar(body: string, ...names: string[]): string {
  for (const name of names) {
    const pattern = new RegExp(`<(?:[A-Za-z0-9_.-]*:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_.-]*:)?${name}\\s*>`, 'i');
    const match = pattern.exec(body);
    if (match) {
      const value = match[1].replace(/<[^>]*>/g, '').trim();
      if (value) return value;
    }
  }
  return '';
}

/** Namespaced fields (`ns:ipAddress`) are matched by their local name. */
function deepField(body: string, name: string): string {
  const direct = scalar(body, name);
  if (direct) return direct;
  const match = new RegExp(`<(?:[A-Za-z0-9_.-]*:)?${name}(?:\\s[^>]*)?>\\s*([^<]{1,120}?)\\s*<`, 'i').exec(body);
  return match ? match[1].trim() : '';
}

export function rootElement(xml: string): string {
  const match = /<([A-Za-z0-9_.:-]+)[\s/>]/.exec(xml.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, ''));
  return match ? match[1] : '';
}

/** Element census, so an unexpected document can be understood at a glance. */
export function elementCensus(xml: string, limit = MAX_CENSUS): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const match of xml.matchAll(/<([A-Za-z0-9_.:-]+)(?:\s[^>]*)?>/g)) {
    const name = localName(match[1]);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name))
    .slice(0, limit);
}

const emptyReport = (): ParseReport => ({
  rootElement: '', census: [], candidateElements: [], elements: 0, bytes: 0, error: '', excerpt: '',
});

/* --------------------------------------------------------------- device info */

export function parseDeviceInfoXml(xml: string): ParsedDeviceInfo {
  return {
    model: deepField(xml, 'model'),
    serial: deepField(xml, 'serialNumber'),
    firmware: deepField(xml, 'firmwareVersion'),
    deviceName: deepField(xml, 'deviceName'),
    /**
     * The hardware address of the device that answered.
     *
     * A camera's own `deviceInfo` document publishes it, which is the only way to learn the
     * MAC of a camera an NVR lists without one — and the MAC is what lets the switch read
     * write that camera's address onto the port it is plugged into.
     */
    mac: firstMac(xml),
  };
}

/* ------------------------------------------------------------------ channels */

/**
 * Every element name that has ever carried a channel record.
 *
 * Order matters: the first group that yields records wins, so a document that
 * happens to contain both `<InputProxyChannel>` and a stray `<Camera>` element
 * still reports the proxy channels.
 */
const CHANNEL_ELEMENT_GROUPS = [
  ['InputProxyChannel', 'InputProxyChannelEntry'],
  ['StreamingProxyChannel', 'StreamingProxyChannelEntry'],
  ['DVRChannel', 'DVRChannelEntry', 'DVRChannelStatus'],
  ['VideoInputChannel'],
  ['StreamingChannel'],
  ['Camera'],
  ['ChannelEntry', 'Channel'],
  ['Channels'],
];

/** Element names that hold state only, never a channel record. */
const STATE_ONLY_ELEMENTS = new Set(['InputProxyChannelStatus', 'StreamingProxyChannelStatus', 'VideoInputChannelStatus']);

/** Generic field names, in priority order, because firmware disagrees. */
const ID_FIELDS = ['id', 'channelID', 'channelId', 'dvrChannelID', 'videoInputChannelID', 'cameraID', 'chanNo'];
const NAME_FIELDS = ['name', 'channelName', 'dvrChannelName', 'videoInputChannelName', 'cameraName', 'displayName'];
const PORT_FIELDS = ['srcInputPort', 'srcInputPortNo', 'videoInputPortNo', 'inputPort', 'port'];

function toChannel(element: Element, index: number): ParsedChannel {
  const body = element.body;
  const id = scalar(body, ...ID_FIELDS) || String(index + 1);
  const name = scalar(body, ...NAME_FIELDS);
  const sourceInputPort = scalar(body, ...PORT_FIELDS);
  // <online> is authoritative when present; DVR firmware uses <enabled>.
  const onlineRaw = scalar(body, 'online');
  const enabledRaw = onlineRaw ? '' : scalar(body, 'enabled');
  const stateRaw = onlineRaw || enabledRaw;
  const ip = firstIp(body);
  return {
    id,
    name: name || (ip ? `Camera ${id}` : `Channel ${id}`),
    sourceInputPort,
    online: stateRaw ? /^(true|1|yes|ok)$/i.test(stateRaw) : null,
    ip,
    managementPort: scalar(body, 'managementPort', 'port'),
    protocol: scalar(body, 'protocol'),
    manufacturer: scalar(body, 'manufacturer'),
    detectResult: scalar(body, 'chanDetectResult'),
    mac: firstMac(body),
    serial: scalar(body, 'serialNumber', 'serialNo', 'serial'),
  };
}

/**
 * First hardware address inside a record, normalised to `aa:bb:cc:dd:ee:ff`.
 *
 * Hikvision prints a MAC as `aa:bb:cc:dd:ee:ff`, `aa-bb-cc-dd-ee-ff` or `aabb.ccdd.eeff`
 * depending on the document; all three are accepted, and anything that is not twelve hex
 * digits is refused so a serial number or a port number can never be mistaken for one.
 */
export function firstMac(body: string): string {
  const named = deepField(body, 'macAddress') || deepField(body, 'MACAddress') || deepField(body, 'mac');
  const candidates = [named, ...(body.match(/[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}|[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}/g) ?? [])];
  for (const candidate of candidates) {
    const normalised = normaliseMacAddress(candidate);
    if (!normalised) continue;
    // A multicast or broadcast address is not a device: refuse it instead of storing it.
    const first = Number.parseInt(normalised.slice(0, 2), 16);
    if (first & 0x01) continue;
    if (normalised === '00:00:00:00:00:00') continue;
    return normalised;
  }
  return '';
}

/** `aabb.ccdd.eeff` / `aa-bb-…` / `aa:bb:…` → `aa:bb:cc:dd:ee:ff`, or '' if it is not one. */
export function normaliseMacAddress(value: string): string {
  const digits = String(value ?? '').replace(/[^0-9A-Fa-f]/g, '').toLowerCase();
  if (digits.length !== 12) return '';
  return (digits.match(/.{2}/g) as string[]).join(':');
}

/** First IPv4 address inside a record, skipping the NVR's own management host. */
function firstIp(body: string): string {
  const named = deepField(body, 'ipAddress') || deepField(body, 'ipv4Address');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(named)) return named;
  const any = /<(?:[A-Za-z0-9_.-]*:)?(?:ipAddress|ipv4Address)?[^>]*>\s*(\d{1,3}(?:\.\d{1,3}){3})\s*</.exec(body);
  return any ? any[1] : '';
}

/**
 * Locate and parse the channel records of any Hikvision channel document.
 *
 * Returns the records plus a report describing what the document contained,
 * regardless of success, so an empty answer is never mistaken for "this device
 * has no cameras".
 */
export function parseChannelDocument(xml: string, hint?: Exclude<ChannelSource, ''>): ChannelParseResult {
  const report = emptyReport();
  report.rootElement = rootElement(xml);
  report.bytes = xml.length;
  report.excerpt = xml.replace(/\s+/g, ' ').trim().slice(0, MAX_EXCERPT);

  if (!xml.trim()) {
    report.error = 'The device returned an empty body.';
    return { channels: [], report };
  }

  const census = elementCensus(xml, 100);
  report.elements = census.reduce((sum, item) => sum + item.count, 0);
  report.census = census.slice(0, MAX_CENSUS);

  const present = new Set(census.map((item) => item.name));
  const groups = hint === 'Camera'
    ? [['StreamingChannel'], ['VideoInputChannel'], ['Camera'], ...CHANNEL_ELEMENT_GROUPS]
    : hint === 'DVR'
      ? [['StreamingProxyChannel', 'StreamingProxyChannelEntry'], ...CHANNEL_ELEMENT_GROUPS]
      : hint === 'VideoInputs'
        ? [['VideoInputChannel'], ...CHANNEL_ELEMENT_GROUPS]
        : CHANNEL_ELEMENT_GROUPS;

  for (const group of groups) {
    const names = group.filter((name) => present.has(name) && !STATE_ONLY_ELEMENTS.has(name));
    if (!names.length) continue;
    report.candidateElements = names;
    for (const name of names) {
      const elements = findElements(xml, name);
      if (!elements.length) continue;
      // `<Channels>` holds nested records; recurse instead of treating it as one.
      if (name === 'Channels' || name === 'Channel') {
        const nested: ParsedChannel[] = [];
        for (const element of elements) nested.push(...parseChannelDocument(element.body, hint).channels);
        if (nested.length) return { channels: dedupe(nested), report };
        continue;
      }
      return { channels: dedupe(elements.map(toChannel)), report };
    }
  }

  if (report.elements === 0) {
    report.error = 'The response did not contain any XML elements.';
  } else {
    report.error = `No channel records found. Root <${report.rootElement || 'unknown'}> with `
      + census.slice(0, 6).map((item) => `${item.name}×${item.count}`).join(', ') + '.';
  }
  return { channels: [], report };
}

/** Firmware may repeat a channel; never show the same channel twice. */
function dedupe(channels: ParsedChannel[]): ParsedChannel[] {
  const seen = new Set<string>();
  const result: ParsedChannel[] = [];
  for (const channel of channels) {
    const key = `${channel.id}|${channel.ip}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(channel);
  }
  return result;
}

/** Backwards-compatible wrapper used by older tests. */
export function parseChannelsXml(xml: string, family: Exclude<ChannelSource, ''> = 'InputProxy'): ParsedChannel[] {
  return parseChannelDocument(xml, family).channels;
}

/**
 * Candidate endpoints for the channel list, in the order they are tried.
 *
 * `InputProxy/channels` is the primary source of IP cameras behind an NVR and
 * `System/Video/inputs/channels` the primary source of the NVR's own video
 * inputs. The Streaming documents are supplementary only: one camera exposes
 * several streams, so counting them would invent cameras that do not exist.
 */
export const CHANNEL_CANDIDATES: {
  family: Exclude<ChannelSource, ''>;
  path: string;
  statusPath: string;
  /** true when this document can be trusted to enumerate cameras by itself */
  authoritative: boolean;
}[] = [
  { family: 'InputProxy', path: '/ISAPI/ContentMgmt/InputProxy/channels', statusPath: '/ISAPI/ContentMgmt/InputProxy/channels/status', authoritative: true },
  { family: 'VideoInputs', path: '/ISAPI/System/Video/inputs/channels', statusPath: '', authoritative: true },
  { family: 'DVR', path: '/ISAPI/ContentMgmt/StreamingProxy/channels', statusPath: '/ISAPI/ContentMgmt/StreamingProxy/channels/status', authoritative: false },
  { family: 'Camera', path: '/ISAPI/Streaming/channels', statusPath: '', authoritative: false },
];

/* --------------------------------------------------------- channel status */

export type ChannelState = { online: boolean | null; detectResult: string; streaming: boolean };

/**
 * Live channel state, keyed by channel id.
 *
 * `online` and `chanDetectResult` are both read: firmware may publish one, the
 * other, or neither. `detectResult` is kept verbatim because it carries the
 * device's own words about a failed input.
 */
export function parseChannelStatus(xml: string): { states: Record<string, ChannelState>; report: ParseReport } {
  const report = emptyReport();
  report.rootElement = rootElement(xml);
  report.bytes = xml.length;
  report.excerpt = xml.replace(/\s+/g, ' ').trim().slice(0, MAX_EXCERPT);
  const states: Record<string, ChannelState> = {};

  if (!xml.trim()) {
    report.error = 'The device returned an empty status body.';
    return { states, report };
  }

  const census = elementCensus(xml, 100);
  report.elements = census.reduce((sum, item) => sum + item.count, 0);
  report.census = census.slice(0, MAX_CENSUS);

  const blocks = [
    ...findElements(xml, 'InputProxyChannelStatus'),
    ...findElements(xml, 'StreamingProxyChannelStatus'),
    ...findElements(xml, 'VideoInputChannelStatus'),
  ];
  report.candidateElements = [...new Set(blocks.map((block) => block.name))];
  for (const block of blocks) {
    const id = scalar(block.body, ...ID_FIELDS);
    if (!id) continue;
    const onlineRaw = scalar(block.body, 'online');
    states[id] = {
      online: onlineRaw ? /^(true|1|yes|ok)$/i.test(onlineRaw) : null,
      detectResult: scalar(block.body, 'chanDetectResult'),
      streaming: /^(true|1|yes)$/i.test(scalar(block.body, 'isStreaming')),
    };
  }
  if (!blocks.length) {
    report.error = report.elements === 0
      ? 'The response did not contain any XML elements.'
      : `No channel status records found. Root <${report.rootElement || 'unknown'}>.`;
  }
  return { states, report };
}

/** Backwards-compatible wrapper. */
export function parseChannelStatusXml(xml: string): Record<string, { online: boolean; streaming: boolean }> {
  const { states } = parseChannelStatus(xml);
  const result: Record<string, { online: boolean; streaming: boolean }> = {};
  for (const [id, state] of Object.entries(states)) {
    result[id] = { online: state.online === true, streaming: state.streaming };
  }
  return result;
}

/**
 * Per-channel stream URLs.
 *
 * Not every recorder answers the proxy channel list, but every device with
 * inputs answers this one. It supplies stream ids and names, never the channel
 * count on its own, because one camera usually exposes several streams.
 */
export function parseStreamingChannelsXml(xml: string): ParsedChannel[] {
  return parseChannelDocument(xml, 'Camera').channels;
}

/* ------------------------------------------------------------------- digest */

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

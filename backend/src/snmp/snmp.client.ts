/**
 * A minimal SNMPv2c read client.
 *
 * Why hand-written instead of a package: the only thing this console needs is
 * "read a handful of OIDs over UDP", and `node:dgram` already does the UDP. A
 * dependency here would be another native or vendored module inside a Windows
 * installer that is already large, for about 300 lines of ASN.1. The encoder and
 * decoder below implement exactly the BER subset SNMP uses (INTEGER, OCTET
 * STRING, NULL, OID, sequence), and nothing else.
 *
 * Failures are classified rather than thrown as one string, because the operator
 * has to act differently on a timeout, a wrong community string and an
 * unreachable host.
 */
import { createSocket } from 'node:dgram';
import { randomInt } from 'node:crypto';

export type SnmpFailure = 'timeout' | 'unreachable' | 'authorization' | 'error';

export class SnmpError extends Error {
  constructor(readonly kind: SnmpFailure, message: string) {
    super(message);
    this.name = 'SnmpError';
  }
}

export type SnmpValue = {
  oid: string;
  /** Decoded value: a string for textual OIDs, a number for integers. */
  value: string | number;
  /**
   * The instance part of the OID: everything after the column it was read from.
   * A table indexed by a single integer gives '1', '2', ...; a table indexed by a
   * string (some firmware indexes ifTable by ifDescr) gives that string's arcs,
   * which is what a real walk has to cope with instead of assuming an ifIndex.
   */
  index?: string;
  type:
    | 'string'
    | 'integer'
    | 'oid'
    | 'counter'
    | 'timeticks'
    | 'ipaddress'
    /** noSuchObject: this agent has no such branch. */
    | 'noSuchObject'
    /** noSuchInstance: this row does not exist. */
    | 'noSuchInstance'
    /** endOfMibView: a walk has reached the end of the tree. */
    | 'endOfMibView'
    | 'unknown';
};

/* ------------------------------------------------------------------ encoding */

function encodeLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeLength(content.length), content]);
}

function encodeInteger(value: number): Buffer {
  if (value === 0) return tlv(0x02, Buffer.from([0]));
  const bytes: number[] = [];
  let current = value;
  while (current > 0) {
    bytes.unshift(current & 0xff);
    current = Math.floor(current / 256);
  }
  // BER integers are signed: a leading byte with the high bit set needs a 0x00.
  if ((bytes[0] & 0x80) === 0x80) bytes.unshift(0);
  return tlv(0x02, Buffer.from(bytes));
}

/**
 * Encode a dotted OID. The first two arcs are folded into one sub-identifier
 * (40 * x + y), which is why `1.3` becomes `43`.
 */
export function encodeOid(oid: string): Buffer {
  const arcs = oid.split('.').map((part) => Number(part));
  if (arcs.length < 2 || arcs.some((arc) => !Number.isInteger(arc) || arc < 0)) {
    throw new SnmpError('error', 'The OID is not a valid dotted numeric identifier.');
  }
  const bytes: number[] = [arcs[0] * 40 + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const group: number[] = [arc & 0x7f];
    let rest = Math.floor(arc / 128);
    while (rest > 0) {
      group.unshift((rest & 0x7f) | 0x80);
      rest = Math.floor(rest / 128);
    }
    bytes.push(...group);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** Decode a dotted OID from the content bytes of an OID TLV. */
export function decodeOid(content: Buffer): string {
  if (content.length === 0) return '';
  const first = content[0];
  const arcs: number[] = [Math.floor(first / 40), first % 40];
  let value = 0;
  for (let index = 1; index < content.length; index++) {
    value = value * 128 + (content[index] & 0x7f);
    if ((content[index] & 0x80) === 0) {
      arcs.push(value);
      value = 0;
    }
  }
  return arcs.join('.');
}

/**
 * Build an SNMPv2c request.
 *
 * `pduTag` is 0xa0 for GET and 0xa5 for GETBULK. For GET, `nonRepeaters` and
 * `maxRepetitions` stay 0; for GETBULK they are the two fields a real agent
 * requires to decide how much of the table to return in one datagram.
 */
export function buildRequest(
  pduTag: number,
  community: string,
  oids: string[],
  requestId: number,
  nonRepeaters = 0,
  maxRepetitions = 0,
): Buffer {
  const varbinds = oids.map((oid) => tlv(0x30, Buffer.concat([encodeOid(oid), tlv(0x05, Buffer.alloc(0))])));
  const pdu = tlv(
    pduTag,
    Buffer.concat([
      encodeInteger(requestId),
      encodeInteger(nonRepeaters),
      encodeInteger(maxRepetitions),
      tlv(0x30, Buffer.concat(varbinds)),
    ]),
  );
  return tlv(
    0x30,
    Buffer.concat([
      encodeInteger(1), // SNMPv2c
      tlv(0x04, Buffer.from(community, 'utf8')),
      pdu,
    ]),
  );
}

/** Build an SNMPv2c GET-REQUEST for one or more OIDs. */
export function buildGetRequest(community: string, oids: string[], requestId: number): Buffer {
  return buildRequest(0xa0, community, oids, requestId);
}

/** Build an SNMPv2c GETBULK-REQUEST: one walk step over `oids`. */
export function buildGetBulkRequest(
  community: string,
  oids: string[],
  requestId: number,
  maxRepetitions: number,
): Buffer {
  return buildRequest(0xa5, community, oids, requestId, 0, maxRepetitions);
}

/* ------------------------------------------------------------------ decoding */

type Tlv = { tag: number; content: Buffer; end: number };

function readTlv(buffer: Buffer, offset: number): Tlv {
  if (offset + 2 > buffer.length) throw new SnmpError('error', 'Truncated SNMP response.');
  const tag = buffer[offset];
  let cursor = offset + 1;
  let length = buffer[cursor++];
  if ((length & 0x80) === 0x80) {
    const count = length & 0x7f;
    if (count < 1 || count > 3 || cursor + count > buffer.length) {
      throw new SnmpError('error', 'Invalid SNMP length field.');
    }
    length = 0;
    for (let index = 0; index < count; index++) length = length * 256 + buffer[cursor++];
  }
  if (cursor + length > buffer.length) throw new SnmpError('error', 'Truncated SNMP response.');
  return { tag, content: buffer.subarray(cursor, cursor + length), end: cursor + length };
}

function decodeInteger(content: Buffer): number {
  let value = 0;
  for (const byte of content) value = value * 256 + byte;
  // Negative integers are not used by the OIDs read here; treat the high bit as
  // a magnitude so a stray negative never produces a wild port number.
  return value;
}

function decodeIpAddress(content: Buffer): string {
  return content.length === 4 ? Array.from(content).join('.') : '';
}

function decodeValue(tag: number, content: Buffer): { value: string | number; type: SnmpValue['type'] } {
  switch (tag) {
    case 0x02:
      return { value: decodeInteger(content), type: 'integer' };
    case 0x04:
      return { value: content.toString('utf8').replace(/\u0000+$/, ''), type: 'string' };
    case 0x06:
      return { value: decodeOid(content), type: 'oid' };
    case 0x40:
      return { value: decodeIpAddress(content), type: 'ipaddress' };
    case 0x41:
    case 0x42:
      return { value: decodeInteger(content), type: 'counter' };
    case 0x43:
      return { value: decodeInteger(content), type: 'timeticks' };
    // SNMPv2c exceptions (RFC 3416 §4.2). A walk must recognise these and stop;
    // treating them as data would invent a port that does not exist.
    case 0x81:
      return { value: '', type: 'noSuchObject' };
    case 0x82:
      return { value: '', type: 'noSuchInstance' };
    case 0x83:
      return { value: '', type: 'endOfMibView' };
    default:
      // MIB-specific types (for example port bitmaps) are kept as text so the
      // caller can still decide what they mean.
      return { value: content.toString('hex'), type: 'unknown' };
  }
}

/**
 * Parse a GET-RESPONSE into varbinds.
 *
 * An error-status other than 0 is surfaced as a classified failure: `2` is
 * noSuchName, `5` is genErr, and `16` (authorizationError in SNMPv2) is what a
 * device returns for a wrong community string on some firmware.
 */
export function parseGetResponse(buffer: Buffer, requestId: number): SnmpValue[] {
  const message = readTlv(buffer, 0);
  if (message.tag !== 0x30) throw new SnmpError('error', 'The device did not answer with an SNMP message.');
  let cursor = 0;
  const version = readTlv(message.content, cursor);
  if (version.tag !== 0x02) throw new SnmpError('error', 'Malformed SNMP version field.');
  cursor = version.end;
  const community = readTlv(message.content, cursor);
  if (community.tag !== 0x04) throw new SnmpError('error', 'Malformed SNMP community field.');
  cursor = community.end;
  const pdu = readTlv(message.content, cursor);
  // An agent answers a GETBULK with GET-RESPONSE (0xa2) or, from some firmware,
  // with a response tag of its own (0xa1). Both carry the same PDU body.
  if (pdu.tag !== 0xa2 && pdu.tag !== 0xa1) {
    throw new SnmpError('error', 'The device answered with something other than an SNMP GET response.');
  }
  let inner = 0;
  const id = readTlv(pdu.content, inner);
  inner = id.end;
  const requestIdValue = decodeInteger(id.content);
  const errorStatus = readTlv(pdu.content, inner);
  inner = errorStatus.end;
  const errorIndex = readTlv(pdu.content, inner);
  inner = errorIndex.end;
  const errorStatusValue = decodeInteger(errorStatus.content);
  if (errorStatusValue === 16) {
    throw new SnmpError('authorization', 'The device rejected the community string (authorizationError).');
  }
  if (errorStatusValue !== 0) {
    const index = decodeInteger(errorIndex.content);
    throw new SnmpError('error',
      errorStatusValue === 2
        ? 'The device does not offer this OID (noSuchName). Check the SNMP version and the OID.'
        : 'The device reported SNMP error ' + errorStatusValue + ' for OID index ' + index + '.');
  }
  // A mismatched id means a stale or spoofed reply; refusing it keeps one
  // device's answer from being attributed to another.
  if (requestIdValue !== requestId) throw new SnmpError('error', 'Received an SNMP reply for a different request.');

  const list = readTlv(pdu.content, inner);
  if (list.tag !== 0x30) throw new SnmpError('error', 'Malformed SNMP variable binding list.');
  const values: SnmpValue[] = [];
  let offset = 0;
  while (offset < list.content.length) {
    const varbind = readTlv(list.content, offset);
    offset = varbind.end;
    if (varbind.tag !== 0x30) continue;
    const oidTlv = readTlv(varbind.content, 0);
    const valueTlv = readTlv(varbind.content, oidTlv.end);
    const decoded = decodeValue(valueTlv.tag, valueTlv.content);
    values.push({ oid: decodeOid(oidTlv.content), value: decoded.value, type: decoded.type });
  }
  return values;
}

/* ----------------------------------------------------------------- transport */

export type SnmpOptions = {
  host: string;
  community: string;
  /** UDP port; 161 is the SNMP agent port. */
  port?: number;
  timeoutMs?: number;
  /** Overridable for tests, which cannot open a real UDP socket. */
  transport?: (request: Buffer, host: string, port: number, timeoutMs: number) => Promise<Buffer>;
};

/**
 * Send one UDP request and wait for the answer.
 *
 * A UDP socket that is not closed on every path leaks a file descriptor per
 * poll; the single-shot `finally` close here is what keeps the monitoring loop
 * from exhausting descriptors over a week of uptime.
 */
function udpRequest(request: Buffer, host: string, port: number, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = createSocket({ type: 'udp4', reuseAddr: false });
    let settled = false;
    const finish = (error?: Error, payload?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* already closed */ }
      if (error) reject(error); else resolve(payload as Buffer);
    };
    const timer = setTimeout(
      () => finish(new SnmpError('timeout', 'No SNMP reply within ' + timeoutMs + ' ms.')),
      timeoutMs,
    );
    socket.once('error', (error: NodeJS.ErrnoException) => {
      // EHOSTUNREACH/ENETUNREACH is a network fact, not an SNMP problem, and the
      // operator must be told the difference.
      const kind: SnmpFailure = error.code === 'EHOSTUNREACH' || error.code === 'ENETUNREACH' ? 'unreachable' : 'error';
      finish(new SnmpError(kind, 'SNMP transport failed: ' + error.message));
    });
    socket.on('message', (message: Buffer) => finish(undefined, message));
    try {
      socket.send(request, port, host, (error) => {
        if (error) finish(new SnmpError('error', 'Could not send the SNMP request: ' + error.message));
      });
    } catch (error) {
      finish(new SnmpError('error', 'Could not open the SNMP transport: ' + (error as Error).message));
    }
  });
}

/** Read the given OIDs from one device with a single GET request. */
export async function snmpGet(oids: string[], options: SnmpOptions): Promise<SnmpValue[]> {
  if (!/^[a-zA-Z0-9._-]{1,32}$/.test(options.community)) {
    throw new SnmpError('error', 'The community string is not valid.');
  }
  const requestId = randomInt(1, 0x7fffffff);
  const request = buildGetRequest(options.community, oids, requestId);
  const transport = options.transport ?? udpRequest;
  const reply = await transport(request, options.host, options.port ?? 161, options.timeoutMs ?? 3000);
  return parseGetResponse(reply, requestId);
}

/** Index of the trailing OID arc, as used by the standard interface tables. */
export function oidIndex(oid: string): number {
  const parts = oid.split('.');
  return Number(parts[parts.length - 1]);
}

/** Standard MIB-II OIDs and the vendor extensions read by the port probe. */
export const SNMP_OIDS = {
  sysDescr: '1.3.6.1.2.1.1.1.0',
  sysName: '1.3.6.1.2.1.1.5.0',
  ifNumber: '1.3.6.1.2.1.2.1.0',
  ifDescr: '1.3.6.1.2.1.2.2.1.2',
  ifType: '1.3.6.1.2.1.2.2.1.3',
  ifAdminStatus: '1.3.6.1.2.1.2.2.1.7',
  ifOperStatus: '1.3.6.1.2.1.2.2.1.8',
  ifAlias: '1.3.6.1.2.1.31.1.1.1.18',
  ifHighSpeed: '1.3.6.1.2.1.31.1.1.1.15',
  /**
   * Q-BRIDGE-MIB dot1qPvid. An unnamed interface is not necessarily untagged on
   * VLAN 1, so the PVID is the honest answer for "which VLAN is this port on".
   */
  dot1qPvid: '1.3.6.1.2.1.17.7.1.4.5.1.2',
  /**
   * The switch's own ARP table (`ipNetToMediaPhysAddress`, RFC 1213).
   *
   * Indexed by `<ifIndex>.<a>.<b>.<c>.<d>`, so one walk answers both "which MAC" and
   * "on which interface / for which address" — the pair the IP-per-port map needs.
   */
  ipNetToMediaPhysAddress: '1.3.6.1.2.1.4.22.1.2',
} as const;

export type SnmpWalkLike = (oids: string[], options: SnmpOptions) => Promise<SnmpValue[]>;

/**
 * Read the fields of a request this module built.
 *
 * Exists so a test can answer a request without hard-coding binary, and so the
 * request shape (PDU type, non-repeaters, max-repetitions) can be asserted rather
 * than assumed.
 */
export function parseRequestMeta(buffer: Buffer): {
  pduTag: number;
  requestId: number;
  nonRepeaters: number;
  maxRepetitions: number;
  oids: string[];
} {
  const message = readTlv(buffer, 0);
  if (message.tag !== 0x30) throw new SnmpError('error', 'Not an SNMP message.');
  let cursor = 0;
  const version = readTlv(message.content, cursor);
  cursor = version.end;
  const community = readTlv(message.content, cursor);
  cursor = community.end;
  const pdu = readTlv(message.content, cursor);
  let inner = 0;
  const id = readTlv(pdu.content, inner);
  inner = id.end;
  const nonRepeaters = readTlv(pdu.content, inner);
  inner = nonRepeaters.end;
  const maxRepetitions = readTlv(pdu.content, inner);
  inner = maxRepetitions.end;
  const list = readTlv(pdu.content, inner);
  const oids: string[] = [];
  let offset = 0;
  while (offset < list.content.length) {
    const entry = readTlv(list.content, offset);
    offset = entry.end;
    if (entry.tag !== 0x30) continue;
    const oidTlv = readTlv(entry.content, 0);
    oids.push(decodeOid(oidTlv.content));
  }
  return {
    pduTag: pdu.tag,
    requestId: decodeInteger(id.content),
    nonRepeaters: decodeInteger(nonRepeaters.content),
    maxRepetitions: decodeInteger(maxRepetitions.content),
    oids,
  };
}

/**
 * Walk one or more table columns with GETBULK, returning every row the agent
 * volunteers for those columns.
 *
 * This replaces the previous approach of one GET per column per index, which sent
 * 6 x N datagrams as a serial chain for a single discovery: on a 24-port switch
 * that is 144 round trips, and on a device that answers slowly or filters SNMP
 * between hosts the whole thing times out and looks like "SNMP does not work".
 * A walk asks for a block at a time instead, so a full 48-port table is a handful
 * of packets.
 *
 * Two details matter for real switches:
 *  - `end` is requested because it is an OID one arc *past* the column, so the walk
 *    stops exactly at the end of the table instead of wandering the whole MIB and
 *    pulling back furniture the caller never asked for.
 *  - The walk stops on the first OID outside the requested columns, on a
 *    non-increasing OID (a broken agent, and the classic infinite loop), or at
 *    `maxRows`.
 */
export async function walkTable(
  columns: string[],
  options: SnmpOptions & { maxRows?: number; maxRepetitions?: number },
): Promise<SnmpValue[]> {
  const rows: SnmpValue[] = [];
  if (columns.length === 0) return rows;
  const maxRows = options.maxRows ?? 2048;
  const maxRepetitions = options.maxRepetitions ?? 24;
  const transport = options.transport ?? udpRequest;

  // The OID that ends a column: the column itself with its last arc raised by
  // one, which sorts immediately after every instance in that column.
  const endOf = (column: string): string => {
    const arcs = column.split('.');
    arcs[arcs.length - 1] = String(Number(arcs[arcs.length - 1]) + 1);
    return arcs.join('.');
  };

  /**
   * Walk one column. Each step asks for a block of instances starting at the
   * cursor; `maxRepetitions` bounds one datagram, not the walk.
   *
   * Columns are walked one at a time rather than in one multi-column GETBULK
   * because agents disagree about how a multi-column bulk is laid out: a strict
   * agent returns repetitions per column, while a lenient one returns a single
   * repetition of every column and leaves the client to ask again. Asking per
   * column is unambiguous, and it costs one datagram per column per block — for a
   * 48-port switch that is a handful of packets, still nothing like the one-GET-
   * per-index chain this replaces.
   */
  const walkColumn = async (column: string): Promise<void> => {
    const limit = endOf(column);
    let cursor = column;
    for (let step = 0; step < 256 && rows.length < maxRows; step++) {
      const requestId = randomInt(1, 0x7fffffff);
      const request = buildGetBulkRequest(options.community, [cursor], requestId, maxRepetitions);
      const reply = await transport(request, options.host, options.port ?? 161, options.timeoutMs ?? 3000);
      let batch: SnmpValue[];
      try {
        batch = parseGetResponse(reply, requestId);
      } catch (error) {
        // A refusal of the whole bulk (noSuchName/genErr on this firmware) is not
        // fatal for the walk: fall back to GETNEXT for this column.
        if (!(error instanceof SnmpError) || error.kind !== 'error' || step > 0) throw error;
        const walked = await walkColumnWithGetNext(column, options, endOf(column), maxRows - rows.length);
        rows.push(...walked);
        return;
      }
      let advanced = false;
      for (const value of batch) {
        if (value.type === 'endOfMibView' || value.type === 'noSuchInstance' || value.type === 'noSuchObject') return;
        if (compareOids(value.oid, cursor) <= 0) continue;
        if (compareOids(value.oid, limit) >= 0) return;
        if (!value.oid.startsWith(column + '.')) return;
        rows.push({ ...value, index: value.oid.slice(column.length + 1) });
        cursor = value.oid;
        advanced = true;
      }
      // No progress means the agent has nothing more in this column.
      if (!advanced) return;
      if (batch.length < maxRepetitions) return;
    }
  };

  for (const column of columns) {
    if (rows.length >= maxRows) break;
    await walkColumn(column);
  }
  return rows.slice(0, maxRows);
}

/**
 * Walk with GETNEXT, one column at a time.
 *
 * The fallback for firmware that does not implement GETBULK. Each step asks for
 * the next OID after the last one seen, so it costs one datagram per row; it is
 * only used when the bulk walk produced nothing.
 */
export async function walkColumnWithGetNext(
  column: string,
  options: SnmpOptions,
  limit: string,
  maxRows: number,
): Promise<SnmpValue[]> {
  const rows: SnmpValue[] = [];
  const transport = options.transport ?? udpRequest;
  {
    let cursor = column;
    for (let step = 0; step < maxRows; step++) {
      const requestId = randomInt(1, 0x7fffffff);
      const request = buildRequest(0xa1, options.community, [cursor], requestId);
      const reply = await transport(request, options.host, options.port ?? 161, options.timeoutMs ?? 3000);
      const [value] = parseGetResponse(reply, requestId);
      if (!value) break;
      if (value.type === 'endOfMibView' || value.type === 'noSuchObject' || value.type === 'noSuchInstance') break;
      if (!value.oid.startsWith(column + '.')) break;
      if (compareOids(value.oid, limit) >= 0) break;
      if (compareOids(value.oid, cursor) <= 0) break;
      rows.push({ ...value, index: value.oid.startsWith(column + '.') ? value.oid.slice(column.length + 1) : undefined });
      cursor = value.oid;
    }
  }
  return rows.slice(0, maxRows);
}

/**
 * Compare two dotted OIDs numerically, arc by arc. A plain string compare would
 * order `1.3.6.1.2.1.2.2.1.2.10` before `...2.9` and make a walk stop early.
 */
export function compareOids(left: string, right: string): number {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

/**
 * Collect a table column one index at a time.
 *
 * SNMP has no "read a table" request. A real walk issues GETNEXT; this client
 * issues one GET per index, which is a handful of small packets for a switch and
 * keeps the client to a single PDU type. Interfaces are read by their `ifNumber`
 * and then probed per index, skipping the ones a device does not expose.
 */
export async function readTable(
  columnOid: string,
  indices: number[],
  options: SnmpOptions,
): Promise<Map<number, SnmpValue['value']>> {
  const result = new Map<number, SnmpValue['value']>();
  for (const index of indices) {
    try {
      const [value] = await snmpGet([columnOid + '.' + index], options);
      if (value) result.set(index, value.value);
    } catch (error) {
      // noSuchName is expected: not every device exposes every column.
      if (error instanceof SnmpError && error.kind === 'authorization') throw error;
      if (error instanceof SnmpError && error.kind !== 'error') throw error;
    }
  }
  return result;
}
